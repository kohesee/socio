/**
 * Press Information Bureau — the Government of India's own press releases.
 *
 * The state register, from the source the state itself publishes. Free, public,
 * no key, and every release names the ministry that issued it, which is exactly
 * the `government_department` the specification's state-communication table
 * asks for and the simulation could only fill with "Unattributed".
 *
 * Two ways in:
 *
 *   · the English RSS feed, for live collection — the latest ~20 releases from
 *     PIB Delhi, which is where the national ministries publish;
 *   · the release pages by PRID, for backfill. PRIDs are sequential across all
 *     languages and regional offices (~400 a day), so a historical range is
 *     walked with a stride and non-English releases are dropped.
 *
 * `reg=3&lang=1` is load-bearing. Without it PIB geolocates the request and
 * redirects to a regional Hindi feed — the default this project first collected
 * was entirely Devanagari.
 */

import { contentHash, type CollectedDocument } from "@/lib/brightdata/collectors";
import { detectLanguage, htmlToText, normaliseWhitespace } from "./text";
import { fetchText } from "./http";

const BASE = "https://www.pib.gov.in";
export const PIB_RSS_URL = `${BASE}/RssMain.aspx?ModId=6&Lang=1&Regid=3&reg=3`;

export function releaseUrl(prid: number): string {
  return `${BASE}/PressReleasePage.aspx?PRID=${prid}&reg=3&lang=1`;
}

export interface PibRelease {
  prid: number;
  ministry: string | null;
  title: string;
  body: string;
  publishedAt: Date;
  office: string | null;
  language: string;
  kind: "press_release" | "policy_speech";
}

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

/** "23 SEP 2026 8:42PM by PIB Delhi" → a UTC instant (PIB times are IST). */
function parsePibDate(raw: string): { date: Date | null; office: string | null } {
  const match = /(\d{1,2})\s+([A-Z]{3})\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)(?:\s+by\s+(.+))?/i.exec(raw);
  if (!match) return { date: null, office: null };

  const [, day, mon, year, hh, mm, meridiem, office] = match;
  const month = MONTHS[mon.toUpperCase()];
  if (month === undefined) return { date: null, office: null };

  let hour = Number(hh) % 12;
  if (meridiem.toUpperCase() === "PM") hour += 12;

  // IST is UTC+05:30 with no daylight saving.
  const utc = Date.UTC(Number(year), month, Number(day), hour, Number(mm)) - 330 * 60_000;
  return { date: new Date(utc), office: office?.trim() ?? null };
}

function byId(html: string, id: string): string | null {
  const match = new RegExp(`id=["']${id}["'][^>]*>([\\s\\S]*?)</(?:div|h2|h3|span)>`, "i").exec(html);
  return match ? normaliseWhitespace(htmlToText(match[1])) : null;
}

/**
 * The sign-off every release ends with: "***", initials like "MJPS/VJ", the
 * release id. Recognised by shape rather than listed, because the initials
 * are different on every release.
 */
