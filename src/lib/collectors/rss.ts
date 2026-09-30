/**
 * RSS 2.0 and Atom feeds.
 *
 * The previous `rss` path JSON-parsed the body and, when that failed, handed
 * the entire feed to the article extractor as if it were one web page — so a
 * feed of forty items became one document, or none. Feeds are lists; this
 * reads them as lists.
 */

import { contentHash, type CollectedDocument } from "@/lib/brightdata/collectors";
import type { AuthorType, ContentType } from "@/lib/supabase/types";
import { decodeEntities, detectLanguage, htmlToText } from "./text";

export interface FeedItem {
  title: string;
  link: string | null;
  summary: string;
  publishedAt: Date | null;
}

function tag(block: string, name: string): string | null {
  const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block);
  if (!match) return null;
  const inner = match[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1");
  return inner.trim();
}

export function parseFeed(xml: string): FeedItem[] {
  const blocks = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]);

  return blocks.map((block) => {
    const atomLink = /<link\b[^>]*href=["']([^"']+)["']/i.exec(block)?.[1] ?? null;
    const date = tag(block, "pubDate") ?? tag(block, "published") ?? tag(block, "updated") ?? tag(block, "dc:date");
    const parsed = date ? new Date(decodeEntities(date)) : null;

    return {
      title: htmlToText(tag(block, "title") ?? ""),
      link: tag(block, "link") || atomLink,
      summary: htmlToText(
        decodeEntities(tag(block, "content:encoded") ?? tag(block, "description") ?? tag(block, "summary") ?? tag(block, "content") ?? ""),
      ),
      publishedAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : null,
    };
  });
}

export function feedItemToDocument(
  sourceId: string,
  item: FeedItem,
  options: { authorType: AuthorType; contentType: ContentType },
): CollectedDocument | null {
  const text = [item.title, item.summary].filter(Boolean).join("\n\n");
  if (text.length < 80) return null;

  return {
    contentType: options.contentType,
    contentText: text,
    authorType: options.authorType,
    publishDate: item.publishedAt ?? new Date(),
    language: detectLanguage(text).language,
    sourceUrl: item.link,
    contentHash: contentHash(sourceId, text),
    metadata: {
      location: null,
      topic: null,
      author: null,
      engagementCount: 0,
      raw: { feed: true, declared_publish_date: item.publishedAt?.toISOString() ?? null },
    },
  };
}
