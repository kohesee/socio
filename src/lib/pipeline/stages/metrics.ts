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
      .not("processed_at", "is", null)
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

export async function metricsStage(context: PipelineContext): Promise<StageResult> {
  return runStage(context, "metrics", async () => {
    // Recompute the trailing week. Late-arriving documents are normal — a
    // scraper catching up, a source added mid-week — and a metric written once
    // and never revisited would permanently reflect a partial day.
    const days: Date[] = [];
    for (let back = 1; back <= 7; back++) {
      days.push(new Date(Date.now() - back * 86_400_000));
    }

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
   * Count against the most recently *analysed* window, taken from the data.
   *
   * Two wrong versions preceded this one, and both produced a permanent zero:
   *
   *   `= current_date` — topics carry the start date of the window that
   *   discovered them and lexicon terms the window that first saw them. A
   *   window is only analysed once complete, so neither date is ever today.
   *
   *   the latest window the *clock* says should be complete — which is also
   *   wrong whenever collection lags or the corpus simply ends earlier than
   *   now, because that window was never analysed and holds nothing.
   *
   * The only reliable source is what the topic stage actually wrote. Reading
   * max(time_period) asks the data which window was last analysed instead of
   * inferring it, and is correct whether the pipeline is caught up or days
   * behind.
   */
  const { data: latestWindow } = await context.db
    .from("topic_evolution_timeline")
    .select("time_period")
    .order("time_period", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!latestWindow?.time_period) return; // nothing analysed yet
  const windowDate = latestWindow.time_period as string;

  const [{ count: newTopics }, { count: newTerms }] = await Promise.all([
    context.db
      .from("topic_master")
      .select("topic_id", { count: "exact", head: true })
      .eq("created_date", windowDate),
    context.db
      .from("grassroot_lexicon_master")
      .select("lexicon_id", { count: "exact", head: true })
      .eq("first_detected_date", windowDate),
  ]);

  rows.push({
    metric_name: METRICS.TOPIC_EMERGENCE_RATE,
    metric_value: newTopics ?? 0,
    analysis_date: windowDate,
    dimension: null,
    dimension_value: null,
    sample_size: newTopics ?? 0,
  });

  rows.push({
    metric_name: METRICS.LEXICON_GROWTH,
    metric_value: newTerms ?? 0,
    analysis_date: windowDate,
    dimension: null,
    dimension_value: null,
    sample_size: newTerms ?? 0,
  });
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
