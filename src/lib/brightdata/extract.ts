/**
 * HTML → text extraction for Web Unlocker responses.
 *
 * Government portals and regional news sites have no Bright Data dataset, so
 * they come back as raw HTML and the main-content extraction is ours to do.
 *
 * A readability-style density heuristic rather than a DOM parser: the pipeline
 * runs in Node with no DOM, and pulling in jsdom to parse pages we only ever
 * read text out of is a large dependency for a small job. The trade-off is that
 * this is fooled by unusual markup, which is why every extraction records
 * `confidence` and why the source URL is stored alongside the text — a
 * suspicious document can always be checked against the original.
 */

export interface ExtractedDocument {
  title: string | null;
  text: string;
  /** Publication date if the page declared one in metadata. */
  publishedAt: Date | null;
  author: string | null;
  /** Rough confidence that this is the article body rather than navigation. */
  confidence: number;
}

/** Elements whose content is never article text. */
const STRIP_BLOCKS =
  /<(script|style|noscript|svg|iframe|form|nav|header|footer|aside|button|select|template)\b[^>]*>[\s\S]*?<\/\1>/gi;

/** Self-closing or void tags that carry no text. */
const STRIP_VOID = /<(br|hr|img|input|meta|link|source)\b[^>]*\/?>/gi;

/** Block-level tags, replaced with newlines so paragraphs survive. */
const BLOCK_TAGS =
  /<\/?(p|div|section|article|h[1-6]|li|ul|ol|tr|td|th|table|blockquote|pre)\b[^>]*>/gi;

const ANY_TAG = /<[^>]+>/g;

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'",
  "&apos;": "'", "&nbsp;": " ", "&mdash;": "—", "&ndash;": "–",
  "&hellip;": "…", "&rsquo;": "'", "&lsquo;": "'", "&rdquo;": '"',
  "&ldquo;": '"', "&times;": "×", "&middot;": "·", "&bull;": "•",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&[a-z]+;|&#\d+;|&#x[0-9a-f]+;/gi, (entity) => {
      const named = HTML_ENTITIES[entity.toLowerCase()];
      if (named) return named;

      const decimal = /^&#(\d+);$/.exec(entity);
      if (decimal) return String.fromCodePoint(Number(decimal[1]));

      const hex = /^&#x([0-9a-f]+);$/i.exec(entity);
      if (hex) return String.fromCodePoint(Number.parseInt(hex[1], 16));

      return entity;
    });
}

function readMeta(html: string, ...names: string[]): string | null {
  for (const name of names) {
    // Handles both attribute orders: content-then-name and name-then-content.
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']*)["']`, "i"),
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${name}["']`, "i"),
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(html);
      if (match?.[1]) return decodeEntities(match[1]).trim();
    }
  }
  return null;
}

/**
 * Score a text block for how article-like it is.
 *
 * Real prose has long sentences and few links. Navigation has short fragments
 * and high link density — so the ratio of comma count to length, and the
 * absence of pipe/bullet separators, separates the two surprisingly well.
 */
function blockScore(block: string): number {
  const length = block.length;
  if (length < 40) return 0;

  const commas = (block.match(/,/g) ?? []).length;
  const separators = (block.match(/[|•·»›]/g) ?? []).length;
  const words = block.split(/\s+/).length;
  const avgWordLength = length / Math.max(words, 1);

  let score = Math.min(length / 100, 20); // longer is better, with diminishing returns
  score += commas * 2;                    // prose punctuation
  score -= separators * 5;                // menu furniture
  if (avgWordLength > 12) score -= 10;    // concatenated link text
  if (words < 12) score -= 5;             // fragment

  return score;
}

export function extractFromHtml(html: string, sourceUrl?: string): ExtractedDocument {
  const title =
    readMeta(html, "og:title", "twitter:title") ??
    (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
      ? decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)![1]).trim()
      : null);

  const author = readMeta(html, "article:author", "author", "og:article:author");

  const dateString = readMeta(
    html,
    "article:published_time",
    "og:published_time",
    "datePublished",
    "publishdate",
    "date",
  );
  const parsedDate = dateString ? new Date(dateString) : null;
  const publishedAt =
    parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;

  // Strip non-content elements, then flatten remaining markup to text with
  // block boundaries preserved as newlines.
  const stripped = html
    .replace(STRIP_BLOCKS, " ")
    .replace(STRIP_VOID, "\n")
    .replace(BLOCK_TAGS, "\n")
    .replace(ANY_TAG, " ");

  const blocks = decodeEntities(stripped)
    .split("\n")
    .map((b) => b.replace(/\s+/g, " ").trim())
    .filter((b) => b.length > 0);

  const scored = blocks
    .map((block) => ({ block, score: blockScore(block) }))
    .filter((b) => b.score > 0);

  if (scored.length === 0) {
    return { title, text: "", publishedAt, author, confidence: 0 };
  }

  // Keep blocks scoring at least a third of the best one. A fixed threshold
  // would either drop short paragraphs on dense pages or admit menus on sparse
  // ones; scaling to the page's own best block adapts to both.
  const best = Math.max(...scored.map((s) => s.score));
  const kept = scored.filter((s) => s.score >= best / 3).map((s) => s.block);

  const text = kept.join("\n\n");

  // Confidence from how much of the page survived filtering. A page where the
  // content is a small fraction of the markup is more likely a listing page
  // than an article.
  const retained = text.length / Math.max(blocks.join(" ").length, 1);
  const confidence = Math.min(1, Math.max(0.1, retained * 1.5));

  void sourceUrl; // kept in the signature for call-site clarity and future per-domain rules

  return { title, text, publishedAt, author, confidence };
}
