/**
 * Stage 6 · Platform analytics.
 *
 * Computes the daily metric series the dashboard and the hypothesis engine read:
 * narrative gap, lexical diversity per register, sentiment per register, topic
 * emergence rate. Also recomputes knowledge-graph centrality, which needs the
 * whole graph and so cannot be done incrementally in the NLP stage.
 *
 * Every metric is written with its `sample_size`. A narrative-gap score over
 * twelve documents and one over twelve thousand are not the same claim, and the
 * dashboard says which is which rather than plotting them identically.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import { jensenShannonDivergence } from "@/lib/nlp/metrics";
import { lexicalDiversity, tokenStrings } from "@/lib/nlp/tokenize";
import { aggregateSentiment } from "@/lib/nlp/sentiment";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import type { AuthorType } from "@/lib/supabase/types";
import { type PipelineContext, type StageResult, runStage, toDateString } from "../context";

/** Metric names, referenced by the hypothesis engine and the charts. */
export const METRICS = {
  NARRATIVE_GAP: "narrative_gap_score",
  LEXICAL_DIVERSITY_STATE: "lexical_diversity_state",
  LEXICAL_DIVERSITY_GRASSROOTS: "lexical_diversity_grassroots",
  SENTIMENT_STATE: "sentiment_state",
  SENTIMENT_GRASSROOTS: "sentiment_grassroots",
  TOPIC_EMERGENCE_RATE: "topic_emergence_rate",
  LEXICON_GROWTH: "lexicon_growth",
  CORPUS_VOLUME: "corpus_volume",
} as const;

interface DayCorpus {
  stateTerms: Map<string, number>;
  grassrootsTerms: Map<string, number>;
  stateTokens: string[];
  grassrootsTokens: string[];
  stateSentiments: number[];
  grassrootsSentiments: number[];
  documentCount: number;
}

async function loadDay(context: PipelineContext, day: Date): Promise<DayCorpus> {
  const start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
  const end = new Date(start.getTime() + 86_400_000);

  const stopwords = stopwordsFor("register-comparison");
  const pageSize = 1000;

  const corpus: DayCorpus = {
    stateTerms: new Map(),
    grassrootsTerms: new Map(),
    stateTokens: [],
    grassrootsTokens: [],
    stateSentiments: [],
    grassrootsSentiments: [],
    documentCount: 0,
  };

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await context.db
      .from("digital_content_master")
      .select("content_text, author_type, nlp_processing_result(sentiment_score)")
      .gte("publish_date", start.toISOString())
      .lt("publish_date", end.toISOString())
      // English only: see ANALYSIS_LANGUAGE.
      .eq("language", ANALYSIS_LANGUAGE)
      .not("processed_at", "is", null)
      // A total order, or OFFSET paging can skip and repeat rows.
      .order("content_id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(`could not load day ${toDateString(day)}: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data) {
      corpus.documentCount++;

      const register = row.author_type as AuthorType;
      if (register !== "state" && register !== "grassroots") continue;

      const unigrams = tokenStrings(row.content_text, { extraStopwords: stopwords });

      /*
       * Unigrams only for the divergence measure.
       *
       * The lexicon stage indexes bigrams as well, and should — a great many
       * grassroots coinages are two words. But bigrams are catastrophic for a
       * distributional divergence: the bigram vocabulary is enormous, almost
       * every bigram occurs once, and essentially none is shared between two
       * registers that phrase things differently. Including them pins
       * Jensen-Shannon divergence near its ceiling regardless of how much
       * vocabulary the registers genuinely share, which makes the headline
       * metric constant and therefore useless.
       *
       * Measuring over unigrams asks the question the metric is meant to ask:
       * do these two registers reach for the same *words*.
       */
      const terms = register === "state" ? corpus.stateTerms : corpus.grassrootsTerms;
      for (const term of unigrams) terms.set(term, (terms.get(term) ?? 0) + 1);

      if (register === "state") corpus.stateTokens.push(...unigrams);
      else corpus.grassrootsTokens.push(...unigrams);

      const sentiment = (row as unknown as {
        nlp_processing_result: Array<{ sentiment_score: number | null }>;
      }).nlp_processing_result?.[0]?.sentiment_score;

      if (typeof sentiment === "number") {
        if (register === "state") corpus.stateSentiments.push(sentiment);
        else corpus.grassrootsSentiments.push(sentiment);
      }
    }

    if (data.length < pageSize) break;
  }

  return corpus;
}

/**
 * How many days one run will compute, at most.
 *
 * Bounds the first run on a large corpus. Anything beyond this is picked up by
 * the next tick, because days already holding metrics are skipped.
 */
const MAX_DAYS_PER_RUN = 400;

/** Days to recompute regardless, to absorb late-arriving documents. */
const TRAILING_RECOMPUTE = 7;

