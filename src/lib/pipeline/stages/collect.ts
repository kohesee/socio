/**
 * Stage 1 · Collection.
 *
 * Walks the source configurations that are due, pulls records, normalises them,
 * and writes them to the corpus. Per source, in this order:
 *
 *   1. `PIPELINE_CORPUS_DIR` set → replay that directory's snapshot. This is how
 *      a fetched real snapshot (`npm run corpus:real`) is analysed reproducibly.
 *   2. `pib` / `reddit_archive` / `rss` → the open collectors, which read public
 *      sources directly and need no key.
 *   3. `scraper_api` / `web_unlocker` → Bright Data, when a key is configured.
 *   4. Otherwise → the bundled synthetic corpus in `data/corpus/`.
 *
 * Replay is not a mock of the collection layer — the same normalisers, the same
 * deduplication, the same queue — only a different transport.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BrightDataNotConfiguredError,
  getBrightDataClient,
} from "@/lib/brightdata/client";
import {
  type CollectedDocument,
  collectFromHtml,
  normalizeRecords,
} from "@/lib/brightdata/collectors";
import { feedItemToDocument, parseFeed } from "@/lib/collectors/rss";
import { fetchText } from "@/lib/collectors/http";
import {
  fetchRelease,
  findPridAtDate,
  listRecentPrids,
  releaseToDocument,
  scanReleases,
} from "@/lib/collectors/pib";
import { collectReddit } from "@/lib/collectors/reddit";
import { isRemovedOrBot, nearDuplicateKey } from "@/lib/collectors/text";
import type { DataSource, SourceConfiguration } from "@/lib/db/types";
import { raiseAlerts } from "../alerts";
import { TOPICS } from "../bus";
import { type PipelineContext, type StageResult, runStage } from "../context";

type DueSource = SourceConfiguration & { source: DataSource };

const OPEN_COLLECTORS = new Set(["pib", "reddit_archive", "rss"]);

/** Sources whose configuration says they are due for collection. */
async function dueSources(
  context: PipelineContext,
  limit: number,
): Promise<DueSource[]> {
  return context.db.query<DueSource>(
    `select c.*, to_jsonb(s) as source
     from source_configuration c
     join data_source_master s on s.source_id = c.source_id
     where c.is_enabled and s.status = 'active' and c.next_due_at <= now()
     order by c.next_due_at
     limit $1`,
    [limit],
  );
}

/**
 * Which register a source speaks in.
 *
 * Derived purely from source type — see the note in collectors.ts on why this
 * is never inferred from the text.
 */
function authorTypeFor(source: DataSource): CollectedDocument["authorType"] {
  switch (source.source_type) {
    case "government":
      return "state";
    case "news_media":
      return "press";
    case "social_media":
    case "community_forum":
      return "grassroots";
    default:
      return "unknown";
  }
}

function contentTypeFor(source: DataSource): CollectedDocument["contentType"] {
  switch (source.source_type) {
    case "government":
      return "policy_document";
    case "news_media":
      return "article";
    default:
      return "post";
  }
}

