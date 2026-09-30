/**
 * Stage 4 · Semantic drift detection.
 *
 * Builds a word-embedding space for the two most recent complete windows,
 * aligns them by orthogonal Procrustes, and records the terms whose vectors
 * moved furthest. See `lib/nlp/embeddings.ts` for the method and why it is
 * this method.
 *
 * This is the most expensive stage and the one most able to mislead, so it is
 * also the most heavily guarded. Every result carries the sample sizes it was
 * computed from, every flagged term is stored with the collocates that are the
 * actual evidence, and nothing reaches a researcher marked as validated — a
 * human has to read the documents and say so.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import { sentences, tokenStrings } from "@/lib/nlp/tokenize";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import { EMBEDDING_DIM } from "@/lib/nlp/embeddings";
import { detectDriftInPython } from "@/lib/pipeline/python";
import { type NamedTopic, describeSenseShift } from "@/lib/nlp/sense";
import type { AuthorType } from "@/lib/supabase/types";
import {
  type PipelineContext,
  type StageResult,
  runStage,
  toDateString,
  windowEnd,
  windowStart,
} from "../context";
import { ensureModel } from "../models";

/** A window with fewer documents than this cannot support a usable space. */
const MIN_WINDOW_DOCUMENTS = 40;

/** Terms reported per run. Beyond this the list stops being reviewable. */
const MAX_REPORTED = 25;

interface WindowText {
  sentences: string[][];
  /** The document each sentence came from, for the noise control's split. */
  groups: number[];
  documentCount: number;
  grassrootsCount: number;
}

/**
 * Load a window as sentence-bounded token streams.
 *
 * Sentence bounding matters: the co-occurrence window must not reach across a
 * full stop, or the context vectors pick up spurious associations between the
 * end of one thought and the start of the next.
 */
async function loadWindowText(
  context: PipelineContext,
  start: Date,
  end: Date,
  register: PipelineContext["config"]["driftRegister"],
): Promise<WindowText> {
  const stopwords = stopwordsFor("register-comparison");
  const pageSize = 1000;

  const out: WindowText = { sentences: [], groups: [], documentCount: 0, grassrootsCount: 0 };

  for (let offset = 0; ; offset += pageSize) {
    let query = context.db
      .from("digital_content_master")
      .select("content_text, author_type")
      .gte("publish_date", start.toISOString())
      .lt("publish_date", end.toISOString())
      // English only: see ANALYSIS_LANGUAGE.
      .eq("language", ANALYSIS_LANGUAGE)
      .not("processed_at", "is", null);
    if (register !== "all") query = query.eq("author_type", register);

    const { data, error } = await query
      .order("publish_date", { ascending: true })
      .order("content_id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(`could not load drift window: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data) {
      const documentIndex = out.documentCount;
      out.documentCount++;
      if ((row.author_type as AuthorType) === "grassroots") out.grassrootsCount++;

      for (const sentence of sentences(row.content_text)) {
        const tokens = tokenStrings(sentence, { extraStopwords: stopwords });
        // A two-token sentence gives the co-occurrence counter nothing to work
        // with and mostly adds noise.
        if (tokens.length >= 3) {
          out.sentences.push(tokens);
          out.groups.push(documentIndex);
        }
      }
    }

    if (data.length < pageSize) break;
  }

  return out;
}

