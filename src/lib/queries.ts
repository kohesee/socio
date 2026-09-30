/**
 * Read queries for the dashboard.
 *
 * All of these run through the user-scoped Supabase client, so RLS applies:
 * a request from a browser session sees exactly what that researcher is
 * permitted to see. None of them takes the service role client — that would
 * turn every page into a bypass of the policies in migration 13.
 *
 * Errors are logged and returned as empty rather than thrown. A panel that
 * cannot load should degrade to its empty state beside panels that loaded fine,
 * rather than taking down the whole page — the dashboard is six independent
 * readings of the corpus, not one atomic view.
 */

import { createClient } from "@/lib/supabase/server";
import type {
  AnalyticsPoint,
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
} from "@/lib/supabase/types";

function warn(what: string, message: string): void {
  console.warn(`[queries] ${what}: ${message}`);
}

export async function getDashboardKpi(): Promise<DashboardKpi | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("v_dashboard_kpi").select("*").maybeSingle();

  if (error) {
    warn("dashboard KPIs", error.message);
    return null;
  }
  return (data as DashboardKpi | null) ?? null;
}

/**
 * The specification's five Expected Outcome KPIs.
 *
 * Read from a view rather than assembled here, so the same definitions are
 * available to anyone connecting with psql and the figures on screen cannot
 * quietly diverge from the figures in the database.
 */
export async function getSpecKpi(): Promise<SpecKpi | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("v_spec_kpi").select("*").maybeSingle();

  if (error) {
    warn("specification KPIs", error.message);
    return null;
  }
  return (data as SpecKpi | null) ?? null;
}

export async function getTopicEvolution(limit = 400): Promise<TopicEvolutionRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("v_topic_evolution")
    .select("*")
    .order("time_period", { ascending: true })
    .limit(limit);

  if (error) {
    warn("topic evolution", error.message);
    return [];
  }
  return (data ?? []) as TopicEvolutionRow[];
}

export async function getSemanticDrift(limit = 50): Promise<SemanticDriftRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("v_semantic_drift")
    .select("*")
    .order("detection_date", { ascending: false })
    .order("excess_score", { ascending: false, nullsFirst: false })
    .order("shift_score", { ascending: false })
    .limit(limit);

  if (error) {
    warn("semantic drift", error.message);
    return [];
  }
  return (data ?? []) as SemanticDriftRow[];
}

export async function getLiveStream(limit = 40): Promise<LiveStreamRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("v_live_stream").select("*").limit(limit);

  if (error) {
    warn("live stream", error.message);
    return [];
  }
  return (data ?? []) as LiveStreamRow[];
}

export async function getKnowledgeGraph(limit = 300): Promise<KnowledgeGraphEdgeRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("v_knowledge_graph_edges")
    .select("*")
    // Strongest evidence first, so truncation drops the weakest edges.
    .order("evidence_count", { ascending: false })
    .limit(limit);

  if (error) {
    warn("knowledge graph", error.message);
    return [];
  }
  return (data ?? []) as KnowledgeGraphEdgeRow[];
}

/**
 * Per-term divergence between registers over a window.
 *
 * Defaults to the trailing 30 days. The window is a parameter rather than a
 * constant because the answer genuinely depends on it — a gap measured over a
 * week and one measured over a quarter are different claims.
 */
export async function getNarrativeGap(
  options: { days?: number; minOccurrences?: number; limit?: number } = {},
): Promise<NarrativeGapRow[]> {
  const { days = 30, minOccurrences = 3, limit = 120 } = options;
  const supabase = await createClient();

  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);

  const { data, error } = await supabase.rpc("narrative_gap_terms", {
    p_window_start: start.toISOString().slice(0, 10),
    p_window_end: end.toISOString().slice(0, 10),
    p_min_occurrences: minOccurrences,
    p_limit: limit,
  });

  if (error) {
    warn("narrative gap", error.message);
    return [];
  }
  return (data ?? []) as NarrativeGapRow[];
}

export async function getAnalyticsSeries(
  metricNames: string[],
  days = 30,
): Promise<Map<string, AnalyticsPoint[]>> {
  const supabase = await createClient();

  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

  const { data, error } = await supabase
    .from("digital_ethnography_analytics")
    .select("*")
    .in("metric_name", metricNames)
    .is("dimension", null)
    .gte("analysis_date", since)
    .order("analysis_date", { ascending: true });

  if (error) {
    warn("analytics series", error.message);
    return new Map();
  }

  const grouped = new Map<string, AnalyticsPoint[]>();
  for (const row of (data ?? []) as AnalyticsPoint[]) {
    const bucket = grouped.get(row.metric_name);
    if (bucket) bucket.push(row);
    else grouped.set(row.metric_name, [row]);
  }
  return grouped;
}

export async function getAlerts(limit = 25, onlyOpen = false): Promise<RealTimeAlert[]> {
  const supabase = await createClient();

  let query = supabase
    .from("real_time_alert")
    .select("*")
    .order("generated_date", { ascending: false })
    .limit(limit);

  if (onlyOpen) query = query.is("acknowledged_at", null);

  const { data, error } = await query;

  if (error) {
    warn("alerts", error.message);
    return [];
  }
  return (data ?? []) as RealTimeAlert[];
}

export async function getLexicon(limit = 60): Promise<GrassrootLexicon[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("grassroot_lexicon_master")
    .select("*")
    .order("popularity_score", { ascending: false })
    .limit(limit);

  if (error) {
    warn("lexicon", error.message);
    return [];
  }
  return (data ?? []) as GrassrootLexicon[];
}

