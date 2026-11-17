/**
 * Pipeline worker.
 *
 *   npm run worker              run continuously
 *   npm run worker -- --once    run a single tick and exit
 *   npm run worker -- --bootstrap
 *                               drain the whole backlog, then analyse once.
 *                               Use this after seeding a fresh corpus.
 *   npm run worker -- --only collect,nlp
 *
 * Connects as the database owner, which row-level security does not restrict,
 * so it is the only process that writes to the corpus and the analytical
 * tables. See lib/db/index.ts.
 */

import { config as loadEnv } from "dotenv";
import { type TickSummary, createContext, runBootstrap, runForever, runTick } from "@/lib/pipeline/run";

// .env.local wins over .env, matching Next.js precedence so the worker and the
// app never disagree about which database they are talking to.
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

function parseArgs(argv: string[]): {
  once: boolean;
  bootstrap: boolean;
  /** After bootstrapping, keep ticking instead of exiting. */
  watch: boolean;
  only?: string[];
  intervalMs: number;
} {
  const once = argv.includes("--once");
  const bootstrap = argv.includes("--bootstrap");
  const watch = argv.includes("--watch");

  const onlyIndex = argv.indexOf("--only");
  const only =
    onlyIndex !== -1 && argv[onlyIndex + 1]
      ? argv[onlyIndex + 1].split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;

  const tickSeconds = Number.parseInt(process.env.PIPELINE_TICK_SECONDS ?? "", 10);

  return {
    once,
    bootstrap,
    watch,
    only,
    intervalMs: (Number.isFinite(tickSeconds) && tickSeconds > 0 ? tickSeconds : 20) * 1000,
  };
}

function timestamp(): string {
  return new Date().toISOString().slice(11, 23);
}

function report(summary: TickSummary, heading: string): void {
  console.log(`\n${"─".repeat(72)}`);
  console.log(`${heading} in ${(summary.durationMs / 1000).toFixed(1)}s\n`);
  for (const stage of summary.stages) {
    const status = stage.error ? "FAILED" : stage.skipped ? "skipped" : "ok";
    console.log(
      `  ${stage.name.padEnd(10)} ${status.padEnd(8)} ` +
        `${String(stage.processed).padStart(5)} processed  ` +
        `${String(stage.failed).padStart(3)} failed` +
        (stage.error ? `\n             ${stage.error}` : ""),
    );
  }
  console.log("─".repeat(72));
}

async function main(): Promise<void> {
  const { once, bootstrap, watch, only, intervalMs } = parseArgs(process.argv.slice(2));

  const context = createContext({
    log: (message) => console.log(`${timestamp()} ${message}`),
  });

  // `--bootstrap --watch` is the container's command, so it runs on every start
  // of the container, not only the first. Replaying every window over a corpus
  // that has already been replayed costs ~20 minutes of GPU and refits each
  // window with priors from the end of the timeline rather than its start, so
  // it bootstraps only when no window has been fitted yet. `--bootstrap` alone
  // still forces a full replay.
  const alreadyBootstrapped =
    bootstrap &&
    watch &&
    Boolean(
      (await context.db.one<{ done: boolean }>("select exists (select 1 from topic_evolution_timeline) as done"))
        ?.done,
    );
  if (alreadyBootstrapped) {
    console.log(`${timestamp()} [bootstrap] windows already fitted; skipping the replay and watching`);
  }

  if (bootstrap && !alreadyBootstrapped) {
    const summary = await runBootstrap(context);
    report(summary, "Bootstrap finished");

    const failed = summary.stages.some((s) => s.error);

    // `--watch` continues into the tick loop instead of exiting.
    //
    // Without it the containerised worker backfilled the corpus and stopped,
    // which leaves a platform whose whole premise is continuous observation
    // sitting idle — the stage log has nothing further to report and the live
    // console can only ever say "static", however well the rest is wired.
    if (!watch || failed) {
      process.exit(failed ? 1 : 0);
    }
  }

  if (once) {
    const summary = await runTick(context, { only });
    report(summary, "Tick finished");

    // Non-zero exit when any stage threw, so CI and shell scripts can react.
    process.exit(summary.stages.some((s) => s.error) ? 1 : 0);
  }

  // Graceful shutdown: let the in-flight tick finish rather than leaving queue
  // messages claimed until their lease expires.
  const controller = new AbortController();
  let shuttingDown = false;

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (shuttingDown) {
        console.log("\nForced exit.");
        process.exit(1);
      }
      shuttingDown = true;
      console.log(`\n${signal} received — finishing the current tick, press again to force.`);
      controller.abort();
    });
  }

  await runForever(context, { intervalMs, signal: controller.signal });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
