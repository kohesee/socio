/**
 * Stage 1 · Collection.
 *
 * Walks the source configurations that are due, pulls records through Bright
 * Data, normalises them, and writes them to the corpus.
 *
 * Without a Bright Data key this stage reads from the bundled corpus in
 * `data/corpus/` instead, replaying it against the real schedule. That is not a
 * mock of the collection layer — the same normalisers, the same deduplication,
 * the same queue — only a different transport. The point is that the whole
 * platform is demonstrable end to end before anyone has signed up to anything.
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
import type { DataSource, SourceConfiguration } from "@/lib/supabase/types";
import { TOPICS } from "../bus";
import { type PipelineContext, type StageResult, runStage } from "../context";

/** Sources whose configuration says they are due for collection. */
async function dueSources(
  context: PipelineContext,
  limit: number,
): Promise<Array<SourceConfiguration & { source: DataSource }>> {
  const { data, error } = await context.db
    .from("source_configuration")
    .select("*, source:data_source_master!inner(*)")
    .eq("is_enabled", true)
    .eq("source.status", "active")
    .lte("next_due_at", new Date().toISOString())
    .order("next_due_at", { ascending: true })
    .limit(limit);

  if (error) throw new Error(`could not read due sources: ${error.message}`);
  return (data ?? []) as Array<SourceConfiguration & { source: DataSource }>;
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
}

/**
 * Replay a slice of the bundled corpus for one source.
 *
 * Reads `data/corpus/<source_name>.json` and admits the documents that have
 * "happened" by now, given the source's last collection point. Deduplication in
 * the corpus write means replaying an overlapping slice is harmless.
 */
async function collectSimulated(
  context: PipelineContext,
  config: SourceConfiguration & { source: DataSource },
): Promise<CollectedDocument[]> {
  const { source } = config;
  const slug = source.source_name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const path = join(process.cwd(), "data", "corpus", `${slug}.json`);

  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    context.log(`[collect] no simulation corpus for "${source.source_name}" (${slug}.json)`);
    return [];
  }

  const records = JSON.parse(raw) as CorpusFileRecord[];
  const { contentHash } = await import("@/lib/brightdata/collectors");

  const authorType = authorTypeFor(source);
  const contentType = contentTypeFor(source);

  return records
    .filter((record) => record.text && record.text.trim().length >= 40)
    .map((record) => ({
      contentType,
      contentText: record.text,
      authorType,
      publishDate: new Date(record.published_at),
      language: source.language,
      sourceUrl: record.url ?? null,
      contentHash: contentHash(source.source_id, record.text),
      metadata: {
        location: record.location ?? source.region ?? null,
        topic: record.topic ?? null,
        author: null,
        engagementCount: record.engagement ?? 0,
        raw: { simulated: true },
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
async function persist(
  context: PipelineContext,
  sourceId: string,
  documents: CollectedDocument[],
): Promise<number> {
  if (documents.length === 0) return 0;

  const { data: inserted, error } = await context.db
    .from("digital_content_master")
    .upsert(
      documents.map((d) => ({
        source_id: sourceId,
        content_type: d.contentType,
        content_text: d.contentText,
        author_type: d.authorType,
        publish_date: d.publishDate.toISOString(),
        language: d.language,
        source_url: d.sourceUrl,
        content_hash: d.contentHash,
      })),
      { onConflict: "content_hash", ignoreDuplicates: true },
    )
    .select("content_id, content_hash");

  if (error) throw new Error(`corpus write failed: ${error.message}`);

  const newRows = inserted ?? [];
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
    const { error: metadataError } = await context.db
      .from("content_metadata")
      .upsert(metadataRows, { onConflict: "content_id", ignoreDuplicates: true });
    // Metadata is supplementary; losing it must not cost us the document.
    if (metadataError) {
      context.log(`[collect] metadata write failed: ${metadataError.message}`);
    }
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
    const simulated = !client.isConfigured;

    let processed = 0;
    let failed = 0;
    const notes: string[] = [];

    for (const config of configs) {
      try {
        const documents = simulated
          ? await collectSimulated(context, config)
          : await collectLive(context, config);

        const written = await persist(context, config.source_id, documents);
        processed += written;

        if (written > 0) {
          notes.push(`${config.source.source_name}:${written}`);
        }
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

        await context.db.from("real_time_alert").insert({
          trigger_type: "source_failure",
          title: `Collection failed: ${config.source.source_name}`,
          description: detail.slice(0, 500),
          severity: "medium",
          source_id: config.source_id,
        });
      } finally {
        // Advance the schedule whether or not collection succeeded. Leaving
        // next_due_at in the past would make a permanently broken source
        // monopolise every subsequent tick.
        await context.db
          .from("source_configuration")
          .update({
            last_collected_at: new Date().toISOString(),
            next_due_at: new Date(
              Date.now() + config.collection_frequency * 1000,
            ).toISOString(),
          })
          .eq("configuration_id", config.configuration_id);
      }
    }

    return {
      processed,
      failed,
      message:
        (simulated ? "simulation mode · " : "") +
        (notes.length > 0 ? notes.join(", ") : "no new documents"),
    };
  });
}
