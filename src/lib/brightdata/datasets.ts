/**
 * Bright Data dataset registry.
 *
 * Dataset IDs are account-visible constants, not secrets, but they do change as
 * Bright Data revises its scrapers — so every one is overridable by environment
 * variable, with the documented public value as the fallback.
 *
 * Only the Reddit IDs below are taken from published documentation. The others
 * are left blank on purpose: guessing a `gd_...` string produces a 400 at
 * collection time with no clue as to why, which is a worse failure than an
 * explicit "not configured". Find the real IDs in the Bright Data dashboard
 * under Web Scraper API → the scraper → API request builder.
 */

export interface DatasetDescriptor {
  /** Stable key used in source configuration rows. */
  key: string;
  /** Human label for the settings UI. */
  label: string;
  /** Bright Data dataset id, or null when not configured. */
  datasetId: string | null;
  /** Whether this dataset supports keyword discovery as well as collect-by-URL. */
  supportsDiscovery: boolean;
  /** Discovery strategy, when supported. */
  discoverBy?: "keyword" | "location" | "category_url";
  /**
   * Field names to request via `custom_output_fields`, narrowing the payload to
   * what the pipeline actually reads. Bright Data bills by record, not field,
   * so this is about transfer size and parsing cost rather than money.
   */
  outputFields?: string;
}

function fromEnv(name: string, fallback: string | null = null): string | null {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : fallback;
}

export const DATASETS: Record<string, DatasetDescriptor> = {
  reddit_posts: {
    key: "reddit_posts",
    label: "Reddit — posts",
    // Documented at docs.brightdata.com/products/scrapers/reddit
    datasetId: fromEnv("BRIGHTDATA_DATASET_REDDIT_POSTS", "gd_lvz8ah06191smkebj4"),
    supportsDiscovery: true,
    discoverBy: "keyword",
    outputFields: "url|title|description|date_posted|community_name|num_comments|num_upvotes",
  },
  reddit_comments: {
    key: "reddit_comments",
    label: "Reddit — comments",
    datasetId: fromEnv("BRIGHTDATA_DATASET_REDDIT_COMMENTS", "gd_lvzdpsdlw09j6t702"),
    supportsDiscovery: false,
    outputFields: "url|comment|date_posted|num_upvotes|post_url",
  },
  x_posts: {
    key: "x_posts",
    label: "X (Twitter) — posts",
    datasetId: fromEnv("BRIGHTDATA_DATASET_X_POSTS"),
    supportsDiscovery: true,
    discoverBy: "keyword",
    outputFields: "url|description|date_posted|likes|reposts|replies|hashtags",
  },
  news_articles: {
    key: "news_articles",
    label: "News articles",
    datasetId: fromEnv("BRIGHTDATA_DATASET_NEWS"),
    supportsDiscovery: true,
    discoverBy: "keyword",
    outputFields: "url|title|content|date_published|author|publisher",
  },
};

export function getDataset(key: string): DatasetDescriptor | null {
  return DATASETS[key] ?? null;
}

/** Datasets that have an ID configured and can actually be collected from. */
export function configuredDatasets(): DatasetDescriptor[] {
  return Object.values(DATASETS).filter((d) => d.datasetId !== null);
}