/** Collect one source through Bright Data. */
async function collectLive(
  context: PipelineContext,
  config: SourceConfiguration & { source: DataSource },
): Promise<CollectedDocument[]> {
  const client = getBrightDataClient();
  const { source } = config;

  if (config.api_type === "scraper_api") {
    const dataset = config.dataset_id
      ? { datasetId: config.dataset_id, key: undefined, outputFields: undefined }
      : null;
    if (!dataset?.datasetId) {
      throw new Error(`source "${source.source_name}" is scraper_api but has no dataset_id`);
    }

    // Match the configured dataset id back to a known descriptor so the right
    // normaliser is used; an unrecognised id still collects, it just falls back
    // to the generic adapter.
    const descriptor = Object.values(
      await import("@/lib/brightdata/datasets").then((m) => m.DATASETS),
    ).find((d) => d.datasetId === config.dataset_id);

    const inputs =
      config.collect_urls.length > 0
        ? config.collect_urls.map((url) => ({ url }))
        : config.discover_keywords.map((keyword) => ({ keyword }));

    if (inputs.length === 0) return [];

    const isDiscovery = config.collect_urls.length === 0;

    const records = await client.scrape<Record<string, unknown>>(inputs, {
      datasetId: config.dataset_id!,
      customOutputFields: descriptor?.outputFields,
      limitPerInput: config.limit_per_input,
      ...(isDiscovery && descriptor?.supportsDiscovery
        ? { type: "discover_new" as const, discoverBy: descriptor.discoverBy }
        : {}),
    });

    return normalizeRecords(source.source_id, records, {
      datasetKey: descriptor?.key,
      sourceType: source.source_type,
      authorType: authorTypeFor(source),
    });
  }

  if (config.api_type === "web_unlocker") {
    const urls = config.collect_urls.length > 0 ? config.collect_urls : [source.endpoint];
    const documents: CollectedDocument[] = [];

    for (const url of urls.slice(0, config.limit_per_input)) {
      const html = await client.unlock(url, { zone: config.unlocker_zone ?? undefined });
      const document = collectFromHtml(source.source_id, html, url, {
        authorType: authorTypeFor(source),
        contentType: contentTypeFor(source),
        language: source.language,
      });
      if (document) documents.push(document);
    }

    return documents;
  }

  // rss / public_api: plain fetch, no Bright Data credit spent.
  const response = await fetch(source.endpoint, {
    headers: { accept: "application/json, application/xml, text/xml" },
  });
  if (!response.ok) {
    throw new Error(`fetch ${source.endpoint} failed: ${response.status}`);
  }

  const body = await response.text();
  // JSON where possible; otherwise treat it as a document to extract from.
  try {
    const parsed = JSON.parse(body);
    const records = Array.isArray(parsed) ? parsed : [parsed];
    return normalizeRecords(source.source_id, records, {
      sourceType: source.source_type,
      authorType: authorTypeFor(source),
    });
  } catch {
    const document = collectFromHtml(source.source_id, body, source.endpoint, {
      authorType: authorTypeFor(source),
      contentType: contentTypeFor(source),
      language: source.language,
    });
    return document ? [document] : [];
  }
}

interface CorpusFileRecord {
  text: string;
  published_at: string;
  url?: string | null;
  topic?: string | null;
  location?: string | null;
  engagement?: number;
  /** Present in real snapshots; the synthetic corpus is all English. */
  language?: string;
  content_type?: CollectedDocument["contentType"];
  /** Institution or community, never a person. */
  author?: string | null;
}

/** Days read back on a source's first live collection, before any cursor exists. */
const INITIAL_BACKFILL_DAYS = Number(process.env.PIPELINE_BACKFILL_DAYS ?? 7);

/** Comment threads are chosen from posts at least this old; see collectReddit. */
const THREAD_SETTLE_MS = 48 * 3_600_000;

/** Upper bound on PRIDs probed in one poll, so a long outage cannot stall a tick. */
const MAX_PRIDS_PER_POLL = 3000;

interface OpenResult {
  documents: CollectedDocument[];
  cursor: Record<string, unknown>;
}

/**
 * The open collectors: public sources read directly, no key required.
 *
 * Each returns the documents and the cursor to resume from, so a poll reads
 * what is new since the last one rather than the whole feed again.
 */
