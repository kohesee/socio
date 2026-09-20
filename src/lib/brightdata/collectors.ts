/**
 * Source adapters: Bright Data records → corpus documents.
 *
 * Each platform returns a different shape, and the pipeline downstream should
 * not know or care. Everything here normalises to `CollectedDocument`, which is
 * exactly what `digital_content_master` stores.
 *
 * Author-type attribution happens here and is the single most consequential
 * judgement in the collection layer — the entire state-vs-grassroots comparison
 * rests on it. The rule is structural, never linguistic: a document is `state`
 * because of *where it came from* (a government source, a departmental
 * account), never because of what it says. Classifying by content would mean
 * deciding that text which sounds official is official, which begs the question
 * the platform exists to answer. Anything not structurally attributable is
 * `unknown` and is excluded from the comparison rather than guessed at.
 */

import { createHash } from "node:crypto";
import type { AuthorType, ContentType, SourceType } from "@/lib/supabase/types";
import { extractFromHtml } from "./extract";

/**
 * Composite-key separator.
 *
 * U+0000 cannot occur in extracted text, so a key built by joining parts with
 * it can never collide with a key whose parts happen to contain the separator.
 * Written as an escape rather than a literal byte, which would be invisible in
 * review.
 */
const KEY_SEPARATOR = "\u0000";

export interface CollectedDocument {
  contentType: ContentType;
  contentText: string;
  authorType: AuthorType;
  publishDate: Date;
  language: string;
  sourceUrl: string | null;
  /** Stable idempotency key; see `contentHash`. */
  contentHash: string;
  metadata: {
    location: string | null;
    topic: string | null;
    author: string | null;
    engagementCount: number;
    raw: Record<string, unknown>;
  };
}

/**
 * Idempotency key for a document.
 *
 * Hashes the normalised *text* together with the source, not the URL. Many
 * sites serve the same article under several URLs (tracking parameters, AMP
 * variants, pagination), and keying on URL would admit each of them as a
 * separate document — inflating every frequency count the platform reports.
 */
export function contentHash(sourceId: string, text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim().toLowerCase();
  return createHash("sha256").update(`${sourceId}${KEY_SEPARATOR}${normalized}`).digest("hex");
}

/** Documents shorter than this carry too little signal to model. */
const MIN_DOCUMENT_LENGTH = 40;

function parseDate(value: unknown, fallback = new Date()): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === "number") {
    // Unix seconds vs milliseconds: anything below ~1e12 is seconds.
    const ms = value < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date;
  }
  if (typeof value === "string") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return fallback;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

// ── Reddit ──────────────────────────────────────────────────────────────────

export interface RedditPostRecord {
  url?: string;
  title?: string;
  description?: string;
  date_posted?: string;
  community_name?: string;
  num_comments?: number;
  num_upvotes?: number;
  [key: string]: unknown;
}

/**
 * Reddit posts and comments are grassroots by construction: they are what
 * members of the public wrote, in their own words, unprompted.
 */
export function collectRedditPosts(
  sourceId: string,
  records: RedditPostRecord[],
): CollectedDocument[] {
  const documents: CollectedDocument[] = [];

  for (const record of records) {
    const title = asString(record.title) ?? "";
    const body = asString(record.description) ?? "";
    // Title and body are one utterance. The title frequently carries the
    // coinage being tracked while the body carries its context, and splitting
    // them would sever exactly the co-occurrence the drift detector reads.
    const text = [title, body].filter(Boolean).join("\n\n");

    if (text.length < MIN_DOCUMENT_LENGTH) continue;

    documents.push({
      contentType: "post",
      contentText: text,
      authorType: "grassroots",
      publishDate: parseDate(record.date_posted),
      language: "en",
      sourceUrl: asString(record.url),
      contentHash: contentHash(sourceId, text),
      metadata: {
        location: null,
        topic: asString(record.community_name),
        // The subreddit, not the poster. Individual handles are not stored.
        author: asString(record.community_name),
        engagementCount: asCount(record.num_upvotes) + asCount(record.num_comments),
        raw: record,
      },
    });
  }

  return documents;
}

export interface RedditCommentRecord {
  url?: string;
  comment?: string;
  date_posted?: string;
  num_upvotes?: number;
  post_url?: string;
  [key: string]: unknown;
}

export function collectRedditComments(
  sourceId: string,
  records: RedditCommentRecord[],
): CollectedDocument[] {
  const documents: CollectedDocument[] = [];

  for (const record of records) {
    const text = asString(record.comment);
    if (!text || text.length < MIN_DOCUMENT_LENGTH) continue;
    // Reddit renders removed content as literal placeholder strings rather than
    // omitting the record.
    if (text === "[deleted]" || text === "[removed]") continue;

    documents.push({
      contentType: "public_comment",
      contentText: text,
      authorType: "grassroots",
      publishDate: parseDate(record.date_posted),
      language: "en",
      sourceUrl: asString(record.url) ?? asString(record.post_url),
      contentHash: contentHash(sourceId, text),
      metadata: {
        location: null,
        topic: null,
        author: null,
        engagementCount: asCount(record.num_upvotes),
        raw: record,
      },
    });
  }

  return documents;
}

// ── X (Twitter) ─────────────────────────────────────────────────────────────

