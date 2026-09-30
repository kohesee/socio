-- ============================================================================
-- 15 · The specification's Expected Outcomes
--
-- Section 8 of the brief names five KPIs, and none of them were on the
-- dashboard. What was there instead — live sources, corpus size, open alerts —
-- are operational counters: they describe the pipeline's health, not whether
-- the platform achieved what it was commissioned to achieve.
--
--   Outcome                        KPI
--   Understand cultural changes    Trend detection accuracy
--   Faster social research         Research time reduction
--   Better communication strategy  Narrative alignment score
--   Early issue detection          Emerging topic identification
--   Language preservation          Regional lexicon mapping
--
-- Three were already computable from data the pipeline writes. Two were not,
-- and the gaps are the interesting part of this migration.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Trend detection accuracy needs somewhere to record a rejection
--
-- semantic_shift_analysis could record that a researcher confirmed a finding
-- (validated_by, validated_at) and nothing else. Withdrawing set both back to
-- null, which is the same state as never having looked.
--
-- Accuracy computed on that is not a measurement. Every reviewed row is a
-- confirmation by construction, so the answer is 100% regardless of how the
-- detector performs — a number that cannot go down is not a KPI, it is
-- decoration. The detector has to be able to be WRONG and have that recorded.
--
-- So review outcome becomes explicit and three-valued: unreviewed, confirmed,
-- rejected. Accuracy is then confirmed / (confirmed + rejected) over the rows a
-- human actually adjudicated, which is precision against human judgement and is
-- the strongest claim this data supports. It is not recall: nothing here knows
-- about the shifts the detector missed entirely, and the view below says so
-- rather than letting the word "accuracy" imply otherwise.
-- ----------------------------------------------------------------------------
create type public.review_outcome as enum ('confirmed', 'rejected');

alter table public.semantic_shift_analysis
  add column review_outcome public.review_outcome;

comment on column public.semantic_shift_analysis.review_outcome is
  'What a researcher concluded on inspecting the evidence. NULL means unreviewed. Rejections are what make trend detection accuracy a real measurement rather than a tautology.';

-- Backfill: rows already carrying a validation were confirmations.
update public.semantic_shift_analysis
set review_outcome = 'confirmed'
where validated_at is not null;

-- A reviewed row must name its reviewer, and an unreviewed row must not claim
-- an outcome. Without this the two columns can disagree and the KPI silently
-- counts rows nobody looked at.
alter table public.semantic_shift_analysis
  add constraint semantic_shift_review_consistent
  check (
    (review_outcome is null and validated_at is null and validated_by is null)
    or (review_outcome is not null and validated_at is not null)
  );

create index semantic_shift_review_idx
  on public.semantic_shift_analysis (review_outcome)
  where review_outcome is not null;

-- ----------------------------------------------------------------------------
-- Regional lexicon mapping (feature F06) needs the region actually written
--
-- grassroot_lexicon_master.region has existed since migration 05 and has been
-- null on every row, because the lexicon stage never set it. The column being
-- there made it look supported.
--
-- Documents inherit a region from their source, so a term's region is derivable:
-- the region whose documents use it most. This function is the lookup the
-- lexicon stage calls, kept in SQL because it is a grouping over a large table
-- that would otherwise be paged into the worker to compute one integer.
-- ----------------------------------------------------------------------------
create or replace function public.term_region_distribution(
  candidate text,
  window_start date,
  window_end date
)
returns table (region text, occurrences bigint)
language sql
stable
as $$
  select s.region, count(*) as occurrences
  from public.digital_content_master d
  join public.data_source_master s on s.source_id = d.source_id
  where s.region is not null
    and d.publish_date >= window_start
    and d.publish_date <= window_end
    and d.content_text ilike '%' || candidate || '%'
  group by s.region
  order by count(*) desc;
$$;

comment on function public.term_region_distribution is
  'Which regions use a term, by document count. Backs feature F06 and the regional lexicon mapping KPI.';