/**
 * Choose which days to compute metrics for.
 *
 * This used to be `the last seven days, counted back from now`. In steady
 * state that is right — late-arriving documents are normal and a day written
 * once would permanently reflect a partial count. On a corpus with history it
 * was quietly disastrous: a bootstrap ingesting ten weeks of documents produced
 * seven metric points, all of them in the last week, and every earlier day was
 * left empty forever because nothing ever looked at it again.
 *
 * The hypothesis engine correlates these series, so the consequence was not a
 * gap in a chart. A hypothesis stated at a seven-day lag needs day d against
 * day d+7, and with only seven consecutive days on record it had *zero* paired
 * observations — not a weak result, no result, permanently, no matter how long
 * the pipeline ran. The engine could not have worked.
 *
 * Both requirements are met by asking the data instead of the clock: every day
 * the corpus actually covers that has no metrics yet, plus the trailing few
 * relative to the corpus's own latest day.
 */
async function selectDays(context: PipelineContext): Promise<Date[]> {
  const [{ data: earliest }, { data: latest }] = await Promise.all([
    context.db
      .from("digital_content_master")
      .select("publish_date")
      .not("processed_at", "is", null)
      .order("publish_date", { ascending: true })
      .limit(1)
      .maybeSingle(),
    context.db
      .from("digital_content_master")
      .select("publish_date")
      .not("processed_at", "is", null)
      .order("publish_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (!earliest?.publish_date || !latest?.publish_date) return [];

  const first = new Date(`${String(earliest.publish_date).slice(0, 10)}T00:00:00Z`);
  const last = new Date(`${String(latest.publish_date).slice(0, 10)}T00:00:00Z`);

  // Days already carrying metrics. CORPUS_VOLUME is the probe because it is
  // written for every day that had any documents at all, so its presence means
  // the day was processed rather than merely empty.
  const { data: existing } = await context.db
    .from("digital_ethnography_analytics")
    .select("analysis_date")
    .eq("metric_name", METRICS.CORPUS_VOLUME)
    .is("dimension", null);

  const done = new Set((existing ?? []).map((r) => String(r.analysis_date).slice(0, 10)));

  // The trailing days are recomputed even when already present.
  const forced = new Set<string>();
  for (let back = 0; back < TRAILING_RECOMPUTE; back++) {
    forced.add(toDateString(new Date(last.getTime() - back * 86_400_000)));
  }

  const days: Date[] = [];
  for (
    let cursor = new Date(last.getTime());
    cursor.getTime() >= first.getTime() && days.length < MAX_DAYS_PER_RUN;
    cursor = new Date(cursor.getTime() - 86_400_000)
  ) {
    const key = toDateString(cursor);
    if (done.has(key) && !forced.has(key)) continue;
    days.push(new Date(cursor.getTime()));
  }

  return days;
}

export async function metricsStage(context: PipelineContext): Promise<StageResult> {
  return runStage(context, "metrics", async () => {
    const days = await selectDays(context);

    const rows: Array<Record<string, unknown>> = [];
    let daysWithData = 0;

    for (const day of days) {
      const corpus = await loadDay(context, day);
      if (corpus.documentCount === 0) continue;
      daysWithData++;

      const analysisDate = toDateString(day);
      const stateDocs = corpus.stateSentiments.length;
      const grassrootsDocs = corpus.grassrootsSentiments.length;

      // Narrative gap needs both registers present to mean anything.
      if (corpus.stateTerms.size > 0 && corpus.grassrootsTerms.size > 0) {
        rows.push({
          metric_name: METRICS.NARRATIVE_GAP,
          metric_value: Number(
            jensenShannonDivergence(corpus.stateTerms, corpus.grassrootsTerms).toFixed(6),
          ),
          analysis_date: analysisDate,
          dimension: null,
          dimension_value: null,
          sample_size: corpus.documentCount,
        });
      }

      if (corpus.stateTokens.length > 0) {
        rows.push({
          metric_name: METRICS.LEXICAL_DIVERSITY_STATE,
          metric_value: Number(lexicalDiversity(corpus.stateTokens).toFixed(6)),
          analysis_date: analysisDate,
          dimension: null,
          dimension_value: null,
          sample_size: corpus.stateTokens.length,
        });
      }

      if (corpus.grassrootsTokens.length > 0) {
        rows.push({
          metric_name: METRICS.LEXICAL_DIVERSITY_GRASSROOTS,
          metric_value: Number(lexicalDiversity(corpus.grassrootsTokens).toFixed(6)),
          analysis_date: analysisDate,
          dimension: null,
          dimension_value: null,
          sample_size: corpus.grassrootsTokens.length,
        });
      }

      // Sentiment is reported per register and never differenced. Official
      // communication is written to sound positive, so the gap between the two
      // series is dominated by register convention rather than by feeling —
      // see the note at the top of nlp/sentiment.ts.
      if (stateDocs > 0) {
        rows.push({
          metric_name: METRICS.SENTIMENT_STATE,
          metric_value: Number(aggregateSentiment(corpus.stateSentiments).mean.toFixed(6)),
          analysis_date: analysisDate,
          dimension: null,
          dimension_value: null,
          sample_size: stateDocs,
        });
      }

      if (grassrootsDocs > 0) {
        rows.push({
          metric_name: METRICS.SENTIMENT_GRASSROOTS,
          metric_value: Number(aggregateSentiment(corpus.grassrootsSentiments).mean.toFixed(6)),
          analysis_date: analysisDate,
          dimension: null,
          dimension_value: null,
          sample_size: grassrootsDocs,
        });
      }

      rows.push({
        metric_name: METRICS.CORPUS_VOLUME,
        metric_value: corpus.documentCount,
        analysis_date: analysisDate,
        dimension: null,
        dimension_value: null,
        sample_size: corpus.documentCount,
      });
    }

    // Topic and lexicon counts come straight from their tables.
    await appendCountMetrics(context, rows);

    if (rows.length > 0) {
      const { error } = await context.db
        .from("digital_ethnography_analytics")
        .upsert(rows, { onConflict: "metric_name,analysis_date,dimension,dimension_value" });
      if (error) throw new Error(`analytics write failed: ${error.message}`);
    }

    const centralityUpdates = await recomputeCentrality(context);

    return {
      processed: rows.length,
      failed: 0,
      message: `${daysWithData} days · ${rows.length} metric points · ${centralityUpdates} graph nodes rescored`,
    };
  });
}

async function appendCountMetrics(
  context: PipelineContext,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  /*
   * One point per analysed window, not one point in total.
   *
   * Three wrong versions preceded this one. The first two produced a permanent
   * zero:
   *
   *   `= current_date` — topics carry the start date of the window that
   *   discovered them and lexicon terms the window that first saw them. A
   *   window is only analysed once complete, so neither date is ever today.
   *
   *   the latest window the *clock* says should be complete — also wrong
   *   whenever collection lags or the corpus simply ends earlier than now,
   *   because that window was never analysed and holds nothing.
   *
   * Reading max(time_period) fixed the zero, and left a subtler fault: it wrote
   * a single row, for one date, every run. A single point is not a series, so
   * any hypothesis referring to these metrics had at most one observation to
   * correlate and therefore none after pairing. "Periods of higher corpus
   * volume produce more new topics" was untestable by construction.
   *
   * Counting per window fixes that. The counts are grouped in one pass rather
   * than queried per window, because the number of windows grows without bound
   * and a query each would not.
   */
  const [{ data: topics }, { data: terms }, { data: windows }] = await Promise.all([
    context.db.from("topic_master").select("created_date"),
    context.db.from("grassroot_lexicon_master").select("first_detected_date"),
    context.db.from("topic_evolution_timeline").select("time_period"),
  ]);

  // Only windows the topic stage actually analysed get a row. A window with no
  // timeline entry was never processed, and writing a zero for it would assert
  // that nothing emerged when the truth is that nobody looked.
  const analysed = new Set(
    (windows ?? []).map((w) => String(w.time_period).slice(0, 10)),
  );
  if (analysed.size === 0) return;

  const countByDate = (
    source: Array<Record<string, unknown>> | null,
    field: string,
  ): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const row of source ?? []) {
      const value = row[field];
      if (!value) continue;
      const date = String(value).slice(0, 10);
      if (!analysed.has(date)) continue;
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
    return counts;
  };

  const newTopics = countByDate(topics as Array<Record<string, unknown>> | null, "created_date");
  const newTerms = countByDate(terms as Array<Record<string, unknown>> | null, "first_detected_date");

  for (const windowDate of analysed) {
    const topicCount = newTopics.get(windowDate) ?? 0;
    const termCount = newTerms.get(windowDate) ?? 0;

    rows.push({
      metric_name: METRICS.TOPIC_EMERGENCE_RATE,
      metric_value: topicCount,
      analysis_date: windowDate,
      dimension: null,
      dimension_value: null,
      sample_size: topicCount,
    });

    rows.push({
      metric_name: METRICS.LEXICON_GROWTH,
      metric_value: termCount,
      analysis_date: windowDate,
      dimension: null,
      dimension_value: null,
      sample_size: termCount,
    });
  }
}

/**
 * Rescore knowledge-graph importance.
 *
 * Delegated to `recompute_node_centrality()` — see that function's comment for
 * why degree centrality is the right measure here and why it runs in SQL.
 */
async function recomputeCentrality(context: PipelineContext): Promise<number> {
  const { data, error } = await context.db.rpc("recompute_node_centrality");

  if (error) {
    context.log(`[metrics] centrality recomputation failed: ${error.message}`);
    return 0;
  }

  return typeof data === "number" ? data : 0;
}
