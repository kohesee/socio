/**
 * Pipeline orchestration.
 *
 * One tick runs the six stages in dependency order. Stages are sequential
 * because each consumes what the previous produced — there is no useful
 * parallelism between "extract entities" and "model topics over the documents
 * those entities came from".
 *
 * Failure policy: a stage that throws is logged and the tick continues. The
 * later stages are all independently guarded against thin data, so a failed
 * collection produces a tick that finds nothing to do rather than a crash. The
 * alternative — abort the tick on first failure — would mean one unreachable
 * source stops the drift detector from running on the corpus already collected.
 */

import { db as ownerDb } from "@/lib/db";
import { waitForAiService } from "@/lib/pipeline/python";
import type { StreamBus } from "./bus";
import { KafkaStreamBus } from "./kafka-bus";
import { type PipelineContext, loadConfig, slidingWindows, toDateString } from "./context";
import { collectStage } from "./stages/collect";
import { analyzeStage } from "./stages/analyze";
import { topicStage } from "./stages/topics";
import { driftStage } from "./stages/drift";
import { lexiconStage } from "./stages/lexicon";
import { metricsStage } from "./stages/metrics";
import { alignStage } from "./stages/align";
import { registerAllModels } from "./models";

export interface TickSummary {
  startedAt: Date;
  durationMs: number;
  stages: Array<{
    name: string;
    processed: number;
    failed: number;
    skipped: boolean;
    error: string | null;
  }>;
}

/**
 * Select the stream bus driver.
 *
 * `KAFKA_BROKERS` set → Kafka. Unset → the Postgres queue.
 *
 * Both satisfy `StreamBus`, so no stage knows which it is talking to. The
 * trade-off between them is real in both directions and is documented at the
 * top of kafka-bus.ts: Postgres buys transactional enqueue-with-write, Kafka
 * buys independent consumer groups, replay and horizontal scale.
 */
/**
 * The Kafka bus. Mandatory: there is no fallback queue.
 *
 * Defaults to the host listener of the compose broker, so `npm run worker`
 * against `docker compose up kafka` works without configuration.
 */
export function createBus(): { bus: StreamBus; driver: "kafka" } {
  const brokers = (process.env.KAFKA_BROKERS ?? "localhost:29092")
    .split(",")
    .map((b) => b.trim())
    .filter(Boolean);

  const username = process.env.KAFKA_SASL_USERNAME;
  const password = process.env.KAFKA_SASL_PASSWORD;

  return {
    bus: new KafkaStreamBus({
      brokers,
      clientId: process.env.KAFKA_CLIENT_ID ?? "lde-worker",
      groupId: process.env.KAFKA_GROUP_ID ?? "lde-pipeline",
      ssl: process.env.KAFKA_SSL === "true",
      sasl:
        username && password
          ? {
              mechanism:
                (process.env.KAFKA_SASL_MECHANISM as "plain" | "scram-sha-256" | "scram-sha-512") ??
                "plain",
              username,
              password,
            }
          : undefined,
    }),
    driver: "kafka",
  };
}

export function createContext(
  options: { log?: (message: string) => void } = {},
): PipelineContext & { driver: "kafka" } {
  const { bus, driver } = createBus();

  return {
    db: ownerDb(),
    bus,
    driver,
    config: loadConfig(),
    log: options.log ?? ((message: string) => console.log(message)),
  };
}

/**
 * Stage order.
 *
 * collect → analyze is a hard dependency through the queue. topics, lexicon and
 * drift all read the processed corpus and are independent of each other, but
 * run sequentially anyway: they are CPU-bound and interleaving them on one
 * thread would only add memory pressure. metrics runs last because it reads
 * what the three analysis stages wrote.
 */
const STAGES = [
  { name: "collect", run: collectStage },
  { name: "nlp", run: analyzeStage },
  { name: "topics", run: topicStage },
  { name: "lexicon", run: lexiconStage },
  { name: "drift", run: driftStage },
  // Alignment reads the register vocabularies the lexicon stage established, so
  // it runs after it. Unlike the other windowed stages it is a snapshot rather
  // than a time series, so the backfill runs it once at the end rather than for
  // every historical window.
  { name: "align", run: alignStage },
  { name: "metrics", run: metricsStage },
] as const;