revoke all on function public.term_region_distribution(text, date, date) from public, anon;
grant execute on function public.term_region_distribution(text, date, date) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The five KPIs, in one row
--
-- Each is returned with the count it rests on, so the UI can refuse to display
-- a figure that has too little behind it instead of printing a confident
-- number derived from four observations.
-- ----------------------------------------------------------------------------
create or replace view public.v_spec_kpi as
with
-- KPI 1 · Trend detection accuracy.
review as (
  select
    count(*) filter (where review_outcome = 'confirmed') as confirmed,
    count(*) filter (where review_outcome = 'rejected')  as rejected,
    count(*) filter (where review_outcome is not null)   as reviewed,
    count(*)                                             as detected
  from public.semantic_shift_analysis
),
-- KPI 2 · Research time reduction.
--
-- Machine time is measured, not estimated: stream_processing_log records the
-- wall-clock duration of every stage the pipeline has ever run. The manual
-- comparison is an estimate and is labelled as one wherever it is shown; the
-- corpus size it rests on is exact.
effort as (
  select
    (select coalesce(sum(processing_time), 0) from public.stream_processing_log) as machine_seconds,
    (select count(*) from public.digital_content_master)                          as documents,
    -- Words, approximated as characters / 5.1 (the standard English estimate,
    -- including the trailing space). Exact character counts, approximate words.
    (select coalesce(sum(length(content_text)), 0) / 5.1
       from public.digital_content_master)                                        as words
),
-- KPI 3 · Narrative alignment score.
--
-- The narrative gap is Jensen-Shannon divergence in bits, 0 when the registers
-- use vocabulary identically and 1 when they share none. Alignment is its
-- complement, so that a rising number means the thing its name suggests.
alignment as (
  select metric_value, sample_size, analysis_date
  from public.digital_ethnography_analytics
  where metric_name = 'narrative_gap_score' and dimension is null
  order by analysis_date desc
  limit 1
),
-- KPI 4 · Emerging topic identification.
--
-- Counted as topics that appeared AND then persisted into a later window.
-- A topic that shows up for one window and vanishes is sampling noise, and
-- counting it would make the number rise whenever the model was unstable —
-- rewarding exactly the failure the churn indicator exists to warn about.
emergence as (
  select
    count(*) filter (where t.created_date is not null) as emerged_total,
    count(*) filter (
      where exists (
        select 1 from public.topic_evolution_timeline te
        where te.topic_id = t.topic_id
          and te.time_period > t.created_date
          and te.frequency > 0
      )
    ) as emerged_persisting
  from public.topic_master t
  where t.created_date > (select min(created_date) from public.topic_master)
),
-- KPI 5 · Regional lexicon mapping.
regional as (
  select
    count(*) filter (where region is not null) as mapped,
    count(*)                                   as total,
    count(distinct region) filter (where region is not null) as regions
  from public.grassroot_lexicon_master
)
select
  -- KPI 1
  review.confirmed                       as trend_confirmed,
  review.rejected                        as trend_rejected,
  review.reviewed                        as trend_reviewed,
  review.detected                        as trend_detected,
  case when review.reviewed > 0
       then review.confirmed::double precision / review.reviewed
       end                               as trend_detection_accuracy,

  -- KPI 2
  effort.machine_seconds,
  effort.documents,
  effort.words::bigint                   as corpus_words,

  -- KPI 3
  case when alignment.metric_value is not null
       then 1 - alignment.metric_value
       end                               as narrative_alignment_score,
  alignment.sample_size                  as alignment_sample_size,
  alignment.analysis_date                as alignment_date,

  -- KPI 4
  emergence.emerged_total,
  emergence.emerged_persisting,

  -- KPI 5
  regional.mapped                        as regional_terms_mapped,
  regional.total                         as regional_terms_total,
  regional.regions                       as regions_covered
from review, effort, alignment, emergence, regional;

comment on view public.v_spec_kpi is
  'The five KPIs named in section 8 of the specification, each with the sample it rests on so the UI can decline to show an underpowered figure.';

-- ----------------------------------------------------------------------------
-- The drift view must surface the outcome, not just "reviewed or not"
--
-- v_semantic_drift exposed `validated_at is not null as is_validated`, which
-- cannot tell a confirmation from a rejection. Recreated verbatim from
-- migration 12 with review_outcome added, so the table can show which of the
-- two happened and the KPI can count them separately. Everything else here is
-- unchanged on purpose: the evidence bands and the lexicon join are load
-- bearing for the drift page, and quietly "improving" them while adding a
-- column is how a view rewrite breaks a page nobody was looking at.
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
  l.popularity_score,
  -- Appended, not inserted: CREATE OR REPLACE VIEW may only add columns at the
  -- end of the list. Slotting it beside is_validated, where it belongs
  -- logically, makes Postgres read it as renaming validated_by_name.
  s.review_outcome
from public.semantic_shift_analysis s
left join public.researcher_master r on r.researcher_id = s.validated_by
left join public.grassroot_lexicon_master l on l.term = s.term;

comment on view public.v_semantic_drift is
  'Detected meaning changes, annotated with how much evidence stands behind each score and what a researcher concluded about it.';

-- ----------------------------------------------------------------------------
-- Dynamic topic modelling: topics need a stable slot in the model
--
-- The specification names Dynamic Topic Modelling twice — once as a technique
-- and once as an expected outcome. What was implemented was a sequence of
-- independent NMF fits with the topics matched up afterwards by cosine
-- similarity between their output distributions. That produces a timeline, and
-- it is not a dynamic topic model: nothing in the fit knows the past exists, so
-- each window re-derives its topics from scratch and identity is a guess made
-- after the fact, on evidence that has already been degraded by refitting.
--
-- Making the fit itself dynamic means carrying the previous window's topic-term
-- matrix into the objective as a prior (see factorize()). For that to work,
-- "the previous window's topic i" has to mean something stable, so each live
-- topic now owns a row of the model and keeps it.
--
--   a topic keeps its row for life         identity is structural, not inferred
--   a retired topic frees its row          the slot can host something new
--   a new topic takes a free row           topic birth
--
-- This is what lets the prior be constructed at all: row i of the prior is the
-- topic that holds row i, with no matching step in between.
-- ----------------------------------------------------------------------------
alter table public.topic_master
  add column model_row integer check (model_row >= 0);

comment on column public.topic_master.model_row is
  'Which row of the NMF factorisation this topic occupies. Stable for the topic''s life, which is what makes the temporal prior in the dynamic fit well defined. Freed when the topic retires.';

-- Two live topics cannot share a row: the prior would be ambiguous and one of
-- them would silently inherit the other's history.
create unique index topic_master_model_row_unique
  on public.topic_master (model_row)
  where retired_at is null and model_row is not null;