function trimSignOff(paragraphs: string[]): string[] {
  const out: string[] = [];
  for (const paragraph of paragraphs) {
    if (/^\*{3,}$/.test(paragraph)) break;
    if (/^\(?Release ID/i.test(paragraph)) break;
    if (/^[A-Z]{1,6}(\s*[/\\]\s*[A-Z.]{1,8}){1,4}\s*(\(.*\))?$/.test(paragraph)) break;
    out.push(paragraph);
  }
  return out;
}

export function parseRelease(html: string, prid: number): PibRelease | null {
  const title = byId(html, "Titleh2");
  const stamp = byId(html, "PrDateTime");
  if (!title || !stamp) return null;

  const { date, office } = parsePibDate(stamp);
  if (!date) return null;

  // The body runs from the date line to the release-id block.
  const start = html.search(/id=["']PrDateTime["']/i);
  const endCandidates = [/id=["']ReleaseId["']/i, /Visitor Counter/i]
    .map((pattern) => html.slice(start).search(pattern))
    .filter((index) => index > 0);
  const end = endCandidates.length > 0 ? start + Math.min(...endCandidates) : html.length;

  const region = html.slice(start, end).replace(/^[\s\S]*?<\/div>/, "");
  const paragraphs = htmlToText(region)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const body = trimSignOff(paragraphs).join("\n\n");
  const ministry = byId(html, "MinistryName");
  const { language } = detectLanguage(`${title} ${body.slice(0, 2000)}`);

  return {
    prid,
    ministry: ministry && ministry.length < 160 ? ministry : null,
    title,
    body,
    publishedAt: date,
    office,
    language,
    kind: /^(text of|english rendering|pm'?s (address|speech|remarks))/i.test(title)
      ? "policy_speech"
      : "press_release",
  };
}

export async function fetchRelease(prid: number): Promise<PibRelease | null> {
  try {
    const html = await fetchText(releaseUrl(prid), { retries: 2, timeoutMs: 25_000 });
    return parseRelease(html, prid);
  } catch {
    return null;
  }
}

/** PRIDs currently in the English RSS feed. */
export async function listRecentPrids(): Promise<number[]> {
  const xml = await fetchText(PIB_RSS_URL, { accept: "application/rss+xml, text/xml" });
  const prids = [...xml.matchAll(/PRID=(\d+)/g)].map((m) => Number(m[1]));
  return [...new Set(prids)].sort((a, b) => a - b);
}

/**
 * The release nearest `prid` that exists. Some PRIDs are unpublished or
 * withdrawn and return an empty shell, so probes step forward a few times.
 */
async function probe(prid: number, attempts = 8): Promise<PibRelease | null> {
  for (let offset = 0; offset < attempts; offset++) {
    const release = await fetchRelease(prid + offset);
    if (release) return release;
  }
  return null;
}

/**
 * The first PRID published on or after `date`, by binary search.
 *
 * PRIDs increase with time, so the search is over the number line with the
 * release date as the key. ~15 probes to locate any date in the last year.
 */
export async function findPridAtDate(date: Date, upper: number): Promise<number> {
  // ~400 PRIDs a day, with generous margin so the lower bound is really below.
  const days = Math.max(1, (Date.now() - date.getTime()) / 86_400_000);
  let lo = Math.max(1, upper - Math.ceil(days * 700));
  let hi = upper;

  while (hi - lo > 50) {
    const mid = Math.floor((lo + hi) / 2);
    const release = await probe(mid);
    if (!release || release.publishedAt < date) lo = mid;
    else hi = mid;
  }
  return lo;
}

export interface PibScanOptions {
  from: number;
  to: number;
  /** Read every nth PRID. 1 reads everything; backfill uses a stride to stay polite. */
  stride?: number;
  concurrency?: number;
  onProgress?: (done: number, total: number, english: number) => void;
}

/** English releases within a PRID range. */
export async function scanReleases(options: PibScanOptions): Promise<PibRelease[]> {
  const { from, to, stride = 1, concurrency = 4, onProgress } = options;
  const prids: number[] = [];
  for (let prid = from; prid <= to; prid += stride) prids.push(prid);

  const { mapPool } = await import("./http");
  const found: PibRelease[] = [];
  let done = 0;

  await mapPool(prids, concurrency, async (prid) => {
    const release = await fetchRelease(prid);
    if (release && release.language === "en") found.push(release);
    done++;
    if (onProgress && done % 200 === 0) onProgress(done, prids.length, found.length);
  });

  return found.sort((a, b) => a.prid - b.prid);
}

/** Minimum body length. PIB publishes one-line photo captions as releases. */
const MIN_BODY_CHARACTERS = 300;

export function releaseToDocument(sourceId: string, release: PibRelease): CollectedDocument | null {
  if (release.language !== "en") return null;
  if (release.body.length < MIN_BODY_CHARACTERS) return null;

  const text = `${release.title}\n\n${release.body}`;
  return {
    contentType: release.kind === "policy_speech" ? "speech" : "policy_document",
    contentText: text,
    authorType: "state",
    publishDate: release.publishedAt,
    language: release.language,
    sourceUrl: releaseUrl(release.prid),
    contentHash: contentHash(sourceId, text),
    metadata: {
      location: release.office?.replace(/^PIB\s+/i, "") ?? null,
      topic: null,
      // The issuing ministry, not a person — PIB releases are institutional.
      author: release.ministry,
      engagementCount: 0,
      raw: { prid: release.prid, ministry: release.ministry, office: release.office, kind: release.kind },
    },
  };
}
