/**
 * Domain types mirroring the database schema.
 *
 * Hand-written rather than generated, so the project type-checks before anyone
 * has a database running. Once `npm run db:types` has been run against a live
 * instance, `database.types.ts` holds the generated source of truth and this
 * file remains the place for the derived, UI-facing shapes.
 */

// ── Enums, matching the Postgres types one-for-one ──────────────────────────

export type SourceType = "government" | "news_media" | "social_media" | "community_forum";
export type SourceStatus = "active" | "paused" | "error" | "archived";
export type ContentType = "speech" | "post" | "article" | "public_comment" | "policy_document";
export type AuthorType = "state" | "press" | "grassroots" | "unknown";
export type CommunicationType =
  | "policy_speech" | "announcement" | "press_release" | "circular" | "interview";
export type ModelType =
  | "topic_model" | "sentiment_model" | "embedding_model"
  | "semantic_shift_model" | "entity_model";
export type EntityType =
  | "policy" | "community" | "region" | "movement" | "concept" | "institution";
export type RelationshipType =
  | "supports" | "opposes" | "related_to" | "emerged_from" | "responds_to";
export type StreamStatus = "queued" | "running" | "succeeded" | "failed" | "skipped";
export type AlertSeverity = "info" | "low" | "medium" | "high" | "critical";
export type AlertTrigger =
  | "sentiment_swing" | "emerging_terminology" | "topic_explosion"
  | "semantic_drift" | "narrative_divergence" | "source_failure";

// ── Tables ──────────────────────────────────────────────────────────────────

export interface DataSource {
  source_id: string;
  source_name: string;
  source_type: SourceType;
  endpoint: string;
  language: string;
  region: string | null;
  reliability_score: number;
  status: SourceStatus;
  created_at: string;
  updated_at: string;
}