/** Terms observed crossing from public discourse into official language. */
export async function getAdoptedTerms(limit = 25): Promise<GrassrootLexicon[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("grassroot_lexicon_master")
    .select("*")
    .not("adopted_by_state_on", "is", null)
    .order("adopted_by_state_on", { ascending: false })
    .limit(limit);

  if (error) {
    warn("adopted terms", error.message);
    return [];
  }
  return (data ?? []) as GrassrootLexicon[];
}

export async function getHypotheses(): Promise<
  Array<ResearchHypothesis & { latest_run: { correlation: number; p_value: number | null; sample_size: number; effective_n: number | null; corrected_p_value: number | null; verdict: string | null; verdict_kind: "unsupported" | "weak" | "worth-a-look" | "insufficient" | null; ran_at: string } | null }>
> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("research_hypothesis")
    .select(
      "*, hypothesis_run(correlation, p_value, sample_size, effective_n, corrected_p_value, verdict, verdict_kind, ran_at)",
    )
    .order("created_at", { ascending: true });

  if (error) {
    warn("hypotheses", error.message);
    return [];
  }

  return ((data ?? []) as Array<ResearchHypothesis & { hypothesis_run: Array<{ correlation: number; p_value: number | null; sample_size: number; effective_n: number | null; corrected_p_value: number | null; verdict: string | null; verdict_kind: "unsupported" | "weak" | "worth-a-look" | "insufficient" | null; ran_at: string }> }>)
    .map((row) => {
      const runs = [...(row.hypothesis_run ?? [])].sort((a, b) => b.ran_at.localeCompare(a.ran_at));
      return { ...row, latest_run: runs[0] ?? null };
    });
}

export async function searchCorpus(query: string, limit = 50): Promise<CorpusSearchRow[]> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("search_corpus", {
    p_query: trimmed,
    p_limit: limit,
  });

  if (error) {
    warn("corpus search", error.message);
    return [];
  }
  return (data ?? []) as CorpusSearchRow[];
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
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("data_source_master")
    .select("*, source_configuration(api_type, last_collected_at), digital_content_master(count)")
    .order("source_name", { ascending: true });

  if (error) {
    warn("sources", error.message);
    return [];
  }

  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
    const configuration = (row.source_configuration as Array<{ api_type: string; last_collected_at: string | null }> | null)?.[0];
    const counts = row.digital_content_master as Array<{ count: number }> | null;

    return {
      source_id: row.source_id as string,
      source_name: row.source_name as string,
      source_type: row.source_type as string,
      status: row.status as string,
      reliability_score: row.reliability_score as number,
      region: (row.region as string | null) ?? null,
      document_count: counts?.[0]?.count ?? 0,
      last_collected_at: configuration?.last_collected_at ?? null,
      api_type: configuration?.api_type ?? null,
    };
  });
}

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
    stateTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
    grassrootsTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
    contrast: {
      kind: "process-vs-experience" | "formal-vs-personal" | "similar" | "insufficient";
      summary: string;
      sharedTerms: number;
      totalTerms: number;
      stateDocuments: number;
      grassrootsDocuments: number;
    } | null;
  }>
> {
  const supabase = await createClient();

  // Latest window only; older ones are history and would duplicate every row.
  const { data: latest } = await supabase
    .from("topic_register_vocabulary")
    .select("window_start")
    .order("window_start", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!latest?.window_start) return [];

  const [vocabularyResult, contrastResult] = await Promise.all([
    supabase
      .from("topic_register_vocabulary")
      .select("topic_id, register, term, distinctiveness, occurrences, topic_master(topic_name)")
      .eq("window_start", latest.window_start)
      .order("rank", { ascending: true }),
    supabase
      .from("topic_register_contrast")
      .select("*")
      .eq("window_start", latest.window_start),
  ]);

  if (vocabularyResult.error) {
    warn("register comparison", vocabularyResult.error.message);
    return [];
  }
  if (contrastResult.error) {
    // The vocabulary is still worth showing without the sentence, so this
    // degrades rather than failing the panel.
    warn("register contrast", contrastResult.error.message);
  }

  const contrastByTopic = new Map(
    ((contrastResult.data ?? []) as Array<Record<string, unknown>>).map((row) => [
      row.topic_id as string,
      {
        kind: row.contrast_kind as "process-vs-experience" | "formal-vs-personal" | "similar" | "insufficient",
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
    {
      topicId: string;
      topicName: string;
      stateTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
      grassrootsTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
    }
  >();

  for (const row of (vocabularyResult.data ?? []) as unknown as Array<{
    topic_id: string;
    register: "state" | "grassroots";
    term: string;
    distinctiveness: number;
    occurrences: number;
    topic_master: { topic_name: string } | Array<{ topic_name: string }> | null;
  }>) {
    const master = Array.isArray(row.topic_master) ? row.topic_master[0] : row.topic_master;

    const entry =
      byTopic.get(row.topic_id) ??
      {
        topicId: row.topic_id,
        topicName: master?.topic_name ?? "(unnamed subject)",
        stateTerms: [],
        grassrootsTerms: [],
      };

    const target = row.register === "state" ? entry.stateTerms : entry.grassrootsTerms;
    target.push({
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
    // one a researcher should look at, and burying it under alphabetical or
    // insertion order wastes the finding.
    .sort((a, b) => {
      const aRatio = a.contrast && a.contrast.totalTerms > 0
        ? a.contrast.sharedTerms / a.contrast.totalTerms
        : 1;
      const bRatio = b.contrast && b.contrast.totalTerms > 0
        ? b.contrast.sharedTerms / b.contrast.totalTerms
        : 1;
      return aRatio - bRatio;
    })
    .slice(0, limit);
}