async function collectOpen(context: PipelineContext, config: DueSource): Promise<OpenResult> {
  const { source } = config;
  const cursor = (config.collection_cursor ?? {}) as Record<string, unknown>;
  const now = new Date();
  const backfillStart = new Date(now.getTime() - INITIAL_BACKFILL_DAYS * 86_400_000);

  if (config.api_type === "pib") {
    const recent = await listRecentPrids();
    const latest = recent.length > 0 ? Math.max(...recent) : 0;
    if (latest === 0) return { documents: [], cursor };

    let from: number;
    let stride = 1;
    if (typeof cursor.lastPrid === "number") {
      // Steady state reads every PRID since the last poll — usually a few
      // dozen. After a long outage it resumes from the most recent stretch
      // rather than stalling one tick on thousands of pages.
      from = Math.max(cursor.lastPrid + 1, latest - MAX_PRIDS_PER_POLL);
    } else {
      context.log(`[collect] ${source.source_name}: first run, backfilling ${INITIAL_BACKFILL_DAYS} days`);
      from = await findPridAtDate(backfillStart, latest);
      // The whole backfill period, sampled: the stride widens with its length so
      // the first run costs the same number of requests however far back it
      // reaches, instead of silently covering only the most recent week.
      stride = Math.max(2, Math.ceil((latest - from) / MAX_PRIDS_PER_POLL));
    }

    const releases = await scanReleases({ from, to: latest, stride, concurrency: 4 });
    // The RSS items are the national releases; fetched directly so the stride
    // cannot skip them.
    for (const prid of recent) {
      if (prid >= from && !releases.some((r) => r.prid === prid)) {
        const release = await fetchRelease(prid);
        if (release) releases.push(release);
      }
    }

    return {
      documents: releases
        .map((release) => releaseToDocument(config.source_id, release))
        .filter((d): d is CollectedDocument => d !== null),
      cursor: { ...cursor, lastPrid: latest },
    };
  }

  if (config.api_type === "reddit_archive") {
    const after = typeof cursor.after === "number" ? new Date(cursor.after * 1000) : backfillStart;
    const threadsAfter =
      typeof cursor.threadsThrough === "number" ? new Date(cursor.threadsThrough * 1000) : after;
    // Whole days only, so each day's top threads are chosen once, from the whole day.
    const settled = now.getTime() - THREAD_SETTLE_MS;
    const threadsBefore = new Date(Math.floor(settled / 86_400_000) * 86_400_000);

    const documents = await collectReddit(config.source_id, {
      subreddits: config.discover_keywords,
      after,
      before: now,
      threadsAfter,
      threadsBefore,
      threadsPerDay: config.limit_per_input,
      commentsPerThread: 40,
      log: context.log,
    });

    return {
      documents,
      cursor: {
        ...cursor,
        after: Math.floor(now.getTime() / 1000),
        threadsThrough: Math.floor(Math.max(threadsBefore.getTime(), threadsAfter.getTime()) / 1000),
      },
    };
  }

  // rss
  const url = config.collect_urls[0] ?? source.endpoint;
  const xml = await fetchText(url, { accept: "application/rss+xml, application/atom+xml, text/xml" });
  const documents = parseFeed(xml)
    .slice(0, config.limit_per_input)
    .map((item) =>
      feedItemToDocument(config.source_id, item, {
        authorType: authorTypeFor(source),
        contentType: contentTypeFor(source),
      }),
    )
    .filter((d): d is CollectedDocument => d !== null);
  return { documents, cursor };
}

/**
 * Replay a corpus file for one source.
 *
 * Reads `<directory>/<source_name>.json` — the bundled synthetic corpus, or a
 * real snapshot written by `npm run corpus:real`. Deduplication in the corpus
 * write means replaying an overlapping slice is harmless.
 */