/** Persist per-window term vectors so the UI can explore the space. */
async function storeVectors(
  context: PipelineContext,
  vectors: Record<string, number[]>,
  windowStart: Date,
  modelName: string,
  terms: string[],
): Promise<void> {
  const rows = terms
    .map((term) => {
      const vector = vectors[term];
      if (!vector) return null;

      return {
        content_id: null,
        term,
        window_start: toDateString(windowStart),
        // pgvector's literal form. Built here rather than in Python because the
        // wire format is JSON either way, and a '[1,2,3]' string is the one
        // thing PostgREST would have to be told not to re-encode.
        vector_data: `[${vector.map((v) => v.toFixed(6)).join(",")}]`,
        model_name: modelName,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  if (rows.length === 0) return;

  const { error } = await context.db
    .from("embedding_store")
    .upsert(rows, { onConflict: "term,window_start,model_name" });

  if (error) context.log(`[drift] vector write failed: ${error.message}`);
}

export async function driftStage(
  context: PipelineContext,
  options: { targetWindowStart?: Date } = {},
): Promise<StageResult> {
  return runStage(context, "drift", async () => {
    const { windowDays, windowStepDays, driftMinExcess, driftRegister, minDriftOccurrences } = context.config;

    // Defaults to the two most recent complete windows. `targetWindowStart`
    // names the *current* side of the pair, so the backfill can walk the whole
    // history one consecutive pair at a time.
    const liveWindowStart = windowStart(new Date(), windowDays, windowStepDays);
    const currentStart =
      options.targetWindowStart ??
      new Date(liveWindowStart.getTime() - windowDays * 86_400_000);
    const currentEnd = windowEnd(currentStart, windowDays);

    /*
     * The baseline is one full *span* back, not one step.
     *
     * This is the one place sliding windows must not be used naively. Two
     * windows a single 2-day step apart share five of their seven days, so
     * their embedding spaces are built from nearly the same text and every
     * drift score would be crushed towards zero — the method would measure the
     * overlap rather than the language. Stepping a full span back gives two
     * disjoint 7-day corpora to compare, while the *sequence* of such
     * comparisons still advances every 2 days.
     *
     * So: disjoint windows for each measurement, overlapping series of them.
     */
    const baselineStart = new Date(currentStart.getTime() - windowDays * 86_400_000);
    const baselineEnd = currentStart;

    const [baselineText, currentText] = await Promise.all([
      loadWindowText(context, baselineStart, baselineEnd, driftRegister),
      loadWindowText(context, currentStart, currentEnd, driftRegister),
    ]);

    if (
      baselineText.documentCount < MIN_WINDOW_DOCUMENTS ||
      currentText.documentCount < MIN_WINDOW_DOCUMENTS
    ) {
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message:
          `insufficient corpus — baseline ${baselineText.documentCount}, ` +
          `current ${currentText.documentCount} documents (need ${MIN_WINDOW_DOCUMENTS} each)`,
      };
    }

    const model = await ensureModel(context, "semantic_shift_model");
    const embeddingModel = await ensureModel(context, "embedding_model");

    // The embedding vocabulary is deliberately wider than the drift-reporting
    // threshold. Procrustes alignment is fitted on the terms the two windows
    // share, so a narrow vocabulary means few anchors and a rotation estimated
    // from too little — which manufactures drift rather than measuring it.
    // Every additional common word is a usable anchor even though no one will
    // ever ask whether "district" drifted. Reporting still requires
    // `minDriftOccurrences`; this only widens the space the rotation is fitted in.
    const embeddingMinCount = Math.max(3, Math.floor(minDriftOccurrences / 2));

    // Embedding, alignment and scoring all run in Python — scipy for the
    // Procrustes solve, sklearn for the truncated SVD, NumPy for the similarity
    // matrices. What was several hundred lines of hand-written linear algebra
    // here is now a call, and is checked against a rotation applied on purpose
    // (pipeline/tests/test_drift.py), which the hand-written version had no
    // reference implementation to check against.
    let response;
    try {
      response = await detectDriftInPython({
        baseline: baselineText.sentences,
        current: currentText.sentences,
        baselineGroups: baselineText.groups,
        currentGroups: currentText.groups,
        minOccurrences: minDriftOccurrences,
        minFrequency: embeddingMinCount,
        // Pinned to the column width. embedding_store.vector_data is
        // vector(256) and Postgres rejects anything else — which is the only
        // thing that catches a mismatch, because the drift scores come out fine
        // at any dimensionality.
        dimensions: EMBEDDING_DIM,
      });
    } catch (error) {
      // The service refuses when the windows share too little vocabulary to fit
      // a rotation. That is a refusal to produce a number, not a bug: unaligned
      // scores would be measuring the SVD's arbitrary basis, not the language.
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const measurements = response.measurements;

    // Flagged on the controlled measure: a term must move further between the
    // two periods than it moves between two halves of either one, in every
    // comparison, by a margin. The raw score is kept for display but decides
    // nothing — on real text it is mostly each word's own sampling noise.
    const flagged = measurements
      .filter((m) => m.consistent && m.excess !== null && m.excess >= driftMinExcess)
      .sort((a, b) => (b.excess ?? 0) - (a.excess ?? 0))
      .slice(0, MAX_REPORTED);

    if (flagged.length === 0) {
      return {
        processed: 0,
        failed: 0,
        message:
          `no term moved beyond its noise floor by ${driftMinExcess} ` +
          `(${measurements.length} compared, ${driftRegister} text)`,
      };
    }

    // Dated by the window the comparison ran over, not by wall-clock "today".
    // The unique constraint is (term, detection_date), so stamping every
    // backfilled window with the same date would make each window overwrite the
    // last and leave a single row per term where there should be a history.
    const detectionDate = toDateString(currentStart);

    /*
     * Subjects, for naming the two senses.
     *
     * A drift row previously carried only its collocate lists — the evidence
     * the score came from, and correct, but it left every reader to work out
     * what the change *was*. Locating each collocate set among the tracked
     * subjects turns that into something readable ("moved from Road junction to
     * Portal login") without inventing a gloss. See nlp/sense.ts.
     */
    const { data: topicRows } = await context.db
      .from("topic_master")
      .select("topic_id, topic_name, top_terms")
      .is("retired_at", null);

    const namedTopics: NamedTopic[] = (topicRows ?? []).map((row) => ({
      topicId: row.topic_id,
      name: row.topic_name,
      topTerms: (row.top_terms ?? []) as Array<{ term: string; weight: number }>,
    }));

    /*
     * Report a shift only when the two senses actually differ.
     *
     * Requiring both sides to land in a tracked subject was tried first and was
     * the wrong filter: it dropped `gateway`, the one unambiguous finding in
     * this corpus, because its later sense had no subject to match — while
     * keeping rows like "survey · Line storage → Line storage", which name the
     * same sense twice and are not a shift by any reading.
     *
     * An identical label on both sides means the measurement found movement the
     * description cannot distinguish. That is a real limit of a corpus this
     * size — roughly three hundred documents a window, ten to twenty
     * occurrences a term, where Hamilton's results are over billions of words —
     * and measured: raising the evidence bar to twenty-five occurrences leaves
     * one finding and forty leaves none. The corpus is the constraint, not the
     * threshold, so the honest narrowing is to drop what cannot be told apart
     * rather than to demand evidence that is not there.
     */
    const named = flagged
      .map((measurement) => ({
        measurement,
        sense: describeSenseShift(
          measurement.baselineNeighbours,
          measurement.currentNeighbours,
          namedTopics,
          measurement.term,
        ),
      }))
      .filter(
        ({ sense }) =>
          sense.before.label.toLowerCase() !== sense.after.label.toLowerCase(),
      );

    if (named.length === 0) {
      return {
        processed: 0,
        failed: 0,
        message:
          `${measurements.length} terms compared, ${flagged.length} beyond noise, ` +
          `none with distinguishable senses`,
      };
    }

    const shiftRows = named.map(({ measurement, sense }) => {

      return {
        term: measurement.term,
        /*
         * The stated sense, with the collocates that justify it appended.
         *
         * Keeping both in one field matters: the sentence is what a reader
         * acts on, and the word list immediately after it is how they check
         * whether the sentence is fair. Dropping the collocates would leave a
         * confident label with nothing visible behind it.
         */
        // A short label, then the collocates that justify it.
        //
        // The label leads because a table cell holding eight words is evidence
        // a reader has to interpret, not a finding they can read. The
        // collocates stay because a label with nothing visible behind it is the
        // opposite failure.
        original_context:
          `${sense.before.label} · ` + (measurement.baselineNeighbours.join(", ") || "—"),
        new_context:
          `${sense.after.label} · ` + (measurement.currentNeighbours.join(", ") || "—"),
        shift_score: Number(measurement.score.toFixed(4)),
        noise_floor: measurement.noiseFloor === null ? null : Number(measurement.noiseFloor.toFixed(4)),
        excess_score: measurement.excess === null ? null : Number(measurement.excess.toFixed(4)),
        detection_date: detectionDate,
        baseline_window_start: toDateString(baselineStart),
        baseline_window_end: toDateString(new Date(baselineEnd.getTime() - 86_400_000)),
        current_window_start: toDateString(currentStart),
        current_window_end: toDateString(new Date(currentEnd.getTime() - 86_400_000)),
        baseline_occurrences: measurement.baselineCount,
        current_occurrences: measurement.currentCount,
        model_id: model.model_id,
      };
    });

    // Clear this window's previous detections before writing the new ones.
    //
    // Upserting alone leaves behind every term the detector used to flag and no
    // longer does, so a model that gets better keeps its old mistakes on screen
    // for good. That is how `empty` and `stays` survived the change that stopped
    // them being candidates at all.
    //
    // Reviewed rows are kept: a researcher's judgement is not the model's to
    // discard, and a confirmed finding that the current model would miss is
    // itself worth seeing.
    const { error: clearError } = await context.db
      .from("semantic_shift_analysis")
      .delete()
      .eq("detection_date", detectionDate)
      .is("review_outcome", null);

    if (clearError) throw new Error(`could not clear stale drift rows: ${clearError.message}`);

    const { error: shiftError } = await context.db
      .from("semantic_shift_analysis")
      .upsert(shiftRows, { onConflict: "term,detection_date" });

    if (shiftError) throw new Error(`drift write failed: ${shiftError.message}`);

    await Promise.all([
      storeVectors(context, response.vectors.baseline, baselineStart, embeddingModel.model_name,
        flagged.map((f) => f.term)),
      storeVectors(context, response.vectors.current, currentStart, embeddingModel.model_name,
        flagged.map((f) => f.term)),
    ]);

    await recordLexiconEvolution(context, flagged, detectionDate);
    await raiseDriftAlerts(context, flagged);

    return {
      processed: flagged.length,
      failed: 0,
      message:
        `${measurements.length} terms compared (${driftRegister}) · ${flagged.length} beyond noise by ` +
        `≥${driftMinExcess} · top: ${flagged[0].term} (+${(flagged[0].excess ?? 0).toFixed(3)})`,
    };
  });
}

/**
 * Mirror drift findings into the grassroots lexicon's evolution history.
 *
 * Only terms already tracked as grassroots vocabulary get a row. A drifting
 * term that is not in the lexicon is still recorded in
 * `semantic_shift_analysis`; it just has no lexicon entry to attach a history
 * to, and inventing one would assert the term is grassroots vocabulary on no
 * evidence beyond its having moved.
 */
async function recordLexiconEvolution(
  context: PipelineContext,
  flagged: Array<{
    term: string;
    score: number;
    baselineNeighbours: string[];
    currentNeighbours: string[];
  }>,
  detectionDate: string,
): Promise<void> {
  const { data: lexiconRows, error } = await context.db
    .from("grassroot_lexicon_master")
    .select("lexicon_id, term")
    .in("term", flagged.map((f) => f.term));

  if (error) {
    context.log(`[drift] lexicon lookup failed: ${error.message}`);
    return;
  }
  if (!lexiconRows || lexiconRows.length === 0) return;

  const byTerm = new Map(lexiconRows.map((row) => [row.term, row.lexicon_id]));

  const evolutionRows = flagged
    .filter((f) => byTerm.has(f.term))
    .map((f) => ({
      lexicon_id: byTerm.get(f.term)!,
      previous_meaning: `Associated with: ${f.baselineNeighbours.join(", ") || "—"}`,
      current_meaning: `Associated with: ${f.currentNeighbours.join(", ") || "—"}`,
      semantic_shift_score: Number(f.score.toFixed(4)),
      detection_date: detectionDate,
      previous_collocates: f.baselineNeighbours,
      current_collocates: f.currentNeighbours,
    }));

  if (evolutionRows.length === 0) return;

  const { error: writeError } = await context.db
    .from("lexicon_evolution_history")
    .upsert(evolutionRows, { onConflict: "lexicon_id,detection_date" });

  if (writeError) context.log(`[drift] lexicon evolution write failed: ${writeError.message}`);
}

async function raiseDriftAlerts(
  context: PipelineContext,
  flagged: Array<{
    term: string;
    score: number;
    excess: number | null;
    noiseFloor: number | null;
    baselineCount: number;
    currentCount: number;
  }>,
): Promise<void> {
  // Only alert on well-evidenced, large shifts. The dashboard lists everything
  // beyond noise; an alert is a claim on someone's attention and needs a
  // higher bar than a table row.
  const alertable = flagged.filter(
    (f) => (f.excess ?? 0) >= 0.3 && f.baselineCount + f.currentCount >= 60,
  );

  if (alertable.length === 0) return;

  const { error } = await context.db.from("real_time_alert").insert(
    alertable.map((f) => ({
      trigger_type: "semantic_drift" as const,
      title: `"${f.term}" is being used differently`,
      description:
        `Its neighbourhood changed ${(f.excess ?? 0).toFixed(2)} more between windows than ` +
        `between two halves of the same window (noise floor ${(f.noiseFloor ?? 0).toFixed(2)}), ` +
        `from ${f.baselineCount} to ${f.currentCount} occurrences. ` +
        `Provisional until a researcher validates it.`,
      severity: (f.excess ?? 0) >= 0.45 ? ("high" as const) : ("medium" as const),
      subject_term: f.term,
      metric_value: f.excess,
    })),
  );

  if (error) context.log(`[drift] alert write failed: ${error.message}`);
}
