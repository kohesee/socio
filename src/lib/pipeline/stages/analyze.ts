/**
 * Stage 2 · Per-document NLP.
 *
 * Drains the parsed-content topic, and for each document computes sentiment,
 * keywords, entities and token counts, then writes an `nlp_processing_result`
 * row and marks the document processed.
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
import { extractPhrases } from "@/lib/pipeline/python";
import { buildTfidf, topTerms } from "@/lib/nlp/tfidf";
import { lexicalDiversity, ngrams, tokenStrings } from "@/lib/nlp/tokenize";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import type { AuthorType, DigitalContent } from "@/lib/supabase/types";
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

    if (messages.length === 0) {
      return { processed: 0, failed: 0, skipped: true, message: "queue empty" };
    }

    const contentIds = messages.map((m) => m.payload.content_id).filter(Boolean);

    const { data: documents, error } = await context.db
      .from("digital_content_master")
      .select("content_id, content_text, author_type, publish_date, source_id, language")
      .in("content_id", contentIds);

    if (error) throw new Error(`could not load batch: ${error.message}`);

    const loaded = (documents ?? []) as Array<
      Pick<DigitalContent, "content_id" | "content_text" | "author_type" | "publish_date" | "source_id" | "language">
    >;

    // Documents in other languages are kept in the corpus, verbatim, and not
    // analysed: the sentiment lexicon, stopwords and POS tagger here are
    // English, and run over Hinglish they produce confident nonsense rather
    // than an error. They are marked processed so they leave the queue.
    const rows = loaded.filter((row) => row.language === ANALYSIS_LANGUAGE);
    const skippedIds = loaded.filter((row) => row.language !== ANALYSIS_LANGUAGE).map((row) => row.content_id);
    if (skippedIds.length > 0) {
      const { error: skipError } = await context.db
        .from("digital_content_master")
        .update({ processed_at: new Date().toISOString() })
        .in("content_id", skippedIds);
      if (skipError) throw new Error(`could not mark non-English documents: ${skipError.message}`);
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
      const { error: writeError } = await context.db
        .from("nlp_processing_result")
        .upsert(nlpRows, { onConflict: "content_id,model_id" });
      if (writeError) throw new Error(`nlp result write failed: ${writeError.message}`);

      const { error: markError } = await context.db
        .from("digital_content_master")
        .update({ processed_at: new Date().toISOString() })
        .in(
          "content_id",
          nlpRows.map((r) => r.content_id as string),
        );
      if (markError) throw new Error(`could not mark documents processed: ${markError.message}`);
    }

    await persistGraph(context, entityAccumulator, edgeAccumulator);
    await persistStatePatterns(context, rows, tfidf, tokenised);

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
        (skippedIds.length > 0 ? ` · ${skippedIds.length} non-English set aside` : ""),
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
  const entityList = [...entities.values()];

  const { data: existing } = await context.db
    .from("cultural_knowledge_node")
    .select("node_id, entity_name, entity_type, mention_count")
    .in("entity_name", entityList.map((e) => e.name));

  const existingByKey = new Map(
    (existing ?? []).map((row) => [
      `${row.entity_name.toLowerCase()}${KEY_SEPARATOR}${row.entity_type}`,
      row,
    ]),
  );

  const nodeRows = entityList.map((entity) => {
    const key = `${entity.name.toLowerCase()}${KEY_SEPARATOR}${entity.type}`;
    const previous = existingByKey.get(key);
    const mentionCount = (previous?.mention_count ?? 0) + entity.count;

    return {
      entity_name: entity.name,
      entity_type: entity.type,
      mention_count: mentionCount,
      // Provisional importance: log-damped mention count. Recomputed properly
      // from graph centrality in the metrics stage.
      importance_score: Math.log1p(mentionCount),
      last_seen_date: today,
    };
  });

  const { data: nodes, error: nodeError } = await context.db
    .from("cultural_knowledge_node")
    .upsert(nodeRows, { onConflict: "entity_name,entity_type" })
    .select("node_id, entity_name");

  if (nodeError) {
    context.log(`[nlp] knowledge node write failed: ${nodeError.message}`);
    return;
  }

  if (edges.size === 0) return;

  const nodeIdByName = new Map(
    (nodes ?? []).map((n) => [n.entity_name.toLowerCase(), n.node_id]),
  );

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
  const { error: edgeError } = await context.db.rpc("merge_knowledge_edges", {
    edges: edgeRows,
  });

  if (edgeError) context.log(`[nlp] knowledge edge write failed: ${edgeError.message}`);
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

  const { data: communications, error } = await context.db
    .from("state_communication_master")
    .upsert(
      stateIndices.map(({ row }) => ({
        content_id: row.content_id,
        government_department: "Unattributed",
        policy_area: "General",
        communication_date: row.publish_date.slice(0, 10),
        communication_type: "announcement" as const,
      })),
      { onConflict: "content_id", ignoreDuplicates: true },
    )
    .select("communication_id, content_id");

  if (error) {
    context.log(`[nlp] state communication write failed: ${error.message}`);
    return;
  }

  // ignoreDuplicates returns only newly inserted rows, so re-read for the ones
  // that already existed.
  const { data: allCommunications } = await context.db
    .from("state_communication_master")
    .select("communication_id, content_id")
    .in("content_id", stateIndices.map(({ row }) => row.content_id));

  const communicationByContent = new Map(
    (allCommunications ?? communications ?? []).map((c) => [c.content_id, c.communication_id]),
  );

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

  const { error: patternError } = await context.db
    .from("state_rhetoric_pattern")
    .upsert(patternRows, { onConflict: "communication_id,keyword" });

  if (patternError) context.log(`[nlp] rhetoric pattern write failed: ${patternError.message}`);
}
