/**
 * Stage 2 · Per-document NLP.
 *
 * Drains the parsed-content topic, and for each document computes sentiment,
 * keywords, entities and token counts, then writes an `nlp_processing_result`
 * row and marks the document processed. Each batch is also embedded (stored in
 * `digital_content_master.embedding`) for the topic model.
 *
 * Everything here is per-document and order-independent, which is what lets the
 * batch be processed in one pass and the queue be drained by several workers at
 * once. The corpus-level work — topic modelling, drift — is deliberately in
 * later stages, because those need the whole window and cannot be done a
 * document at a time.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import { analyzeSentiment } from "@/lib/nlp/sentiment";
import { coOccurrenceEdges, extractEntities } from "@/lib/nlp/entities";
import { embedDocuments, extractPhrases } from "@/lib/pipeline/python";
import { buildTfidf, topTerms } from "@/lib/nlp/tfidf";
import { lexicalDiversity, ngrams, tokenStrings } from "@/lib/nlp/tokenize";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import type { AuthorType, DigitalContent } from "@/lib/db/types";
import { TOPICS } from "../bus";
import { type PipelineContext, type StageResult, runStage } from "../context";
import { ensureModel } from "../models";

/**
 * Composite-key separator.
 *
 * U+0000 cannot occur in extracted text, so a key built by joining parts with
 * it can never collide with a key whose parts happen to contain the separator.
 * Written as an escape rather than a literal byte, which would be invisible in
 * review.
 */
const KEY_SEPARATOR = "\u0000";

interface QueuedContent {
  content_id: string;
}