export interface XPostRecord {
  url?: string;
  description?: string;
  date_posted?: string;
  likes?: number;
  reposts?: number;
  replies?: number;
  hashtags?: string[];
  [key: string]: unknown;
}

/**
 * X posts need an explicit `authorType` from the caller.
 *
 * Unlike Reddit, X mixes registers on one platform: a ministry's verified
 * account and a citizen's account return identical record shapes. The
 * distinction lives in the source configuration — one configured source per
 * account set — so the caller passes it down rather than this function trying
 * to infer it.
 */
export function collectXPosts(
  sourceId: string,
  records: XPostRecord[],
  authorType: AuthorType,
): CollectedDocument[] {
  const documents: CollectedDocument[] = [];

  for (const record of records) {
    const text = asString(record.description);
    if (!text || text.length < MIN_DOCUMENT_LENGTH) continue;

    const hashtags = Array.isArray(record.hashtags)
      ? record.hashtags.filter((h): h is string => typeof h === "string")
      : [];

    documents.push({
      contentType: "post",
      contentText: text,
      authorType,
      publishDate: parseDate(record.date_posted),
      language: "en",
      sourceUrl: asString(record.url),
      contentHash: contentHash(sourceId, text),
      metadata: {
        location: null,
        topic: hashtags.length > 0 ? hashtags.join(", ") : null,
        author: null,
        engagementCount:
          asCount(record.likes) + asCount(record.reposts) + asCount(record.replies),
        raw: record,
      },
    });
  }

  return documents;
}

// ── News ────────────────────────────────────────────────────────────────────

export interface NewsRecord {
  url?: string;
  title?: string;
  content?: string;
  date_published?: string;
  author?: string;
  publisher?: string;
  [key: string]: unknown;
}

/**
 * News is `press` — a third register, neither the state speaking nor the public.
 *
 * Kept out of the state/grassroots comparison entirely. Journalism quotes both
 * sides, so counting it as either would contaminate both distributions; it is
 * collected because it is where terms frequently cross between registers, which
 * is worth observing separately.
 */
export function collectNews(sourceId: string, records: NewsRecord[]): CollectedDocument[] {
  const documents: CollectedDocument[] = [];

  for (const record of records) {
    const title = asString(record.title) ?? "";
    const body = asString(record.content) ?? "";
    const text = [title, body].filter(Boolean).join("\n\n");

    if (text.length < MIN_DOCUMENT_LENGTH) continue;

    documents.push({
      contentType: "article",
      contentText: text,
      authorType: "press",
      publishDate: parseDate(record.date_published),
      language: "en",
      sourceUrl: asString(record.url),
      contentHash: contentHash(sourceId, text),
      metadata: {
        location: null,
        topic: null,
        author: asString(record.publisher),
        engagementCount: 0,
        raw: record,
      },
    });
  }

  return documents;
}

// ── Web Unlocker (government portals, regional press) ───────────────────────

/**
 * Turn an unlocked HTML page into a document.
 *
 * Returns null when extraction found too little text or was too unsure — a
 * government portal's cookie-consent interstitial extracts "cleanly" into a
 * paragraph of nothing, and admitting those would quietly poison the official-
 * narrative corpus with boilerplate.
 */
export function collectFromHtml(
  sourceId: string,
  html: string,
  url: string,
  options: { authorType: AuthorType; contentType: ContentType; language?: string },
): CollectedDocument | null {
  const extracted = extractFromHtml(html, url);

  if (extracted.text.length < MIN_DOCUMENT_LENGTH * 4) return null;
  if (extracted.confidence < 0.25) return null;

  const text = extracted.title
    ? `${extracted.title}\n\n${extracted.text}`
    : extracted.text;

  return {
    contentType: options.contentType,
    contentText: text,
    authorType: options.authorType,
    publishDate: extracted.publishedAt ?? new Date(),
    language: options.language ?? "en",
    sourceUrl: url,
    contentHash: contentHash(sourceId, text),
    metadata: {
      location: null,
      topic: null,
      author: extracted.author,
      engagementCount: 0,
      raw: {
        extraction_confidence: extracted.confidence,
        declared_publish_date: extracted.publishedAt?.toISOString() ?? null,
      },
    },
  };
}

// ── Dispatch ────────────────────────────────────────────────────────────────

/**
 * Route raw records to the right adapter.
 *
 * `datasetKey` names the Bright Data dataset the records came from; when that
 * is absent (Web Unlocker), `sourceType` decides.
 */
export function normalizeRecords(
  sourceId: string,
  records: Array<Record<string, unknown>>,
  context: { datasetKey?: string; sourceType: SourceType; authorType: AuthorType },
): CollectedDocument[] {
  switch (context.datasetKey) {
    case "reddit_posts":
      return collectRedditPosts(sourceId, records);
    case "reddit_comments":
      return collectRedditComments(sourceId, records);
    case "x_posts":
      return collectXPosts(sourceId, records, context.authorType);
    case "news_articles":
      return collectNews(sourceId, records);
    default:
      break;
  }

  // No dataset adapter. Fall back on source type, which covers RSS and public
  // APIs whose records are already close to the target shape.
  if (context.sourceType === "news_media") return collectNews(sourceId, records);
  return collectXPosts(sourceId, records, context.authorType);
}
