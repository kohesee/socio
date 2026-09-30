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

import { db, pool } from "@/lib/db";

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "real" && mode !== "synthetic") {
    console.error("usage: npm run sources -- real|synthetic");
    process.exit(1);
  }

  const synthetic = mode === "synthetic";

  // Synthetic sources are the ones on the reserved .invalid TLD. One
  // transaction, so the two sets are never active at the same time.
  const active = await db().transaction(async (tx) => {
    await tx.query(
      `update data_source_master
       set status = case when (endpoint like '%.invalid%') = $1 then 'active' else 'paused' end::source_status`,
      [synthetic],
    );
    // Due now, so the next tick collects from the newly active sources.
    await tx.query("update source_configuration set next_due_at = now() where is_enabled");
    return tx.query<{ source_name: string }>(
      "select source_name from data_source_master where status = 'active' order by source_name",
    );
  });

  console.log(`${mode} sources active: ${active.map((r) => r.source_name).join(", ")}`);
}

main()
  .then(() => pool().end())
  .catch(async (error) => {
    console.error(error);
    await pool().end().catch(() => {});
    process.exit(1);
  });