export async function runTick(
  context: PipelineContext,
  options: { only?: string[] } = {},
): Promise<TickSummary> {
  const startedAt = new Date();
  const started = performance.now();

  const stages: TickSummary["stages"] = [];
  const selected = options.only
    ? STAGES.filter((s) => options.only!.includes(s.name))
    : STAGES;

  await waitForAiService((message) => context.log(message));

  // Idempotent and memoised after the first call, so this costs one query on
  // the first tick and nothing afterwards.
  await registerAllModels(context);

  for (const stage of selected) {
    try {
      const result = await stage.run(context);
      stages.push({
        name: stage.name,
        processed: result.processed,
        failed: result.failed,
        skipped: result.skipped ?? false,
        error: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      context.log(`[pipeline] stage "${stage.name}" threw: ${message}`);
      stages.push({
        name: stage.name,
        processed: 0,
        failed: 1,
        skipped: false,
        error: message,
      });
    }
  }

  return { startedAt, durationMs: performance.now() - started, stages };
}

/**
 * Catch up on a backlog, then run the analysis stages once.
 *
 * The steady-state pipeline processes one batch of documents per tick, which is
 * right when documents trickle in but means a freshly seeded corpus of a
 * thousand documents needs a couple of dozen ticks before the analysis stages
 * have enough processed text to run at all. This drains collect → nlp to
 * completion first, then runs the window-level stages exactly once — they read
 * the whole window regardless, so running them per batch during catch-up would
 * refit the topic model twenty times to reach the same answer.
 *
 * `maxBatches` bounds the loop. Without it, a bug that failed to mark documents
 * processed would spin here forever rather than surfacing.
 */
export async function runBootstrap(
  context: PipelineContext,
  options: { maxBatches?: number } = {},
): Promise<TickSummary> {
  // A runaway guard, not a budget: 500 batches of 64 stopped a real
  // eight-week snapshot (~46,000 documents) two thirds of the way through.
  const maxBatches = options.maxBatches ?? 5000;
  const startedAt = new Date();
  const started = performance.now();

  const stages: TickSummary["stages"] = [];

  // Wait for the AI service before doing anything else.
  //
  // The topic stage cannot run without it, and failing on the first window is a
  // confusing way to discover the stack is still starting: the error surfaces
  // several stages in, attributed to the window rather than to the service. One
  // check up front, with a message naming the fix.
  await waitForAiService((message) => context.log(message));

  await registerAllModels(context);

  const collectResult = await collectStage(context);
  stages.push({
    name: "collect",
    processed: collectResult.processed,
    failed: collectResult.failed,
    skipped: collectResult.skipped ?? false,
    error: null,
  });

  let totalAnalysed = 0;
  let totalFailed = 0;
  let batches = 0;

  for (; batches < maxBatches; batches++) {
    const result = await analyzeStage(context);
    totalAnalysed += result.processed;
    totalFailed += result.failed;

    // Only an empty queue ends the drain. A batch can legitimately process
    // nothing — every document in it non-English, or stale messages naming
    // documents that no longer exist — and stopping there left 47,000 real
    // documents unanalysed on the first Postgres + Kafka run. Poisoned
    // messages cannot spin here either: a failed document is nacked, retried a
    // bounded number of times and dead-lettered, and maxBatches bounds the loop.
    if (result.skipped) break;

    if (batches > 0 && batches % 5 === 0) {
      context.log(`[bootstrap] ${totalAnalysed} documents analysed so far…`);
    }
  }

  stages.push({
    name: "nlp",
    processed: totalAnalysed,
    failed: totalFailed,
    skipped: totalAnalysed === 0,
    error: null,
  });

  context.log(`[bootstrap] backlog drained in ${batches} batches · ${totalAnalysed} documents`);

  // ── Replay the analysis stages window by window, oldest first ─────────────
  //
  // Running them only against the latest window — which is what a steady-state
  // tick does — would leave the topic timeline with a single point and would
  // never observe the history the corpus contains. Two things depend on
  // chronological replay specifically:
  //
  //   · Topic growth rate is defined against the previous window, so that
  //     window's row has to exist first.
  //   · Grassroots→state adoption requires a term to be on record as public
  //     vocabulary *before* it turns up in official text. Processing only the
  //     final window would see both registers using it simultaneously and
  //     correctly conclude that nothing crossed.
  const windows = await historicalWindows(context);

  if (windows.length === 0) {
    context.log("[bootstrap] no complete windows to analyse");
    return { startedAt, durationMs: performance.now() - started, stages };
  }

  context.log(
    `[bootstrap] replaying ${windows.length} windows from ` +
      `${toDateString(windows[0])} to ${toDateString(windows[windows.length - 1])}`,
  );

  const totals = new Map<string, { processed: number; failed: number; error: string | null }>();

  for (const [index, window] of windows.entries()) {
    // Date this window's alerts to the window, not to the replay; see
    // PipelineContext.alertsAsOf.
    context.alertsAsOf = new Date(window.getTime() + context.config.windowDays * 86_400_000);
    for (const stage of WINDOWED_STAGES) {
      try {
        const result = await stage.run(context, { targetWindowStart: window });
        const running = totals.get(stage.name) ?? { processed: 0, failed: 0, error: null };
        running.processed += result.processed;
        running.failed += result.failed;
        totals.set(stage.name, running);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        context.log(
          `[bootstrap] ${stage.name} failed for window ${toDateString(window)}: ${message}`,
        );
        const running = totals.get(stage.name) ?? { processed: 0, failed: 0, error: null };
        running.failed += 1;
        running.error = message;
        totals.set(stage.name, running);
      }
    }

    context.log(`[bootstrap] window ${index + 1}/${windows.length} (${toDateString(window)}) done`);
  }
  context.alertsAsOf = undefined;

  for (const stage of WINDOWED_STAGES) {
    const running = totals.get(stage.name) ?? { processed: 0, failed: 0, error: null };
    stages.push({
      name: stage.name,
      processed: running.processed,
      failed: running.failed,
      skipped: running.processed === 0 && running.failed === 0,
      error: running.error,
    });
  }

  // Alignment and metrics both read what the windowed stages wrote, and both are
  // snapshots of the present rather than time series, so they run once at the end.
  for (const stage of [
    { name: "align", run: alignStage },
    { name: "metrics", run: metricsStage },
  ]) {
    try {
      const result = await stage.run(context);
      stages.push({
        name: stage.name,
        processed: result.processed,
        failed: result.failed,
        skipped: result.skipped ?? false,
        error: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stages.push({ name: stage.name, processed: 0, failed: 1, skipped: false, error: message });
    }
  }

  return { startedAt, durationMs: performance.now() - started, stages };
}

/** Stages that take a window and can therefore be replayed over history. */
const WINDOWED_STAGES = [
  { name: "topics", run: topicStage },
  { name: "lexicon", run: lexiconStage },
  { name: "drift", run: driftStage },
] as const;

/**
 * Every complete sliding window the corpus spans, oldest first.
 *
 * Delegates to `slidingWindows`, which advances by `windowStepDays` rather than
 * by a full span — so a ten-week corpus yields roughly 35 windows at the default
 * 7-day/2-day setting instead of 10. Incomplete windows are excluded: a
 * frequency computed from a window still accumulating documents would be an
 * artefact of when the backfill happened to run.
 */
async function historicalWindows(context: PipelineContext): Promise<Date[]> {
  const { windowDays, windowStepDays } = context.config;

  const first = await context.db.one<{ start: string | null }>(
    "select min(publish_date) as start from digital_content_master",
  );
  if (!first?.start) return [];

  return slidingWindows(new Date(first.start), windowDays, windowStepDays);
}

/**
 * Run continuously until aborted.
 *
 * The interval is measured between the *end* of one tick and the start of the
 * next, so a long tick does not queue up overlapping runs. Ticks overlapping
 * would have two workers fitting the topic model for the same window at once —
 * correct, thanks to the upserts, but pure waste.
 */
export async function runForever(
  context: PipelineContext,
  options: { intervalMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? 20_000;
  const { signal } = options;

  const driver = (context as PipelineContext & { driver?: string }).driver ?? "postgres";

  context.log(
    `[pipeline] worker started · bus: ${driver} · tick ${Math.round(intervalMs / 1000)}s · ` +
      `batch ${context.config.batchSize} · ${context.config.topicCount} topics · ` +
      `window ${context.config.windowDays}d step ${context.config.windowStepDays}d`,
  );

  while (!signal?.aborted) {
    const summary = await runTick(context);

    const totals = summary.stages.reduce(
      (acc, s) => ({ processed: acc.processed + s.processed, failed: acc.failed + s.failed }),
      { processed: 0, failed: 0 },
    );

    context.log(
      `[pipeline] tick complete in ${(summary.durationMs / 1000).toFixed(1)}s · ` +
        `${totals.processed} processed · ${totals.failed} failed`,
    );

    if (signal?.aborted) break;
    await sleep(intervalMs, signal);
  }

  context.log("[pipeline] worker stopped");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
