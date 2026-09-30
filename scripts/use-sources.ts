/**
 * Switch which sources the platform observes.
 *
 *   npm run sources -- real        PIB + Reddit (the default)
 *   npm run sources -- synthetic   the bundled corpus with planted findings
 *
 * The two are never active together. A dashboard mixing invented documents
 * into real ones reports findings about neither, and their dates overlap.
 * Switching does not delete anything already collected; run `npm run db:reset`
 * first for a clean corpus.
 */

import { config } from "dotenv";
config({ path: ".env.local" });

import { createAdminClient } from "@/lib/supabase/admin";

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "real" && mode !== "synthetic") {
    console.error("usage: npm run sources -- real|synthetic");
    process.exit(1);
  }

  const db = createAdminClient();
  const synthetic = mode === "synthetic";

  // Synthetic sources are the ones on the reserved .invalid TLD.
  const pause = db.from("data_source_master").update({ status: "paused" });
  const { error: pauseError } = synthetic
    ? await pause.not("endpoint", "like", "%.invalid%")
    : await pause.like("endpoint", "%.invalid%");
  if (pauseError) throw pauseError;

  const activate = db.from("data_source_master").update({ status: "active" });
  const { data, error } = synthetic
    ? await activate.like("endpoint", "%.invalid%").select("source_name")
    : await activate.not("endpoint", "like", "%.invalid%").select("source_name");
  if (error) throw error;

  // Due now, so the next tick collects from the newly active sources.
  await db.from("source_configuration").update({ next_due_at: new Date().toISOString() }).neq("is_enabled", false);

  console.log(`${mode} sources active: ${(data ?? []).map((r) => r.source_name).join(", ")}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
