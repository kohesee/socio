/**
 * Reddit, through the Arctic Shift archive.
 *
 * Reddit's own JSON API now answers unauthenticated requests with 403. Arctic
 * Shift (https://arctic-shift.photon-reddit.com) mirrors Reddit within minutes
 * and — the reason it is used rather than an OAuth app — can be queried by
 * date range. Live collection and historical backfill are then one code path
 * with a different `after`, and a backfill of real weeks is possible at all.
 *
 * What is kept, and why:
 *
 *   · self posts: title and body are the author's own words;
 *   · comments on the day's most-discussed posts: where the public vocabulary
 *     actually is, since most r/india posts are one line and a link;
 *   · NOT link posts. Their text is the headline of the article they share —
 *     press register, copied — and admitting it as grassroots language would
 *     put newspaper phrasing on the public side of every comparison.
 *
 * Nothing identifying is stored. Author names are used only to drop bots and
 * are then discarded; the permalink is kept for context preservation.
 */

import { contentHash, type CollectedDocument } from "@/lib/brightdata/collectors";
import { cleanMarkdown, detectLanguage, isRemovedOrBot } from "./text";
import { fetchJson, mapPool, sleep } from "./http";

const API = "https://arctic-shift.photon-reddit.com/api";

interface ArcticPost {
  id: string;
  created_utc: number;
  title?: string;
  selftext?: string;
  num_comments?: number;
  score?: number;
  subreddit?: string;
  /** For a self post, the post's own permalink; for a link post, the link. */
  url?: string;
  over_18?: boolean;
  author?: string;
  link_flair_text?: string | null;
}

/**
 * The archive's field whitelist has no `is_self`; a self post is one whose url
 * is its own comments page.
 */
function isSelfPost(post: ArcticPost): boolean {
  return Boolean(post.url && post.url.includes(`/comments/${post.id}`));
}

interface ArcticComment {
  id: string;
  created_utc: number;
  body?: string;
  score?: number;
  author?: string;
  link_id?: string;
  subreddit?: string;
}

const POST_FIELDS =
  "id,created_utc,title,selftext,num_comments,score,subreddit,url,over_18,author,link_flair_text";
const COMMENT_FIELDS = "id,created_utc,body,score,author,link_id,subreddit";

/** Posts in [after, before), oldest first, following the archive's 100-row pages. */
export async function fetchPosts(
  subreddit: string,
  after: Date,
  before: Date,
  maxPosts = 2000,
): Promise<ArcticPost[]> {
  const out: ArcticPost[] = [];
  const seen = new Set<string>();
  let cursor = Math.floor(after.getTime() / 1000);
  const end = Math.floor(before.getTime() / 1000);

  while (cursor < end && out.length < maxPosts) {
    const url =
      `${API}/posts/search?subreddit=${encodeURIComponent(subreddit)}` +
      `&after=${cursor}&before=${end}&limit=100&sort=asc&fields=${POST_FIELDS}`;
    const response = await fetchJson<{ data: ArcticPost[] | null; error?: string }>(url, { retries: 4 });
    const page = response.data ?? [];
    if (page.length === 0) break;

    let advanced = false;
    for (const post of page) {
      if (seen.has(post.id)) continue;
      seen.add(post.id);
      out.push(post);
      advanced = true;
    }

    const last = page[page.length - 1].created_utc;
    // Many posts can share a second; step past it only when a page made no progress.
    cursor = advanced ? last : last + 1;
    if (page.length < 100) break;
    await sleep(250);
  }

  return out;
}

export async function fetchComments(postId: string, limit = 100): Promise<ArcticComment[]> {
  const url = `${API}/comments/search?link_id=${postId}&limit=${limit}&fields=${COMMENT_FIELDS}`;
  const response = await fetchJson<{ data: ArcticComment[] | null }>(url, { retries: 4 });
  return response.data ?? [];
}

/** Minimum length after cleaning. Shorter than this is "this", "lol", "+1". */
const MIN_CHARACTERS = 60;

/** The archive does not return permalinks; they are reconstructed from ids. */
function postLink(subreddit: string | undefined, postId: string): string | null {
  return subreddit ? `https://www.reddit.com/r/${subreddit}/comments/${postId}/` : null;
}

function commentLink(subreddit: string | undefined, linkId: string | undefined, commentId: string): string | null {
  if (!subreddit || !linkId) return null;
  return `https://www.reddit.com/r/${subreddit}/comments/${linkId.replace(/^t3_/, "")}/_/${commentId}/`;
}

function toDocument(
  sourceId: string,
  kind: "post" | "public_comment",
  text: string,
  createdUtc: number,
  subreddit: string | undefined,
  link: string | null,
  engagement: number,
  flair: string | null = null,
): CollectedDocument | null {
  if (text.length < MIN_CHARACTERS) return null;
  const { language } = detectLanguage(text);

  return {
    contentType: kind,
    contentText: text,
    authorType: "grassroots",
    publishDate: new Date(createdUtc * 1000),
    language,
    sourceUrl: link,
    contentHash: contentHash(sourceId, text),
    metadata: {
      location: subreddit ? `r/${subreddit}` : null,
      topic: flair,
      // The community, never the poster.
      author: subreddit ? `r/${subreddit}` : null,
      engagementCount: Math.max(0, engagement),
      raw: { platform: "reddit", subreddit: subreddit ?? null, kind },
    },
  };
}

