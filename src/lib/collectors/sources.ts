/**
 * The real sources the platform observes.
 *
 * One definition shared by the live collector, the snapshot script and the
 * seed, so a source cannot be configured one way for collection and another
 * for replay. The slug is also the replay file name.
 *
 * Scope is national and civic on both sides: PIB is the central government's
 * voice on every ministry's business; r/india and the metro subreddits are
 * where the public discusses the same business in its own words. A narrower
 * pairing (one ministry, one city) would give cleaner topics and far too little
 * text per window to model.
 */

export interface RealSource {
  slug: string;
  name: string;
  kind: "pib" | "reddit_archive" | "rss";
  sourceType: "government" | "news_media" | "social_media" | "community_forum";
  endpoint: string;
  subreddits?: string[];
  threadsPerDay?: number;
  commentsPerThread?: number;
}

export const REAL_SOURCES: RealSource[] = [
  {
    slug: "pib-english-releases",
    name: "PIB English Releases",
    kind: "pib",
    sourceType: "government",
    endpoint: "https://www.pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3&reg=3",
  },
  {
    slug: "reddit-india",
    name: "Reddit India",
    kind: "reddit_archive",
    sourceType: "social_media",
    endpoint: "https://arctic-shift.photon-reddit.com/api",
    subreddits: ["india", "IndiaSpeaks", "indianews"],
    threadsPerDay: 3,
    commentsPerThread: 50,
  },
  {
    slug: "reddit-indian-cities",
    name: "Reddit Indian Cities",
    kind: "reddit_archive",
    sourceType: "community_forum",
    endpoint: "https://arctic-shift.photon-reddit.com/api",
    subreddits: ["bangalore", "mumbai", "delhi", "hyderabad", "chennai", "pune", "kolkata"],
    threadsPerDay: 1,
    commentsPerThread: 40,
  },
  {
    slug: "the-hindu-national",
    name: "The Hindu National",
    kind: "rss",
    sourceType: "news_media",
    endpoint: "https://www.thehindu.com/news/national/feeder/default.rss",
  },
];

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