async function collectReplay(
  context: PipelineContext,
  config: DueSource,
  directory: string,
): Promise<CollectedDocument[]> {
  const { source } = config;
  const slug = source.source_name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const path = join(directory, `${slug}.json`);

  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    context.log(`[collect] no replay file for "${source.source_name}" (${path})`);
    return [];
  }

  const records = JSON.parse(raw) as CorpusFileRecord[];
  const { contentHash } = await import("@/lib/brightdata/collectors");

  const authorType = authorTypeFor(source);
  const contentType = contentTypeFor(source);

  return records
    .filter((record) => record.text && record.text.trim().length >= 40)
    // Snapshots are replayed through the current filters, so a snapshot taken
    // before a filter existed does not smuggle past it.
    .filter((record) => !isRemovedOrBot(record.text))
    .map((record) => ({
      contentType: record.content_type ?? contentType,
      contentText: record.text,
      authorType,
      publishDate: new Date(record.published_at),
      language: record.language ?? source.language,
      sourceUrl: record.url ?? null,
      contentHash: contentHash(source.source_id, record.text),
      metadata: {
        location: record.location ?? source.region ?? null,
        topic: record.topic ?? null,
        author: record.author ?? null,
        engagementCount: record.engagement ?? 0,
        raw: { replayed_from: slug },
      },
    }));
}

/**
 * Write documents to the corpus and enqueue them for NLP.
 *
 * Upsert on `content_hash` with `ignoreDuplicates`, so re-collecting a page
 * that has not changed is a no-op rather than a duplicate. Only genuinely new
 * rows come back from the insert, and only those get queued — otherwise every
 * collection cycle would re-run NLP over the whole corpus.
 */
/**
 * Rows per corpus write. A real source replayed whole is tens of thousands of
 * documents, and one upsert of all of them is a request body PostgREST rejects.
 */
const PERSIST_CHUNK = 500;

async function persist(
  context: PipelineContext,
  sourceId: string,
  documents: CollectedDocument[],
): Promise<number> {
  let written = 0;
  for (let i = 0; i < documents.length; i += PERSIST_CHUNK) {
    written += await persistChunk(context, sourceId, documents.slice(i, i + PERSIST_CHUNK));
  }
  return written;
}

