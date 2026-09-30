/**
 * Loading a window of the corpus.
 *
 * Every windowed stage reads the same thing — analysed documents published in
 * [start, end), in the analysis language — and used to do it with its own
 * paged PostgREST loop, one of which had no ORDER BY and so could skip or
 * repeat rows between pages. Against Postgres directly there is no row cap and
 * no paging: one query, one consistent snapshot.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import type { Db } from "@/lib/db";
import type { AuthorType } from "@/lib/db/types";

export interface WindowDocument {
  content_id: string;
  content_text: string;
  author_type: AuthorType;
  publish_date: string;
  sentiment_score: number | null;
  topic_id: string | null;
}

export async function loadWindow(
  db: Db,
  start: Date,
  end: Date,
  options: {
    /** Restrict to these registers. Default: every register. */
    registers?: AuthorType[];
    /** Restrict to this language. Default: the analysis language. Null for all. */
    language?: string | null;
  } = {},
): Promise<WindowDocument[]> {
  const language = options.language === undefined ? ANALYSIS_LANGUAGE : options.language;

  return db.query<WindowDocument>(
    `select d.content_id, d.content_text, d.author_type, d.publish_date,
            r.sentiment_score, r.topic_id
     from digital_content_master d
     left join lateral (
       select sentiment_score, topic_id from nlp_processing_result n
       where n.content_id = d.content_id
       order by n.processing_date desc
       limit 1
     ) r on true
     where d.publish_date >= $1 and d.publish_date < $2
       and d.processed_at is not null
       and ($3::text is null or d.language = $3)
       and ($4::author_type[] is null or d.author_type = any($4::author_type[]))
     order by d.publish_date, d.content_id`,
    [start.toISOString(), end.toISOString(), language, options.registers ?? null],
  );
}