export interface SourceConfiguration {
  configuration_id: string;
  source_id: string;
  api_type: "scraper_api" | "web_unlocker" | "rss" | "public_api" | "pib" | "reddit_archive";
  dataset_id: string | null;
  unlocker_zone: string | null;
  collect_urls: string[];
  discover_keywords: string[];
  collection_frequency: number;
  data_format: "json" | "ndjson" | "csv" | "html";
  authentication_method: string;
  limit_per_input: number;
  is_enabled: boolean;
  last_collected_at: string | null;
  next_due_at: string;
  /** Collector-specific read position; see the open-collectors migration. */
  collection_cursor: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface DigitalContent {
  content_id: string;
  source_id: string;
  content_type: ContentType;
  content_text: string;
  author_type: AuthorType;
  publish_date: string;
  language: string;
  source_url: string | null;
  content_hash: string;
  collected_at: string;
  processed_at: string | null;
}

export interface ContentMetadata {
  metadata_id: string;
  content_id: string;
  location: string | null;
  topic: string | null;
  author: string | null;
  engagement_count: number;
  raw_payload: Record<string, unknown>;
  created_at: string;
}

export interface StateCommunication {
  communication_id: string;
  content_id: string;
  government_department: string;
  policy_area: string;
  communication_date: string;
  communication_type: CommunicationType;
  created_at: string;
}

export interface StateRhetoricPattern {
  pattern_id: string;
  communication_id: string;
  keyword: string;
  theme: string | null;
  sentiment: number;
  frequency: number;
  tfidf_weight: number;
  created_at: string;
}

export interface GrassrootLexicon {
  lexicon_id: string;
  term: string;
  language: string;
  region: string | null;
  first_detected_date: string;
  last_seen_date: string;
  popularity_score: number;
  occurrence_count: number;
  adopted_by_state_on: string | null;
  created_at: string;
  updated_at: string;
}

export interface LexiconEvolution {
  evolution_id: string;
  lexicon_id: string;
  previous_meaning: string | null;
  current_meaning: string | null;
  semantic_shift_score: number;
  detection_date: string;
  previous_collocates: string[];
  current_collocates: string[];
  created_at: string;
}

export interface AiModel {
  model_id: string;
  model_name: string;
  model_type: ModelType;
  algorithm: string;
  framework: string;
  version: string;
  parameters: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
}

export interface NlpResult {
  nlp_result_id: string;
  content_id: string;
  model_id: string;
  extracted_entities: Array<{ text: string; type: EntityType; offset: number; confidence: number }>;
  sentiment_score: number | null;
  topic_id: string | null;
  topic_confidence: number | null;
  token_count: number;
  keywords: string[];
  processing_date: string;
}

export interface Topic {
  topic_id: string;
  topic_name: string;
  description: string | null;
  category: string | null;
  top_terms: Array<{ term: string; weight: number }>;
  coherence: number | null;
  created_date: string;
  retired_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TopicTimeline {
  timeline_id: string;
  topic_id: string;
  time_period: string;
  frequency: number;
  growth_rate: number;
  sentiment_trend: number;
  state_frequency: number;
  grassroots_frequency: number;
  created_at: string;
}

export interface SemanticShift {
  shift_id: string;
  term: string;
  original_context: string | null;
  new_context: string | null;
  shift_score: number;
  detection_date: string;
  baseline_window_start: string;
  baseline_window_end: string;
  current_window_start: string;
  current_window_end: string;
  baseline_occurrences: number;
  current_occurrences: number;
  model_id: string | null;
  validated_by: string | null;
  validated_at: string | null;
  created_at: string;
}

export interface KnowledgeNode {
  node_id: string;
  entity_name: string;
  entity_type: EntityType;
  importance_score: number;
  description: string | null;
  mention_count: number;
  first_seen_date: string;
  last_seen_date: string;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeRelationship {
  relationship_id: string;
  source_node: string;
  target_node: string;
  relationship_type: RelationshipType;
  confidence: number;
  evidence_count: number;
  state_evidence: number;
  grassroots_evidence: number;
  created_at: string;
  updated_at: string;
}

export interface StreamLog {
  stream_id: string;
  source_id: string | null;
  stage: string;
  records_processed: number;
  records_failed: number;
  processing_time: number;
  status: StreamStatus;
  message: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface RealTimeAlert {
  alert_id: string;
  trigger_type: AlertTrigger;
  title: string;
  description: string;
  severity: AlertSeverity;
  generated_date: string;
  subject_term: string | null;
  topic_id: string | null;
  source_id: string | null;
  metric_value: number | null;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
}

export interface Researcher {
  researcher_id: string;
  auth_user_id: string | null;
  name: string;
  institution: string;
  research_area: string | null;
  email: string;
  role: "researcher" | "reviewer" | "admin";
  is_active: boolean;
  created_at: string;
}

export interface AnalyticsPoint {
  analytics_id: string;
  metric_name: string;
  metric_value: number;
  analysis_date: string;
  dimension: string | null;
  dimension_value: string | null;
  sample_size: number;
  created_at: string;
}

export interface ResearchHypothesis {
  hypothesis_id: string;
  researcher_id: string | null;
  statement: string;
  metric_a: string;
  metric_b: string;
  lag_days: number;
  notes: string | null;
  created_at: string;
}

export interface HypothesisRun {
  run_id: string;
  hypothesis_id: string;
  correlation: number;
  sample_size: number;
  window_start: string;
  window_end: string;
  p_value: number | null;
  run_by: string | null;
  ran_at: string;
}

export interface IngestionMessage {
  message_id: number;
  topic: string;
  payload: Record<string, unknown>;
  source_id: string | null;
  status: StreamStatus;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  locked_until: string | null;
  available_at: string;
  enqueued_at: string;
  completed_at: string | null;
}

// ── Views and function returns ──────────────────────────────────────────────

/**
 * The five KPIs named in section 8 of the specification.
 *
 * Separate from DashboardKpi, which counts pipeline health — live sources,
 * corpus size, open alerts. Those describe whether the machine is running.
 * These describe whether it achieved what it was commissioned to achieve, and
 * only one of the two was on screen.
 *
 * Every figure arrives with the sample behind it so the UI can refuse to print
 * a confident number that rests on four observations.
 */
export interface SpecKpi {
  /** KPI 1 · Trend detection accuracy. Null until anything is adjudicated. */
  trend_detection_accuracy: number | null;
  trend_confirmed: number;
  trend_rejected: number;
  trend_reviewed: number;
  trend_detected: number;

  /** KPI 2 · Research time reduction. Machine seconds are measured, not modelled. */
  machine_seconds: number;
  documents: number;
  corpus_words: number;

  /** KPI 3 · Narrative alignment score: 1 - Jensen-Shannon divergence. */
  narrative_alignment_score: number | null;
  alignment_sample_size: number | null;
  alignment_date: string | null;

  /** KPI 4 · Emerging topic identification. */
  emerged_total: number;
  emerged_persisting: number;