export function postToDocument(sourceId: string, post: ArcticPost): CollectedDocument | null {
  if (!isSelfPost(post) || post.over_18) return null;
  const body = post.selftext ?? "";
  if (isRemovedOrBot(body, post.author)) return null;

  const text = cleanMarkdown([post.title ?? "", body].filter(Boolean).join("\n\n"));
  return toDocument(
    sourceId, "post", text, post.created_utc, post.subreddit,
    postLink(post.subreddit, post.id), (post.score ?? 0) + (post.num_comments ?? 0),
    post.link_flair_text ?? null,
  );
}

export function commentToDocument(sourceId: string, comment: ArcticComment): CollectedDocument | null {
  const body = comment.body ?? "";
  if (isRemovedOrBot(body, comment.author)) return null;
  return toDocument(
    sourceId, "public_comment", cleanMarkdown(body), comment.created_utc,
    comment.subreddit, commentLink(comment.subreddit, comment.link_id, comment.id), comment.score ?? 0,
  );
}

export interface RedditCollectOptions {
  subreddits: string[];
  /** Posts created in [after, before) are collected. */
  after: Date;
  before: Date;
  /**
   * Threads whose comments are read are chosen from posts created in this
   * range, which defaults to the post range.
   *
   * Live polling passes a range two days behind. A thread's comment count is
   * meaningless an hour after posting, and choosing "the day's top threads"
   * from each half-hour poll would read 48 polls' worth of top threads a day —
   * a comment volume the backfill never collects, so the corpus would change
   * character the moment it went live.
   */
  threadsAfter?: Date;
  threadsBefore?: Date;
  /** Comments are fetched for this many of each day's most-commented posts, per subreddit. */
  threadsPerDay?: number;
  commentsPerThread?: number;
  /** Posts read per subreddit per day: the first N of the day. */
  postsPerDay?: number;
  log?: (message: string) => void;
}

/**
 * Posts day by day, each day with its own cap. One cap across the whole range
 * fills up on the first days of it: r/bangalore's 2,000 posts ran out ten days
 * into an eight-week backfill, and the rest of the period would have looked
 * like the public had fallen silent.
 */
async function postsByDay(subreddit: string, after: Date, before: Date, perDay: number): Promise<ArcticPost[]> {
  const posts: ArcticPost[] = [];
  for (let day = after.getTime(); day < before.getTime(); day += 86_400_000) {
    const dayEnd = Math.min(day + 86_400_000, before.getTime());
    posts.push(...(await fetchPosts(subreddit, new Date(day), new Date(dayEnd), perDay)));
  }
  return posts;
}

/**
 * Collect posts and comments from a set of subreddits over a period.
 *
 * Every post is a candidate, link posts included, when choosing which threads
 * to read comments from: a news link with four hundred replies is where the
 * public argued about that news, even though the link's own title is excluded.
 */
export async function collectReddit(
  sourceId: string,
  options: RedditCollectOptions,
): Promise<CollectedDocument[]> {
  const { threadsPerDay = 4, commentsPerThread = 60, postsPerDay = 300, log = () => {} } = options;
  const threadsAfter = options.threadsAfter ?? options.after;
  const threadsBefore = options.threadsBefore ?? options.before;
  const sameRange =
    threadsAfter.getTime() === options.after.getTime() &&
    threadsBefore.getTime() === options.before.getTime();

  // Subreddits in parallel, a few at a time: each is a few hundred archive
  // requests, and one after another made an eight-week backfill of seven city
  // subreddits take over an hour.
  const perSubreddit = await mapPool(options.subreddits, 3, async (subreddit) => {
    const documents: CollectedDocument[] = [];
    const posts = await postsByDay(subreddit, options.after, options.before, postsPerDay);
    let kept = 0;

    for (const post of posts) {
      const document = postToDocument(sourceId, post);
      if (document) {
        documents.push(document);
        kept++;
      }
    }

    const candidates =
      threadsBefore <= threadsAfter
        ? []
        : sameRange
          ? posts
          : await postsByDay(subreddit, threadsAfter, threadsBefore, postsPerDay);

    const byDay = new Map<string, ArcticPost[]>();
    for (const post of candidates) {
      if (post.over_18 || (post.num_comments ?? 0) < 5) continue;
      const day = new Date(post.created_utc * 1000).toISOString().slice(0, 10);
      const list = byDay.get(day) ?? [];
      list.push(post);
      byDay.set(day, list);
    }

    let comments = 0;
    for (const [, dayPosts] of [...byDay].sort()) {
      const threads = dayPosts
        .sort((a, b) => (b.num_comments ?? 0) - (a.num_comments ?? 0))
        .slice(0, threadsPerDay);

      for (const thread of threads) {
        try {
          for (const comment of await fetchComments(thread.id, commentsPerThread)) {
            const document = commentToDocument(sourceId, comment);
            if (document) {
              documents.push(document);
              comments++;
            }
          }
        } catch (error) {
          log(`[reddit] comments for ${thread.id} failed: ${error instanceof Error ? error.message : error}`);
        }
        await sleep(300);
      }
    }

    log(`[reddit] r/${subreddit}: ${posts.length} posts seen, ${kept} self posts kept, ${comments} comments kept`);
    return documents;
  });

  const documents = perSubreddit.flat();

  return documents;
}
