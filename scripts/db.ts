/**
 * Database migrations.
 *
 *   npm run db:migrate          apply pending migrations, then the seed once
 *   npm run db:reset            drop everything and rebuild from scratch
 *   npm run db:clear-analysis   keep the corpus, drop what the windowed stages
 *                               derived from it, so the worker replays them
 *
 * Replaces `supabase db reset`. Migrations in db/migrations are applied in
 * filename order, each in its own transaction, and recorded in
 * _migrations.applied so a second run applies only what is new. The seed is
 * recorded the same way under the name `__seed__`.
 *
 * The same script runs in Docker (the `migrate` service) and locally, so the
 * two databases cannot be built by different code.
 */

import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env" });

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Kafka, logLevel } from "kafkajs";
import { db, pool } from "@/lib/db";
import { TOPICS } from "@/lib/pipeline/bus";

const ROOT = join(process.cwd(), "db");

async function waitForDatabase(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await db().query("select 1");
      return;
    } catch (error) {
      if (attempt >= 60) throw error;
      if (attempt === 1) console.log("waiting for PostgreSQL…");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

async function migrate(): Promise<void> {
  const database = db();
  await database.query(`
    create schema if not exists _migrations;
    create table if not exists _migrations.applied (
      filename   text primary key,
      applied_at timestamptz not null default now()
    );`);

  const applied = new Set(
    (await database.query<{ filename: string }>("select filename from _migrations.applied")).map((r) => r.filename),
  );

  const files = (await readdir(join(ROOT, "migrations"))).filter((f) => f.endsWith(".sql")).sort();
  let count = 0;

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(ROOT, "migrations", file), "utf8");
    await database.transaction(async (tx) => {
      await tx.query(sql);
      await tx.query("insert into _migrations.applied (filename) values ($1)", [file]);
    });
    console.log(`  apply  ${file}`);
    count++;
  }

  if (!applied.has("__seed__")) {
    const seed = await readFile(join(ROOT, "seed.sql"), "utf8");
    await database.transaction(async (tx) => {
      await tx.query(seed);
      await tx.query("insert into _migrations.applied (filename) values ('__seed__')");
    });
    console.log("  seed   seed.sql");
  }

  console.log(count === 0 ? "database is up to date" : `${count} migration(s) applied`);
}

async function reset(): Promise<void> {
  // Owned objects only: the database, its roles and extensions' binaries stay.
  await db().query(`
    drop schema if exists public cascade;
    drop schema if exists auth cascade;
    drop schema if exists extensions cascade;
    drop schema if exists _migrations cascade;
    create schema public;
    grant usage on schema public to public;`);
  console.log("dropped all schemas");
  await purgeKafka();
  await migrate();
}

/**
 * Delete the pipeline's Kafka topics along with the database.
 *
 * Otherwise a reset database is handed the previous corpus's messages: every
 * one names a document that no longer exists, the NLP stage acknowledges them
 * as "resolved to no rows", and the first Postgres + Kafka run did exactly
 * that. The topics are recreated on first publish. A broker that is not
 * running is reported and skipped — resetting the schema must not depend on it.
 */
async function purgeKafka(): Promise<void> {
  const brokers = (process.env.KAFKA_BROKERS ?? "localhost:29092").split(",").map((b) => b.trim()).filter(Boolean);
  const admin = new Kafka({ clientId: "lde-reset", brokers, logLevel: logLevel.NOTHING, connectionTimeout: 3000,
    retry: { retries: 1 } }).admin();
  try {
    await admin.connect();
    const existing = new Set(await admin.listTopics());
    const base = TOPICS.PARSED_CONTENT;
    const topics = [base, `${base}.retry`, `${base}.dlq`].filter((t) => existing.has(t));
    if (topics.length > 0) await admin.deleteTopics({ topics, timeout: 10_000 });
    console.log(topics.length > 0 ? `deleted Kafka topics ${topics.join(", ")}` : "no Kafka topics to delete");
  } catch (error) {
    console.warn(`Kafka not reachable, topics left as they were: ${error instanceof Error ? error.message : error}`);
  } finally {
    await admin.disconnect().catch(() => {});
  }
}

/**
 * Drop everything the windowed stages derive — topics, lexicon, drift, alerts,
 * analytics — and keep what is expensive to rebuild: the corpus, the NLP
 * results and the stored embeddings. The worker sees no fitted window on its
 * next start and replays them all, against priors from the start of the
 * timeline rather than its end.
 */
async function clearAnalysis(): Promise<void> {
  await db().transaction(async (tx) => {
    // Topic contrast, vocabulary and timeline rows go with their topics.
    for (const table of [
      "topic_master", "real_time_alert", "lexicon_evolution_history", "grassroot_lexicon_master",
      "semantic_shift_analysis", "embedding_store", "digital_ethnography_analytics",
    ]) {
      await tx.query(`delete from public.${table}`);
    }
    await tx.query("update public.nlp_processing_result set topic_id = null, topic_confidence = null where topic_id is not null");
  });
  console.log("cleared topics, lexicon, drift, alerts and analytics; the corpus and embeddings are kept");
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "migrate";
  await waitForDatabase();
  if (command === "reset") await reset();
  else if (command === "migrate") await migrate();
  else if (command === "clear-analysis") await clearAnalysis();
  else throw new Error(`unknown command "${command}" (expected migrate, reset or clear-analysis)`);
  await pool().end();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  await pool().end().catch(() => {});
  process.exit(1);
});