async function persistChunk(
  context: PipelineContext,
  sourceId: string,
  documents: CollectedDocument[],
): Promise<number> {
  if (documents.length === 0) return 0;

  // One statement per chunk: the rows travel as a single JSON parameter and
  // are expanded server-side. ON CONFLICT DO NOTHING makes re-collection a
  // no-op, and RETURNING yields only the rows that were genuinely new — only
  // those are queued, or every cycle would re-run NLP over the whole corpus.
  const newRows = await context.db.query<{ content_id: string; content_hash: string }>(
    `insert into digital_content_master
       (source_id, content_type, content_text, author_type, publish_date, language, source_url, content_hash)
     select $1, x.content_type::content_type, x.content_text, x.author_type::author_type,
            x.publish_date, x.language, x.source_url, x.content_hash
     from jsonb_to_recordset($2::jsonb) as x(
       content_type text, content_text text, author_type text, publish_date timestamptz,
       language text, source_url text, content_hash text)
     on conflict (content_hash) do nothing
     returning content_id, content_hash`,
    [
      sourceId,
      JSON.stringify(
        documents.map((d) => ({
          content_type: d.contentType,
          content_text: d.contentText,
          author_type: d.authorType,
          publish_date: d.publishDate.toISOString(),
          language: d.language,
          source_url: d.sourceUrl,
          content_hash: d.contentHash,
        })),
      ),
    ],
  );

  if (newRows.length === 0) return 0;

  // Metadata for the rows that were actually new.
  const byHash = new Map(documents.map((d) => [d.contentHash, d]));
  const metadataRows = newRows
    .map((row) => {
      const document = byHash.get(row.content_hash);
      if (!document) return null;
      return {
        content_id: row.content_id,
        location: document.metadata.location,
        topic: document.metadata.topic,
        author: document.metadata.author,
        engagement_count: document.metadata.engagementCount,
        raw_payload: document.metadata.raw,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  if (metadataRows.length > 0) {
    // Metadata is supplementary; losing it must not cost us the document.
    await context.db
      .query(
        `insert into content_metadata (content_id, location, topic, author, engagement_count, raw_payload)
         select x.content_id, x.location, x.topic, x.author, x.engagement_count, x.raw_payload
         from jsonb_to_recordset($1::jsonb) as x(
           content_id uuid, location text, topic text, author text, engagement_count integer, raw_payload jsonb)
         on conflict (content_id) do nothing`,
        [JSON.stringify(metadataRows)],
      )
      .catch((error: unknown) =>
        context.log(`[collect] metadata write failed: ${error instanceof Error ? error.message : error}`),
      );
  }

  await context.bus.publish(
    TOPICS.PARSED_CONTENT,
    newRows.map((row) => ({ payload: { content_id: row.content_id }, sourceId })),
  );

  return newRows.length;
}

export async function collectStage(context: PipelineContext): Promise<StageResult> {
  return runStage(context, "collect", async () => {
    const configs = await dueSources(context, 10);
    if (configs.length === 0) {
      return { processed: 0, failed: 0, skipped: true, message: "no sources due" };
    }

    const client = getBrightDataClient();
    const replayDirectory = process.env.PIPELINE_CORPUS_DIR?.trim() || null;
    const syntheticDirectory = join(process.cwd(), "data", "corpus");

    let processed = 0;
    let failed = 0;
    const notes: string[] = [];
    const modes = new Set<string>();

    for (const config of configs) {
      let cursor: Record<string, unknown> | null = null;
      try {
        let documents: CollectedDocument[];

        if (replayDirectory) {
          modes.add("replay");
          documents = await collectReplay(context, config, replayDirectory);
        } else if (OPEN_COLLECTORS.has(config.api_type)) {
          modes.add("live");
          const result = await collectOpen(context, config);
          documents = result.documents;
          cursor = result.cursor;
        } else if (client.isConfigured) {
          modes.add("bright data");
          documents = await collectLive(context, config);
        } else {
          modes.add("simulation");
          documents = await collectReplay(context, config, syntheticDirectory);
        }

        // Copies of one text are one voice, however many times it was posted.
        // Keyed per source, so the same press release quoted on Reddit stays in
        // both registers. Short texts are exempt: their openings collide by chance.
        const seen = new Set<string>();
        const distinct = documents.filter((d) => {
          if (d.contentText.length < 160) return true;
          const key = nearDuplicateKey(d.contentText);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

        const written = await persist(context, config.source_id, distinct);
        processed += written;

        const dropped = documents.length - distinct.length;
        notes.push(
          `${config.source.source_name}:${written}/${documents.length}` +
            (dropped > 0 ? ` (${dropped} near-duplicates)` : ""),
        );
      } catch (error) {
        failed++;

        // A source that cannot be collected is an operational event a
        // researcher should see, not just a log line — an unnoticed dead feed
        // silently biases every register comparison that follows.
        const detail = error instanceof BrightDataNotConfiguredError
          ? "Bright Data API key not configured"
          : error instanceof Error
            ? error.message
            : String(error);

        notes.push(`${config.source.source_name}:FAILED`);
        context.log(`[collect] ${config.source.source_name} failed: ${detail}`);

        await raiseAlerts(context, [{
          trigger_type: "source_failure",
          title: `Collection failed: ${config.source.source_name}`,
          description: detail.slice(0, 500),
          severity: "medium",
          source_id: config.source_id,
        }]);
      } finally {
        // Advance the schedule whether or not collection succeeded. Leaving
        // next_due_at in the past would make a permanently broken source
        // monopolise every subsequent tick. The cursor only moves on success,
        // so a failed poll resumes from where the last good one stopped.
        await context.db.query(
          `update source_configuration
           set last_collected_at = now(),
               next_due_at = now() + make_interval(secs => $2),
               collection_cursor = coalesce($3::jsonb, collection_cursor)
           where configuration_id = $1`,
          [config.configuration_id, config.collection_frequency, cursor ? JSON.stringify(cursor) : null],
        );
      }
    }

    return {
      processed,
      failed,
      message:
        `${[...modes].join("+") || "idle"} · ` +
        (notes.length > 0 ? notes.join(", ") : "no new documents"),
    };
  });
}