export async function analyzeStage(context: PipelineContext): Promise<StageResult> {
  return runStage(context, "nlp", async () => {
    const messages = await context.bus.consume<QueuedContent>(
      TOPICS.PARSED_CONTENT,
      context.config.batchSize,
    );

    let contentIds = messages.map((m) => m.payload.content_id).filter(Boolean);

    // Nothing on the topic: sweep for documents that were stored but never
    // published. Writing to Postgres and publishing to Kafka are two systems,
    // so a crash between them leaves a document collected and never analysed.
    // Ten minutes' grace keeps the sweep from racing a publish in flight.
    let swept = false;
    if (messages.length === 0) {
      const orphans = await context.db.query<{ content_id: string }>(
        `select content_id from digital_content_master
         where processed_at is null and collected_at < now() - interval '10 minutes'
         order by collected_at
         limit $1`,
        [context.config.batchSize],
      );
      if (orphans.length === 0) {
        return { processed: 0, failed: 0, skipped: true, message: "queue empty" };
      }
      contentIds = orphans.map((o) => o.content_id);
      swept = true;
    }

    const loaded = await context.db.query<
      Pick<DigitalContent, "content_id" | "content_text" | "author_type" | "publish_date" | "source_id" | "language">
    >(
      `select content_id, content_text, author_type, publish_date, source_id, language
       from digital_content_master
       where content_id = any($1::uuid[])`,
      [contentIds],
    );

    // Documents in other languages are kept in the corpus, verbatim, and not
    // analysed: the sentiment lexicon, stopwords and POS tagger here are
    // English, and run over Hinglish they produce confident nonsense rather
    // than an error. They are marked processed so they leave the queue.
    const rows = loaded.filter((row) => row.language === ANALYSIS_LANGUAGE);
    const skippedIds = loaded.filter((row) => row.language !== ANALYSIS_LANGUAGE).map((row) => row.content_id);
    if (skippedIds.length > 0) {
      await context.db.query(
        "update digital_content_master set processed_at = now() where content_id = any($1::uuid[])",
        [skippedIds],
      );
    }

    if (rows.length === 0) {
      if (skippedIds.length > 0) {
        await Promise.all(messages.map((m) => context.bus.ack(m.id)));
        return { processed: 0, failed: 0, message: `${skippedIds.length} non-English documents set aside` };
      }
      // The queue referenced documents that no longer exist. Ack them so they
      // do not cycle forever.
      await Promise.all(messages.map((m) => context.bus.ack(m.id)));
      return { processed: 0, failed: 0, skipped: true, message: "batch resolved to no rows" };
    }

    /*
     * `nlp_processing_result` carries a single model_id, but this stage runs
     * two models: the sentiment scorer and the entity extractor. The row is
     * attributed to the sentiment model, which produces its only numeric
     * output; the entity model's version is discoverable through the registry,
     * where all five models are registered at worker startup.
     *
     * This is a genuine simplification of the specification's schema, and it is
     * the right one at this scale: splitting the row per model would double the
     * table for one extra version string, and the two models are always run
     * together by the same code path.
     */
    const sentimentModel = await ensureModel(context, "sentiment_model");

    // TF-IDF is fitted over this batch to rank each document's own keywords.
    // Batch-local IDF is a real approximation: a term's weight depends on which
    // other documents happen to be in the same batch. It is acceptable because
    // these keywords feed per-document display and entity salience, while every
    // cross-document claim the platform makes — narrative gap, topic evolution,
    // drift — is recomputed later over a whole window with a stable vocabulary.
    const stopwords = stopwordsFor("register-comparison");
    const tokenised = rows.map((row) => {
      const unigrams = tokenStrings(row.content_text, { extraStopwords: stopwords });
      return [...unigrams, ...ngrams(unigrams, 2)];
    });

    const tfidf = buildTfidf(tokenised, { minDocumentFrequency: 1, maxDocumentFrequencyRatio: 0.9 });

    const nlpRows: Array<Record<string, unknown>> = [];
    const entityAccumulator = new Map<
      string,
      { name: string; type: string; count: number; register: AuthorType }
    >();
    const edgeAccumulator = new Map<
      string,
      { source: string; target: string; sourceType: string; targetType: string; confidence: number; count: number; state: number; grassroots: number }
    >();

    // Tag the whole batch in one call.
    //
    // Concepts come from a POS tagger in the Python service rather than from
    // the word-list heuristics that produced `gateway differently` and `detour
    // adds`. Batched because a transformer is far faster on sixty documents at
    // once than on sixty documents one at a time, and because the round trip
    // per document would dominate the tagging.
    //
    // A failure here degrades rather than stops: extractEntities falls back to
    // its heuristics, so the knowledge graph loses quality instead of going
    // empty, and the stage says which happened.
    let phrasesByDocument: Map<number, string[]> | null = null;
    try {
      const tagged = await extractPhrases({
        documents: rows.map((row) => row.content_text),
        stopWords: [...stopwordsFor("register-comparison")],
        // Once in the batch is enough here: the batch is one slice of the
        // corpus, and a concept worth a graph node is filtered later by
        // centrality rather than by how often it appeared in sixty documents.
        minOccurrences: 1,
      });

      phrasesByDocument = new Map();
      for (const phrase of tagged.phrases) {
        for (const documentIndex of phrase.documents) {
          const list = phrasesByDocument.get(documentIndex) ?? [];
          list.push(phrase.text);
          phrasesByDocument.set(documentIndex, list);
        }
      }
    } catch (caught) {
      context.log(
        `[nlp] POS tagging unavailable, falling back to phrase heuristics: ` +
          `${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }

    let processed = 0;
    let failed = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        const sentiment = analyzeSentiment(row.content_text);
        const keywords = topTerms(tfidf.rows[i], tfidf.terms, 15).map((t) => t.term);

        const entities = extractEntities(row.content_text, {
          salientTerms: keywords,
          conceptPhrases: phrasesByDocument?.get(i),
        });

        nlpRows.push({
          content_id: row.content_id,
          model_id: sentimentModel.model_id,
          extracted_entities: entities,
          sentiment_score: sentiment.score,
          token_count: tokenised[i].length,
          keywords,
        });

        // Accumulate graph nodes and edges across the batch, so one upsert
        // handles the lot rather than a round trip per entity.
        for (const entity of entities) {
          const key = `${entity.text.toLowerCase()}${KEY_SEPARATOR}${entity.type}`;
          const existing = entityAccumulator.get(key);
          if (existing) existing.count++;
          else {
            entityAccumulator.set(key, {
              name: entity.text,
              type: entity.type,
              count: 1,
              register: row.author_type,
            });
          }
        }

        for (const edge of coOccurrenceEdges(entities)) {
          const key = `${edge.source.toLowerCase()}${KEY_SEPARATOR}${edge.target.toLowerCase()}`;
          const existing = edgeAccumulator.get(key);
          if (existing) {
            existing.count++;
            existing.confidence = Math.max(existing.confidence, edge.confidence);
            if (row.author_type === "state") existing.state++;
            if (row.author_type === "grassroots") existing.grassroots++;
          } else {
            edgeAccumulator.set(key, {
              source: edge.source,
              target: edge.target,
              sourceType: edge.sourceType,
              targetType: edge.targetType,
              confidence: edge.confidence,
              count: 1,
              state: row.author_type === "state" ? 1 : 0,
              grassroots: row.author_type === "grassroots" ? 1 : 0,
            });
          }
        }

        processed++;
      } catch (stageError) {
        failed++;
        context.log(
          `[nlp] document ${row.content_id} failed: ${
            stageError instanceof Error ? stageError.message : String(stageError)
          }`,
        );
      }
    }

    if (nlpRows.length > 0) {
      // The result and the processed mark in one transaction, so a document is
      // never marked processed without its result, nor analysed twice because
      // the mark was lost.
      await context.db.transaction(async (tx) => {
        await tx.query(
          `insert into nlp_processing_result
             (content_id, model_id, extracted_entities, sentiment_score, token_count, keywords)
           select x.content_id, x.model_id, x.extracted_entities, x.sentiment_score, x.token_count, x.keywords
           from jsonb_to_recordset($1::jsonb) as x(
             content_id uuid, model_id uuid, extracted_entities jsonb,
             sentiment_score double precision, token_count integer, keywords text[])
           on conflict (content_id, model_id) do update
             set extracted_entities = excluded.extracted_entities,
                 sentiment_score    = excluded.sentiment_score,
                 token_count        = excluded.token_count,
                 keywords           = excluded.keywords,
                 processing_date    = now()`,
          [JSON.stringify(nlpRows)],
        );
        await tx.query(
          "update digital_content_master set processed_at = now() where content_id = any($1::uuid[])",
          [nlpRows.map((r) => r.content_id as string)],
        );
      });
    }

    await persistGraph(context, entityAccumulator, edgeAccumulator);
    await persistStatePatterns(context, rows, tfidf, tokenised);

    // Embed the batch for the topic model now, rather than when its first
    // window is fitted. Not fatal: the topic stage embeds whatever is still
    // missing, so a failure here costs time later, not data.
    const analysed = new Set(nlpRows.map((r) => r.content_id as string));
    const toEmbed = rows.filter((row) => analysed.has(row.content_id));
    let embedded: number | null = null;
    if (toEmbed.length > 0) {
      try {
        embedded = (await embedDocuments(toEmbed.map((r) => r.content_id), toEmbed.map((r) => r.content_text))).computed;
      } catch (error) {
        context.log(`[nlp] embedding left to the topic stage: ${error instanceof Error ? error.message : error}`);
      }
    }

    // Ack only what was written. Anything that threw is nacked and will come
    // back after backoff, or dead-letter once its attempt budget is spent.
    const writtenIds = new Set([...nlpRows.map((r) => r.content_id as string), ...skippedIds]);
    await Promise.all(
      messages.map((message) =>
        writtenIds.has(message.payload.content_id)
          ? context.bus.ack(message.id)
          : context.bus.nack(message.id, "document analysis failed"),
      ),
    );

    const diversity = lexicalDiversity(tokenised.flat());

    return {
      processed,
      failed,
      message:
        `entities:${entityAccumulator.size} edges:${edgeAccumulator.size} ttr:${diversity.toFixed(3)}` +
        (embedded !== null ? ` embedded:${embedded}` : "") +
        (skippedIds.length > 0 ? ` · ${skippedIds.length} non-English set aside` : "") +
        (swept ? " · recovered from the unpublished sweep" : ""),
    };
  });
}

/**
 * Upsert the batch's entities and edges into the knowledge graph.
 *
 * Counts are incremented rather than overwritten, so the graph accumulates
 * evidence across every batch the pipeline has ever run. Postgres has no
 * "upsert with increment" through PostgREST, so existing rows are read first
 * and their counts merged — acceptable because an entity batch is a few hundred
 * rows, not a few hundred thousand.
 */
async function persistGraph(
  context: PipelineContext,
  entities: Map<string, { name: string; type: string; count: number; register: AuthorType }>,
  edges: Map<string, { source: string; target: string; sourceType: string; targetType: string; confidence: number; count: number; state: number; grassroots: number }>,
): Promise<void> {
  if (entities.size === 0) return;

  const today = new Date().toISOString().slice(0, 10);

  // Mention counts are added in the statement itself, so two workers merging
  // the same entity cannot each read the old count and overwrite the other.
  // Importance is provisional (log-damped mentions) until the metrics stage
  // recomputes it from graph centrality.
  let nodes: Array<{ node_id: string; entity_name: string }>;
  try {
    nodes = await context.db.query<{ node_id: string; entity_name: string }>(
      `insert into cultural_knowledge_node
         (entity_name, entity_type, mention_count, importance_score, last_seen_date)
       select x.entity_name, x.entity_type::entity_type, x.mention_count, ln(1 + x.mention_count), $2::date
       from jsonb_to_recordset($1::jsonb) as x(entity_name text, entity_type text, mention_count integer)
       on conflict (entity_name, entity_type) do update
         set mention_count    = cultural_knowledge_node.mention_count + excluded.mention_count,
             importance_score = ln(1 + cultural_knowledge_node.mention_count + excluded.mention_count),
             last_seen_date   = excluded.last_seen_date
       returning node_id, entity_name`,
      [
        JSON.stringify(
          [...entities.values()].map((e) => ({ entity_name: e.name, entity_type: e.type, mention_count: e.count })),
        ),
        today,
      ],
    );
  } catch (error) {
    context.log(`[nlp] knowledge node write failed: ${error instanceof Error ? error.message : error}`);
    return;
  }

  if (edges.size === 0) return;

  const nodeIdByName = new Map(nodes.map((n) => [n.entity_name.toLowerCase(), n.node_id]));

  const edgeRows = [...edges.values()]
    .map((edge) => {
      const sourceNode = nodeIdByName.get(edge.source.toLowerCase());
      const targetNode = nodeIdByName.get(edge.target.toLowerCase());
      if (!sourceNode || !targetNode || sourceNode === targetNode) return null;

      return {
        source_node: sourceNode,
        target_node: targetNode,
        // Co-occurrence supports only an untyped association; see the note in
        // entities.ts on why nothing stronger is asserted here.
        relationship_type: "related_to" as const,
        confidence: edge.confidence,
        evidence_count: edge.count,
        state_evidence: edge.state,
        grassroots_evidence: edge.grassroots,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  if (edgeRows.length === 0) return;

  // Merged additively, not upserted.
  //
  // A plain upsert replaced the row on conflict, so an edge's evidence was
  // whatever the last batch to mention it happened to see rather than the total
  // across the corpus. On the register split that was not an undercount but a
  // falsification: batches rarely mix registers, so an edge seen in forty
  // official documents and then one public document was recorded as purely
  // public. No edge in the graph ever ended up carrying evidence from both
  // sides, which made shared concepts — the whole point of the panel —
  // unreachable. See merge_knowledge_edges().
  await context.db
    .query("select merge_knowledge_edges($1::jsonb)", [JSON.stringify(edgeRows)])
    .catch((error: unknown) =>
      context.log(`[nlp] knowledge edge write failed: ${error instanceof Error ? error.message : error}`),
    );
}

/**
 * Record state-rhetoric patterns for official documents in this batch.
 *
 * Only documents attributed to `state` are profiled, and each needs a
 * `state_communication_master` row to hang the patterns off. Documents that
 * arrived without one get a minimal row created here rather than being dropped —
 * the department and policy area are unknown at collection time for most feeds.
 */
async function persistStatePatterns(
  context: PipelineContext,
  rows: Array<Pick<DigitalContent, "content_id" | "content_text" | "author_type" | "publish_date">>,
  tfidf: ReturnType<typeof buildTfidf>,
  tokenised: string[][],
): Promise<void> {
  const stateIndices = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.author_type === "state");

  if (stateIndices.length === 0) return;

  const contentIds = stateIndices.map(({ row }) => row.content_id);

  // The department is the ministry PIB names on the release, carried in the
  // document's metadata; the synthetic corpus has none and stays Unattributed.
  const communications = await context.db.transaction(async (tx) => {
    await tx.query(
      `insert into state_communication_master
         (content_id, government_department, policy_area, communication_date, communication_type)
       select d.content_id,
              coalesce(nullif(btrim(m.author), ''), 'Unattributed'),
              'General',
              d.publish_date::date,
              (case when d.content_type = 'speech' then 'policy_speech' else 'press_release' end)::communication_type
       from digital_content_master d
       left join content_metadata m on m.content_id = d.content_id
       where d.content_id = any($1::uuid[])
       on conflict (content_id) do nothing`,
      [contentIds],
    );
    return tx.query<{ communication_id: string; content_id: string }>(
      "select communication_id, content_id from state_communication_master where content_id = any($1::uuid[])",
      [contentIds],
    );
  }).catch((error: unknown) => {
    context.log(`[nlp] state communication write failed: ${error instanceof Error ? error.message : error}`);
    return null;
  });
  if (!communications) return;

  const communicationByContent = new Map(communications.map((c) => [c.content_id, c.communication_id]));

  const patternRows: Array<Record<string, unknown>> = [];

  for (const { row, index } of stateIndices) {
    const communicationId = communicationByContent.get(row.content_id);
    if (!communicationId) continue;

    const counts = new Map<string, number>();
    for (const token of tokenised[index]) counts.set(token, (counts.get(token) ?? 0) + 1);

    for (const { term, weight } of topTerms(tfidf.rows[index], tfidf.terms, 20)) {
      patternRows.push({
        communication_id: communicationId,
        keyword: term,
        theme: null,
        sentiment: analyzeSentiment(term).score,
        frequency: counts.get(term) ?? 1,
        tfidf_weight: weight,
      });
    }
  }

  if (patternRows.length === 0) return;

  await context.db
    .query(
      `insert into state_rhetoric_pattern (communication_id, keyword, theme, sentiment, frequency, tfidf_weight)
       select x.communication_id, x.keyword, x.theme, x.sentiment, x.frequency, x.tfidf_weight
       from jsonb_to_recordset($1::jsonb) as x(
         communication_id uuid, keyword text, theme text, sentiment double precision,
         frequency integer, tfidf_weight double precision)
       on conflict (communication_id, keyword) do update
         set sentiment = excluded.sentiment, frequency = excluded.frequency, tfidf_weight = excluded.tfidf_weight`,
      [JSON.stringify(patternRows)],
    )
    .catch((error: unknown) =>
      context.log(`[nlp] rhetoric pattern write failed: ${error instanceof Error ? error.message : error}`),
    );
}
