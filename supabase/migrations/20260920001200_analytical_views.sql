-- ============================================================================
-- 12 · Analytical views and functions
--
-- One view per dashboard panel. Keeping the aggregation in SQL means the UI
-- ships numbers it did not compute, and the same definitions are available to a
-- researcher connecting with psql.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Dashboard KPI strip (mockup: the four cards across the top)
-- ----------------------------------------------------------------------------
create or replace view public.v_dashboard_kpi as
select
  (select count(*) from public.data_source_master where status = 'active')
    as live_sources,

  -- Throughput over the last hour, expressed per minute. Documents, not bytes.
  (select round(count(*)::numeric / 60, 1)
     from public.digital_content_master
    where collected_at > now() - interval '1 hour')
    as messages_per_minute,

  (select count(*) from public.topic_master where retired_at is null)
    as active_topics,

  -- Topic churn: how many subjects were born and retired in the most recent
  -- window.
  --
  -- "Active topics: 47" on its own is a number with no decision attached — a
  -- reader cannot do anything differently whether it says 47 or 74. Churn can
  -- be acted on. A dynamic topic model that replaces much of its topic set
  -- between windows has not tracked subjects through time, it has refitted, and
  -- everything downstream that compares one window to the next — drift,
  -- register contrast, the evolution river — is comparing different things
  -- either side of that boundary. That is the caveat this KPI exists to raise.
  --
  -- Dated against the latest analysed window rather than current_date, for the
  -- same reason lexicon_shifts_latest is: windows are only analysed once
  -- complete, so their dates are always in the past and a clock comparison
  -- would pin both of these to zero forever.
  (select count(*)
     from public.topic_master
    where created_date = (select max(time_period) from public.topic_evolution_timeline))
    as topics_born_latest,

  (select count(*)
     from public.topic_master
    where retired_at = (select max(time_period) from public.topic_evolution_timeline))
    as topics_retired_latest,

  -- Shifts found in the most recent window that produced any, rather than
  -- `= current_date`.
  --
  -- Drift rows are dated by the window they were measured over, and a window is
  -- only analysed once complete, so its date is always in the past. Matching on
  -- today made this permanently zero — a dashboard figure that could never be
  -- anything else, with nothing to indicate it was broken.
  (select count(*)
     from public.semantic_shift_analysis
    where detection_date = (select max(detection_date) from public.semantic_shift_analysis))
    as lexicon_shifts_latest,

  (select max(detection_date) from public.semantic_shift_analysis)
    as lexicon_shifts_window,

  (select count(*) from public.digital_content_master)
    as corpus_size,

  (select count(*)
     from public.digital_content_master
    where processed_at is null)
    as pending_documents,

  (select count(*)
     from public.real_time_alert
    where acknowledged_at is null)
    as open_alerts;

comment on view public.v_dashboard_kpi is
  'Single-row view backing the dashboard KPI cards.';

-- ----------------------------------------------------------------------------
-- Topic evolution (mockup: "Topic Evolution" card + the river chart)
-- ----------------------------------------------------------------------------
create or replace view public.v_topic_evolution as
select
  t.topic_id,
  t.topic_name,
  t.category,
  t.top_terms,
  t.coherence,
  te.time_period,
  te.frequency,
  te.growth_rate,
  te.sentiment_trend,
  te.state_frequency,
  te.grassroots_frequency,
  -- Where a topic sits on the state↔grassroots axis in this window.
  -- +1 = spoken about only by institutions, -1 = only by the public.
  case
    when te.state_frequency + te.grassroots_frequency = 0 then 0
    else (te.state_frequency - te.grassroots_frequency)::double precision
         / (te.state_frequency + te.grassroots_frequency)
  end as register_balance
from public.topic_master t
join public.topic_evolution_timeline te on te.topic_id = t.topic_id
where t.retired_at is null;

comment on view public.v_topic_evolution is
  'Topic timelines with a register_balance score placing each topic between official and public discourse.';

-- ----------------------------------------------------------------------------
-- Semantic drift feed (mockup: "Semantic Shift Detection" table)
-- ----------------------------------------------------------------------------
create or replace view public.v_semantic_drift as
select
  s.shift_id,
  s.term,
  s.original_context,
  s.new_context,
  s.shift_score,
  s.detection_date,
  s.baseline_occurrences,
  s.current_occurrences,
  s.validated_at is not null as is_validated,
  r.name as validated_by_name,
  -- Evidence strength gate. Below 30 combined occurrences the score is treated
  -- as provisional however large it is; small samples produce large cosine
  -- distances for reasons that have nothing to do with meaning.
  case
    when s.baseline_occurrences + s.current_occurrences < 30 then 'low'
    when s.baseline_occurrences + s.current_occurrences < 150 then 'moderate'
    else 'strong'
  end as evidence_strength,
  l.region,
  l.popularity_score
from public.semantic_shift_analysis s
left join public.researcher_master r on r.researcher_id = s.validated_by
left join public.grassroot_lexicon_master l on l.term = s.term;

comment on view public.v_semantic_drift is
  'Detected meaning changes, annotated with how much evidence stands behind each score.';