  /** KPI 5 · Regional lexicon mapping. */
  regional_terms_mapped: number;
  regional_terms_total: number;
  regions_covered: number;
}

export interface DashboardKpi {
  live_sources: number;
  messages_per_minute: number;
  active_topics: number;
  /** Subjects the model created in the most recent analysed window. */
  topics_born_latest: number;
  /** Subjects it retired in that window. High churn makes windows incomparable. */
  topics_retired_latest: number;
  /** Shifts found in the most recent window that produced any. */
  lexicon_shifts_latest: number;
  /** The date of that window, or null if nothing has been detected. */
  lexicon_shifts_window: string | null;
  corpus_size: number;
  pending_documents: number;
  open_alerts: number;
}

export interface TopicEvolutionRow {
  topic_id: string;
  topic_name: string;
  category: string | null;
  top_terms: Array<{ term: string; weight: number }>;
  coherence: number | null;
  time_period: string;
  frequency: number;
  growth_rate: number;
  sentiment_trend: number;
  state_frequency: number;
  grassroots_frequency: number;
  /** +1 = purely institutional, −1 = purely grassroots. */
  register_balance: number;
}

export interface SemanticDriftRow {
  shift_id: string;
  term: string;
  original_context: string | null;
  new_context: string | null;
  shift_score: number;
  detection_date: string;
  baseline_occurrences: number;
  current_occurrences: number;
  is_validated: boolean;
  /**
   * What a researcher concluded, or null if nobody has looked.
   *
   * Distinct from is_validated, which cannot express a rejection. Trend
   * detection accuracy is computed from this.
   */
  review_outcome: "confirmed" | "rejected" | null;
  validated_by_name: string | null;
  evidence_strength: "low" | "moderate" | "strong";
  region: string | null;
  popularity_score: number | null;
  /** Same-period score at matched sample size; null for rows from before the control existed. */
  noise_floor: number | null;
  /** shift_score's cross-period counterpart minus noise_floor. What a row was flagged on. */
  excess_score: number | null;
}

export interface LiveStreamRow {
  stream_id: string;
  stage: string;
  status: StreamStatus;
  records_processed: number;
  records_failed: number;
  processing_time: number;
  message: string | null;
  started_at: string;
  finished_at: string | null;
  source_name: string | null;
  source_type: SourceType | null;
  /** Which StreamBus ran this stage. Null for rows written before it was recorded. */
  driver: "kafka" | "postgres" | null;
}

export interface KnowledgeGraphEdgeRow {
  relationship_id: string;
  relationship_type: RelationshipType;
  confidence: number;
  evidence_count: number;
  state_evidence: number;
  grassroots_evidence: number;
  source_id: string;
  source_name: string;
  source_type: EntityType;
  source_importance: number;
  target_id: string;
  target_name: string;
  target_type: EntityType;
  target_importance: number;
  register: "shared" | "state" | "grassroots" | "unattributed";
}

export interface NarrativeGapRow {
  term: string;
  state_weight: number;
  grassroots_weight: number;
  gap: number;
  state_count: number;
  grassroots_count: number;
}

export interface CorpusSearchRow {
  content_id: string;
  content_text: string;
  author_type: AuthorType;
  content_type: ContentType;
  publish_date: string;
  source_name: string;
  source_url: string | null;
  rank: number;
}

/** One usage type of a word in the research study (pipeline/senses.py). */
export interface StudyUsageType {
  label: string;
  /** "keywords", or the LLM that named it when the keywords were ambiguous. */
  source: string;
  keywords: string[];
  ambiguous: boolean;
  /** Share of the state's / public's occurrences of the word in this type. */
  state_share: number;
  public_share: number;
  examples: string[];
  /** Which register wrote each example; absent in runs published before it was recorded. */
  example_registers?: Array<"state" | "grassroots">;
}

export interface ConvergenceStudyRun {
  run_id: string;
  created_at: string;
  label: string;
  corpus: { documents: number; weeks: number; from: string; to: string; by_register: Record<string, number> };
  method: { encoder: string; seed: number };
  direction_test: { mean_asymmetry: number; p_value: number; n_terms: number; public_leads: number };
  takeups: { events: number; gap_narrowed?: number; gap_widened?: number; mean_gap_change?: number; mean_narrowing?: number; p_value?: number } | null;
  ablation: Record<string, number | string | null>;
  word_count: number;
  significant_count: number;
}

export interface ConvergenceStudyWord {
  term: string;
  usage_type_count: number;
  gap_excess: number | null;
  q_gap: number | null;
  weeks: number;
  weeks_significant: number;
  state_occurrences: number;
  public_occurrences: number;
  appropriation: {
    week: number;
    state_documents: number;
    state_share: number;
    state_prior_share: number;
    gap_change?: number;
    narrowing?: number;
  } | null;
  usage_types: StudyUsageType[];
}
