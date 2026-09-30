/**
 * Fetch a snapshot of real discourse into data/corpus-real/.
 *
 *   npm run corpus:real                 # last 8 weeks
 *   npm run corpus:real -- --days 28
 *
 * The same collectors the live pipeline uses, run over a historical range and
 * written in the replay format the collect stage reads. A snapshot exists so
 * that analysis can be rerun on identical real text — a drift score that moves
 * because the input moved is indistinguishable from one that moves because the
 * code did.
 *
 * Output is gitignored. Reddit content belongs to its authors; the snapshot is
 * rebuilt from the public archive rather than redistributed.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CollectedDocument } from "@/lib/brightdata/collectors";
import { findPridAtDate, listRecentPrids, releaseToDocument, scanReleases } from "@/lib/collectors/pib";
import { collectReddit } from "@/lib/collectors/reddit";
import { REAL_SOURCES } from "@/lib/collectors/sources";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const days = Number(arg("days", "56"));
const outDir = arg("out", join(process.cwd(), "data", "corpus-real"));
const pibStride = Number(arg("pib-stride", "3"));
const only = arg("only", "pib,reddit").split(",");

const before = new Date();
const after = new Date(before.getTime() - days * 86_400_000);

function toRecords(documents: CollectedDocument[]) {
  return documents
    .sort((a, b) => a.publishDate.getTime() - b.publishDate.getTime())
    .map((d) => ({
      text: d.contentText,
      published_at: d.publishDate.toISOString(),
      url: d.sourceUrl,
      topic: d.metadata.topic,
      location: d.metadata.location,
      engagement: d.metadata.engagementCount,
      language: d.language,
      content_type: d.contentType,
      author: d.metadata.author,
    }));
}

async function write(slug: string, documents: CollectedDocument[]): Promise<void> {
  const path = join(outDir, `${slug}.json`);
  await writeFile(path, JSON.stringify(toRecords(documents), null, 1));
  const languages = new Map<string, number>();
  for (const d of documents) languages.set(d.language, (languages.get(d.language) ?? 0) + 1);
  console.log(`wrote ${documents.length} documents → ${path}  ${JSON.stringify(Object.fromEntries(languages))}`);
}

async function fetchPib(): Promise<void> {
  const source = REAL_SOURCES.find((s) => s.slug === "pib-english-releases")!;
  const latest = Math.max(...(await listRecentPrids()));
  console.log(`[pib] latest PRID ${latest}; locating ${after.toISOString().slice(0, 10)}…`);
  const first = await findPridAtDate(after, latest);
  console.log(`[pib] scanning PRIDs ${first}…${latest} with stride ${pibStride}`);

  const releases = await scanReleases({
    from: first,
    to: latest + 40,
    stride: pibStride,
    concurrency: 4,
    onProgress: (done, total, english) => console.log(`[pib] ${done}/${total} probed · ${english} English`),
  });

  const documents = releases
    .filter((r) => r.publishedAt >= after)
    .map((r) => releaseToDocument(source.slug, r))
    .filter((d): d is CollectedDocument => d !== null);
  await write(source.slug, documents);
}

async function fetchRedditSource(slug: string): Promise<void> {
  const source = REAL_SOURCES.find((s) => s.slug === slug)!;
  const documents = await collectReddit(source.slug, {
    subreddits: source.subreddits!,
    after,
    before,
    threadsPerDay: source.threadsPerDay,
    commentsPerThread: source.commentsPerThread,
    log: console.log,
  });
  await write(slug, documents);
}

async function main(): Promise<void> {
  await mkdir(outDir, { recursive: true });
  console.log(`fetching ${days} days: ${after.toISOString()} → ${before.toISOString()}`);

  const jobs: Array<Promise<void>> = [];
  if (only.includes("pib")) jobs.push(fetchPib());
  // `--only reddit` fetches every Reddit source; `--only reddit-india` just one.
  for (const source of REAL_SOURCES.filter((s) => s.kind === "reddit_archive")) {
    if (only.includes("reddit") || only.includes(source.slug)) jobs.push(fetchRedditSource(source.slug));
  }

  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === "rejected") console.error("job failed:", result.reason);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