-- ----------------------------------------------------------------------------
-- Live stream console (mockup: the black terminal panel)
-- ----------------------------------------------------------------------------
create or replace view public.v_live_stream as
select
  l.stream_id,
  l.stage,
  l.status,
  l.records_processed,
  l.records_failed,
  l.processing_time,
  l.message,
  l.started_at,
  l.finished_at,
  d.source_name,
  d.source_type
from public.stream_processing_log l
left join public.data_source_master d on d.source_id = l.source_id
order by l.started_at desc;

comment on view public.v_live_stream is
  'Reverse-chronological pipeline activity feed.';

-- ----------------------------------------------------------------------------
-- Knowledge graph projection (mockup: the node/edge SVG)
-- ----------------------------------------------------------------------------
create or replace view public.v_knowledge_graph_edges as
select
  r.relationship_id,
  r.relationship_type,
  r.confidence,
  r.evidence_count,
  r.state_evidence,
  r.grassroots_evidence,
  s.node_id     as source_id,
  s.entity_name as source_name,
  s.entity_type as source_type,
  s.importance_score as source_importance,
  t.node_id     as target_id,
  t.entity_name as target_name,
  t.entity_type as target_type,
  t.importance_score as target_importance,
  -- Which register an edge belongs to. 'shared' edges are the overlap the
  -- mockup's centre node represents.
  case
    when r.state_evidence > 0 and r.grassroots_evidence > 0 then 'shared'
    when r.state_evidence > 0 then 'state'
    when r.grassroots_evidence > 0 then 'grassroots'
    else 'unattributed'
  end as register
from public.knowledge_relationship r
join public.cultural_knowledge_node s on s.node_id = r.source_node
join public.cultural_knowledge_node t on t.node_id = r.target_node;

comment on view public.v_knowledge_graph_edges is
  'Flattened graph edges with both endpoints resolved, ready to hand to a force layout.';

-- ----------------------------------------------------------------------------
-- Narrative gap: the platform's central question
--
-- For a time window, compare how a term is weighted in official communication
-- against how it is weighted in public talk. Terms with a large positive gap are
-- institutional vocabulary the public does not use; large negative gaps are
-- public vocabulary the institution has not adopted.
-- ----------------------------------------------------------------------------
create or replace function public.narrative_gap_terms(
  p_window_start date,
  p_window_end   date,
  p_min_occurrences integer default 3,
  p_limit integer default 100
)
returns table (
  term              text,
  state_weight      double precision,
  grassroots_weight double precision,
  gap               double precision,
  state_count       bigint,
  grassroots_count  bigint
)
language sql
stable
as $$
  with corpus as (
    select
      c.content_id,
      c.author_type,
      -- Explode each document's extracted keywords into rows.
      unnest(n.keywords) as term
    from public.digital_content_master c
    join public.nlp_processing_result n on n.content_id = c.content_id
    where c.publish_date >= p_window_start
      and c.publish_date < (p_window_end + 1)
      and c.author_type in ('state', 'grassroots')
  ),
  counts as (
    select
      corpus.term,
      count(*) filter (where corpus.author_type = 'state')      as state_count,
      count(*) filter (where corpus.author_type = 'grassroots') as grassroots_count
    from corpus
    group by corpus.term
  ),
  totals as (
    select
      greatest(sum(counts.state_count), 1)      as total_state,
      greatest(sum(counts.grassroots_count), 1) as total_grassroots
    from counts
  )
  select
    counts.term,
    -- Relative frequency within each register, scaled to parts-per-thousand so
    -- the numbers are readable in a table.
    (counts.state_count::double precision / totals.total_state) * 1000      as state_weight,
    (counts.grassroots_count::double precision / totals.total_grassroots) * 1000 as grassroots_weight,
    ((counts.state_count::double precision / totals.total_state)
     - (counts.grassroots_count::double precision / totals.total_grassroots)) * 1000 as gap,
    counts.state_count,
    counts.grassroots_count
  from counts, totals
  where counts.state_count + counts.grassroots_count >= p_min_occurrences
  order by abs(((counts.state_count::double precision / totals.total_state)
                - (counts.grassroots_count::double precision / totals.total_grassroots))) desc
  limit p_limit;
$$;

comment on function public.narrative_gap_terms is
  'Per-term divergence between official and public vocabulary over a window. Positive gap = institutional term, negative = public term.';

-- ----------------------------------------------------------------------------
-- Corpus search (mockup: the "Search narratives" header input)
-- ----------------------------------------------------------------------------
create or replace function public.search_corpus(
  p_query text,
  p_limit integer default 50
)
returns table (
  content_id   uuid,
  content_text text,
  author_type  public.author_type,
  content_type public.content_type,
  publish_date timestamptz,
  source_name  text,
  source_url   text,
  rank         real
)
language sql
stable
as $$
  select
    c.content_id,
    c.content_text,
    c.author_type,
    c.content_type,
    c.publish_date,
    d.source_name,
    c.source_url,
    ts_rank(to_tsvector('english', c.content_text), websearch_to_tsquery('english', p_query)) as rank
  from public.digital_content_master c
  join public.data_source_master d on d.source_id = c.source_id
  where to_tsvector('english', c.content_text) @@ websearch_to_tsquery('english', p_query)
  order by rank desc, c.publish_date desc
  limit p_limit;
$$;

comment on function public.search_corpus is
  'Full-text search across the corpus. Always returns source_url so any hit can be traced to its origin.';
