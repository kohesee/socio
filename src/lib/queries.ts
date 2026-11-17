/**
 * Read queries for the dashboard.
 *
 * All of these run as the signed-in researcher (`researcherDb()`), so RLS
 * applies: a request from a browser session sees exactly what that researcher
 * is permitted to see. None of them uses the owner connection — that would
 * turn every page into a bypass of the policies in the RLS migration.
 *
 * Errors are logged and returned as empty rather than thrown. A panel that
 * cannot load should degrade to its empty state beside panels that loaded fine,
 * rather than taking down the whole page — the dashboard is six independent
 * readings of the corpus, not one atomic view.
 */

import { researcherDb } from "@/lib/auth";
import type {
  AnalyticsPoint,
  ConvergenceStudyRun,
  ConvergenceStudyWord,
  CorpusSearchRow,
  DashboardKpi,
  GrassrootLexicon,
  KnowledgeGraphEdgeRow,
  LiveStreamRow,
  NarrativeGapRow,
  RealTimeAlert,
  ResearchHypothesis,
  SemanticDriftRow,
  TopicEvolutionRow,
  SpecKpi,
} from "@/lib/db/types";

async function read<T>(what: string, sql: string, params: unknown[] = []): Promise<T[]> {
  try {
    const database = await researcherDb();
    if (!database) return [];
    return await database.query<T>(sql, params);
  } catch (error) {
    console.warn(`[queries] ${what}: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

export async function getDashboardKpi(): Promise<DashboardKpi | null> {
  return (await read<DashboardKpi>("dashboard KPIs", "select * from v_dashboard_kpi"))[0] ?? null;
}

/**
 * The specification's five Expected Outcome KPIs.
 *
 * Read from a view rather than assembled here, so the same definitions are
 * available to anyone connecting with psql and the figures on screen cannot
 * quietly diverge from the figures in the database.
 */
export async function getSpecKpi(): Promise<SpecKpi | null> {
  return (await read<SpecKpi>("specification KPIs", "select * from v_spec_kpi"))[0] ?? null;
}

export async function getTopicEvolution(limit = 400): Promise<TopicEvolutionRow[]> {
  return read("topic evolution", "select * from v_topic_evolution order by time_period limit $1", [limit]);
}

export async function getSemanticDrift(limit = 50): Promise<SemanticDriftRow[]> {
  return read(
    "semantic drift",
    `select * from v_semantic_drift
     order by detection_date desc, excess_score desc nulls last, shift_score desc
     limit $1`,
    [limit],
  );
}

export async function getLiveStream(limit = 40): Promise<LiveStreamRow[]> {
  return read("live stream", "select * from v_live_stream limit $1", [limit]);
}

export async function getKnowledgeGraph(limit = 300): Promise<KnowledgeGraphEdgeRow[]> {
  // Strongest evidence first, so truncation drops the weakest edges.
  return read(
    "knowledge graph",
    "select * from v_knowledge_graph_edges order by evidence_count desc limit $1",
    [limit],
  );
}

/**
 * Per-term divergence between registers over a window.
 *
 * Defaults to the 30 days up to the latest analysed document — today, while
 * collection is live; the snapshot's last day when replaying one, where "the
 * last 30 days before today" would be empty. The window is a parameter rather
 * than a constant because the answer genuinely depends on it — a gap measured
 * over a week and one measured over a quarter are different claims.
 */
export async function getNarrativeGap(
  options: { days?: number; minOccurrences?: number; limit?: number } = {},
): Promise<NarrativeGapRow[]> {
  const { days = 30, minOccurrences = 3, limit = 120 } = options;

  return read(
    "narrative gap",
    `with anchor as (
       select least(current_date, coalesce(max(publish_date)::date, current_date)) as day
       from digital_content_master where processed_at is not null
     )
     select g.* from anchor, narrative_gap_terms(anchor.day - $1::int, anchor.day, $2, $3) g`,
    [days, minOccurrences, limit],
  );
}

export async function getAnalyticsSeries(
  metricNames: string[],
  days = 30,
): Promise<Map<string, AnalyticsPoint[]>> {
  // The last `days` before the latest analysis, not before today, for the
  // same reason as getNarrativeGap.
  const rows = await read<AnalyticsPoint>(
    "analytics series",
    `select * from digital_ethnography_analytics
     where metric_name = any($1::text[]) and dimension is null
       and analysis_date >= (
         select least(current_date, coalesce(max(analysis_date), current_date)) - $2::int
         from digital_ethnography_analytics where metric_name = any($1::text[]))
     order by analysis_date`,
    [metricNames, days],
  );

  const grouped = new Map<string, AnalyticsPoint[]>();
  for (const row of rows) {
    const bucket = grouped.get(row.metric_name);
    if (bucket) bucket.push(row);
    else grouped.set(row.metric_name, [row]);
  }
  return grouped;
}

export async function getAlerts(limit = 25, onlyOpen = false): Promise<RealTimeAlert[]> {
  return read(
    "alerts",
    `select * from real_time_alert
     where ($2::boolean is false or acknowledged_at is null)
     order by generated_date desc
     limit $1`,
    [limit, onlyOpen],
  );
}

export async function getLexicon(limit = 60): Promise<GrassrootLexicon[]> {
  return read("lexicon", "select * from grassroot_lexicon_master order by popularity_score desc limit $1", [limit]);
}

/** Terms observed crossing from public discourse into official language. */
export async function getAdoptedTerms(limit = 25): Promise<GrassrootLexicon[]> {
  return read(
    "adopted terms",
    `select * from grassroot_lexicon_master
     where adopted_by_state_on is not null
     order by adopted_by_state_on desc
     limit $1`,
    [limit],
  );
}

type HypothesisRun = {
  correlation: number;
  p_value: number | null;
  sample_size: number;
  effective_n: number | null;
  corrected_p_value: number | null;
  verdict: string | null;
  verdict_kind: "unsupported" | "weak" | "worth-a-look" | "insufficient" | null;
  ran_at: string;
};

export async function getHypotheses(): Promise<Array<ResearchHypothesis & { latest_run: HypothesisRun | null }>> {
  return read(
    "hypotheses",
    `select h.*,
            (select to_jsonb(r) - 'hypothesis_id' - 'run_id'
             from hypothesis_run r
             where r.hypothesis_id = h.hypothesis_id
             order by r.ran_at desc
             limit 1) as latest_run
     from research_hypothesis h
     order by h.created_at`,
  );
}

export async function searchCorpus(query: string, limit = 50): Promise<CorpusSearchRow[]> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];
  return read("corpus search", "select * from search_corpus($1, $2)", [trimmed, limit]);
}

/** Sources with their configuration and most recent collection outcome. */
export async function getSources(): Promise<
  Array<{
    source_id: string;
    source_name: string;
    source_type: string;
    status: string;
    reliability_score: number;
    region: string | null;
    document_count: number;
    last_collected_at: string | null;
    api_type: string | null;
  }>
> {
  return read(
    "sources",
    `select s.source_id, s.source_name, s.source_type, s.status, s.reliability_score, s.region,
            (select count(*) from digital_content_master d where d.source_id = s.source_id) as document_count,
            c.last_collected_at, c.api_type
     from data_source_master s
     left join source_configuration c on c.source_id = s.source_id
     order by s.source_name`,
  );
}

type RegisterTerm = { term: string; distinctiveness: number; occurrences: number };
type Contrast = {
  kind: "process-vs-experience" | "formal-vs-personal" | "similar" | "insufficient";
  summary: string;
  sharedTerms: number;
  totalTerms: number;
  stateDocuments: number;
  grassrootsDocuments: number;
};

/**
 * Per-subject register comparison for the most recent alignment window.
 *
 * Returns the stated finding alongside the vocabulary that justifies it, and
 * orders by how little the two registers share — so the subject most worth a
 * researcher's attention is first rather than whichever the database returned
 * first.
 *
 * Topics with terms on only one side are dropped: a one-sided row has nothing
 * to compare and would imply the other register said nothing at all.
 */
export async function getRegisterComparison(limit = 12): Promise<
  Array<{
    topicId: string;
    topicName: string;
    stateTerms: RegisterTerm[];
    grassrootsTerms: RegisterTerm[];
    contrast: Contrast | null;
  }>
> {
  // Latest window only; older ones are history and would duplicate every row.
  const vocabulary = await read<{
    topic_id: string;
    topic_name: string | null;
    register: "state" | "grassroots";
    term: string;
    distinctiveness: number;
    occurrences: number;
  }>(
    "register comparison",
    `select v.topic_id, t.topic_name, v.register, v.term, v.distinctiveness, v.occurrences
     from topic_register_vocabulary v
     left join topic_master t on t.topic_id = v.topic_id
     where v.window_start = (select max(window_start) from topic_register_vocabulary)
     order by v.rank`,
  );
  if (vocabulary.length === 0) return [];

  // The vocabulary is still worth showing without the sentence, so a failure
  // here degrades the panel rather than failing it.
  const contrasts = await read<Record<string, unknown>>(
    "register contrast",
    `select * from topic_register_contrast
     where window_start = (select max(window_start) from topic_register_vocabulary)`,
  );

  const contrastByTopic = new Map<string, Contrast>(
    contrasts.map((row) => [
      row.topic_id as string,
      {
        kind: row.contrast_kind as Contrast["kind"],
        summary: row.summary as string,
        sharedTerms: row.shared_terms as number,
        totalTerms: row.total_terms as number,
        stateDocuments: row.state_documents as number,
        grassrootsDocuments: row.grassroots_documents as number,
      },
    ]),
  );

  const byTopic = new Map<
    string,
    { topicId: string; topicName: string; stateTerms: RegisterTerm[]; grassrootsTerms: RegisterTerm[] }
  >();

  for (const row of vocabulary) {
    const entry =
      byTopic.get(row.topic_id) ??
      { topicId: row.topic_id, topicName: row.topic_name ?? "(unnamed subject)", stateTerms: [], grassrootsTerms: [] };

    (row.register === "state" ? entry.stateTerms : entry.grassrootsTerms).push({
      term: row.term,
      distinctiveness: row.distinctiveness,
      occurrences: row.occurrences,
    });
    byTopic.set(row.topic_id, entry);
  }

  return [...byTopic.values()]
    .filter((t) => t.stateTerms.length > 0 && t.grassrootsTerms.length > 0)
    .map((t) => ({ ...t, contrast: contrastByTopic.get(t.topicId) ?? null }))
    // Widest gap first: the subject where the two registers share least is the
    // one a researcher should look at.
    .sort((a, b) => {
      const ratio = (c: Contrast | null) => (c && c.totalTerms > 0 ? c.sharedTerms / c.totalTerms : 1);
      return ratio(a.contrast) - ratio(b.contrast);
    })
    .slice(0, limit);
}

/**
 * The most recent research-study run and its words (see docs/RESEARCH.md).
 *
 * Published by `npm run study`; null until a run has been published.
 */
export async function getConvergenceStudy(): Promise<{
  run: ConvergenceStudyRun;
  words: ConvergenceStudyWord[];
} | null> {
  const run = (
    await read<ConvergenceStudyRun>(
      "research study run",
      `select run_id, created_at, label, corpus, method, direction_test, takeups, ablation,
              word_count, significant_count
       from convergence_study_run order by created_at desc limit 1`,
    )
  )[0];
  if (!run) return null;
  const words = await read<ConvergenceStudyWord>(
    "research study words",
    `select term, usage_type_count, gap_excess, q_gap, weeks, weeks_significant,
            state_occurrences, public_occurrences, appropriation, usage_types
     from convergence_study_word where run_id = $1 order by gap_excess desc nulls last`,
    [run.run_id],
  );
  return { run, words };
}
