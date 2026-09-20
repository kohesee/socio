-- ============================================================================
-- 07 · Module F — Dynamic Topic Modeling
-- Spec tables 11–12: TBL_TOPIC_MASTER, TBL_TOPIC_EVOLUTION_TIMELINE
-- ============================================================================

-- Spec table 11 · TBL_TOPIC_MASTER
create table public.topic_master (
  topic_id     uuid primary key default gen_random_uuid(),
  topic_name   text not null,
  description  text,
  category     text,

  -- The topic-term distribution: [{term, weight}, ...] sorted by weight desc.
  -- This *is* the topic; topic_name is only a label a human hung on it.
  top_terms    jsonb not null default '[]'::jsonb,
  coherence    double precision,   -- NPMI coherence; low values mean a junk topic

  -- Dynamic topic modelling means topics are born and die. A topic with a
  -- retired_at is kept for the historical record but excluded from live views.
  created_date date not null default current_date,
  retired_at   date,

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()

  -- topic_name is deliberately NOT unique.
  --
  -- Topic identity is carried by matching topic-term distributions across
  -- windows (see matchToStoredTopics), not by the label. The label is a
  -- convenience derived from the three leading terms and it moves as the topic
  -- moves, so two genuinely distinct topics can legitimately share one, and a
  -- persisting topic can legitimately change its own. A unique constraint here
  -- would conflate the first case and reject the second.
);

comment on table public.topic_master is
  'Spec table 11 · Discovered themes. Rows are created by the model, not by hand.';
comment on column public.topic_master.topic_name is
  'Display label derived from the leading terms. Not an identifier — topic identity lives in topic_id and is carried across windows by distribution matching.';
comment on column public.topic_master.top_terms is
  'The topic-term distribution produced by NMF. The label in topic_name is derived from these, and is advisory only.';
comment on column public.topic_master.retired_at is
  'Set when a topic stops attracting documents. Dynamic topic models need topic death as much as topic birth.';

create index topic_master_active_idx   on public.topic_master (created_date desc) where retired_at is null;
create index topic_master_category_idx on public.topic_master (category) where category is not null;

create trigger topic_master_updated_at
  before update on public.topic_master
  for each row execute function public.set_updated_at();

-- Deferred FK from the NLP results table (created one migration earlier).
alter table public.nlp_processing_result
  add constraint nlp_result_topic_fk
  foreign key (topic_id) references public.topic_master (topic_id) on delete set null;

-- Spec table 12 · TBL_TOPIC_EVOLUTION_TIMELINE
create table public.topic_evolution_timeline (
  timeline_id     uuid primary key default gen_random_uuid(),
  topic_id        uuid not null
                    references public.topic_master (topic_id) on delete cascade,
  time_period     date not null,          -- the window this row summarises
  frequency       integer not null default 0 check (frequency >= 0),
  growth_rate     double precision not null default 0,
  sentiment_trend double precision not null default 0
                    check (sentiment_trend between -1 and 1),

  -- The same topic measured separately on each side of the divide. Holding both
  -- on one row is what makes the narrative-gap query a scan rather than a join.
  state_frequency      integer not null default 0 check (state_frequency >= 0),
  grassroots_frequency integer not null default 0 check (grassroots_frequency >= 0),

  created_at      timestamptz not null default now(),

  constraint topic_timeline_unique unique (topic_id, time_period)
);

comment on table public.topic_evolution_timeline is
  'Spec table 12 · Per-window snapshot of every topic. Reading one topic''s rows in date order gives its life story.';
comment on column public.topic_evolution_timeline.growth_rate is
  'Fractional change in frequency against the previous window. +1.0 means the topic doubled.';

create index topic_timeline_period_idx on public.topic_evolution_timeline (time_period desc);
create index topic_timeline_topic_idx  on public.topic_evolution_timeline (topic_id, time_period desc);
create index topic_timeline_growth_idx on public.topic_evolution_timeline (growth_rate desc);

-- ----------------------------------------------------------------------------
-- Register vocabulary within a topic
--
-- The spec's "State Narrative Mapping" and the mockup's shared-concepts node
-- both ask: when the institution and the public discuss the same thing, what
-- does each of them call it?
--
-- Two ranked lists of globally-distinctive vocabulary do not answer that. They
-- show which words each side favours overall, with no correspondence between
-- them — read as pairs, which a side-by-side layout invites, they produce
-- nonsense.
--
-- Word-level alignment was tried and rejected. Embedding both registers in one
-- space and pairing each official term with its nearest public neighbour sounds
-- right and does not work at this window size: measured on this corpus the best
-- cross-register similarity was 0.178 against a median of 0.054, and the pairs
-- it produced ("difficulties" ↔ "alone", "programme" ↔ "notice") were noise
-- dressed as findings.
--
-- What the data does support is correspondence one level up. Documents are
-- assigned to topics, so "the water topic" contains both registers talking
-- about water. Within that topic, each register's characteristic vocabulary is
-- a well-founded comparison: officials write "water supply, pipeline network",
-- the public writes "tap, tanker, pressure". The claim is "these describe the
-- same subject", not "these words are synonyms" — weaker, and true.
-- ----------------------------------------------------------------------------
create table public.topic_register_vocabulary (
  vocabulary_id   uuid primary key default gen_random_uuid(),
  topic_id        uuid not null references public.topic_master (topic_id) on delete cascade,

  register        public.author_type not null
                    check (register in ('state', 'grassroots')),
  term            text not null,

  -- Log-odds z-score computed *within this topic*: how much more this register
  -- uses the term than the other does, among documents about this subject.
  distinctiveness double precision not null,
  occurrences     integer not null default 0 check (occurrences >= 0),
  -- Rank within (topic, register), so the UI can show "the top five" without
  -- re-sorting and without ties shifting between renders.
  rank            integer not null check (rank > 0),

  window_start    date not null,
  window_end      date not null,
  created_at      timestamptz not null default now(),

  constraint topic_register_vocabulary_unique
    unique (topic_id, register, term, window_start),
  constraint topic_register_vocabulary_window_ordered check (window_start <= window_end)
);

comment on table public.topic_register_vocabulary is
  'Per-topic, per-register characteristic vocabulary. The correspondence is at topic level: both columns describe the same subject, they are not word-for-word equivalents.';
comment on column public.topic_register_vocabulary.distinctiveness is
  'Log-odds z-score against the other register, restricted to documents assigned to this topic.';

create index topic_register_vocabulary_lookup_idx
  on public.topic_register_vocabulary (topic_id, register, rank);
create index topic_register_vocabulary_window_idx
  on public.topic_register_vocabulary (window_start desc);

-- ----------------------------------------------------------------------------
-- Bulk topic assignment
--
-- The topic model produces a per-document topic and a per-document confidence.
-- Writing those through PostgREST one row at a time is thousands of round trips
-- per window; writing them in chunks forces one confidence value across a whole
-- chunk, which is a number nobody computed. This takes the assignments as a
-- JSON array and applies them in a single statement, each row with its own
-- confidence.
-- ----------------------------------------------------------------------------
create or replace function public.assign_document_topics(assignments jsonb)
returns integer
language plpgsql
as $$
declare
  affected integer;
begin
  with input as (
    select
      (value ->> 'content_id')::uuid        as content_id,
      (value ->> 'topic_id')::uuid          as topic_id,
      (value ->> 'confidence')::double precision as confidence
    from jsonb_array_elements(assignments)
  )
  update public.nlp_processing_result r
  set topic_id = i.topic_id,
      topic_confidence = i.confidence
  from input i
  where r.content_id = i.content_id;

  get diagnostics affected = row_count;
  return affected;
end;
$$;

comment on function public.assign_document_topics is
  'Applies per-document topic assignments in one statement. Each row keeps its own confidence.';

revoke all on function public.assign_document_topics(jsonb) from public, anon, authenticated;
grant execute on function public.assign_document_topics(jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- Per-topic register contrast
--
-- The stated finding for a subject, alongside the numbers that justify it.
--
-- `topic_register_vocabulary` holds the evidence — two ranked word lists per
-- subject. That turned out not to be enough. A reader shown "monitoring,
-- targets achieved" beside "line dry, stays empty, tanker" can see that the two
-- differ and still not know *how*, or what to do about it. Presenting evidence
-- and calling it a finding is the failure mode this whole platform is supposed
-- to avoid, and the vocabulary panel was committing it.
--
-- Each row here is one sentence a reader can act on, plus every count behind
-- it, so the sentence can be checked rather than taken on trust. Nothing about
-- intent is recorded — only what was counted in the text.
-- ----------------------------------------------------------------------------
create table public.topic_register_contrast (
  contrast_id     uuid primary key default gen_random_uuid(),
  topic_id        uuid not null references public.topic_master (topic_id) on delete cascade,

  -- Which of the recognised contrasts this subject exhibits, or 'similar' when
  -- the measures do not separate. Never guessed: see describeContrast().
  contrast_kind   text not null
                    check (contrast_kind in
                      ('process-vs-experience', 'formal-vs-personal', 'similar', 'insufficient')),
  summary         text not null,

  -- Nominalisation is the marker separating institutional writing from everyday
  -- speech: naming a process as a thing ("implementation") rather than saying
  -- what happened. Stored per register so the ratio in the summary is checkable.
  state_nominalisation      double precision not null default 0,
  grassroots_nominalisation double precision not null default 0,

  -- First and second person. Institutional prose is agentless; testimony is not.
  state_personal            double precision not null default 0,
  grassroots_personal       double precision not null default 0,

  -- The plainest number the platform produces: how much vocabulary the two
  -- sides share on this subject. Needs no methodology to read.
  shared_terms    integer not null default 0 check (shared_terms >= 0),
  total_terms     integer not null default 0 check (total_terms >= 0),

  state_documents      integer not null default 0 check (state_documents >= 0),
  grassroots_documents integer not null default 0 check (grassroots_documents >= 0),

  window_start    date not null,
  window_end      date not null,
  created_at      timestamptz not null default now(),

  constraint topic_register_contrast_unique unique (topic_id, window_start),
  constraint topic_register_contrast_window_ordered check (window_start <= window_end)
);

comment on table public.topic_register_contrast is
  'One stated finding per subject, with the counts behind it. The evidence lives in topic_register_vocabulary; this is what that evidence means.';
comment on column public.topic_register_contrast.contrast_kind is
  'Set from measured rates, never inferred. "similar" is a real outcome and is reported as such rather than manufacturing a contrast.';
comment on column public.topic_register_contrast.shared_terms is
  'Vocabulary the two registers share on this subject. Reported as "they share N of M words" — the one figure here that needs no explanation.';

create index topic_register_contrast_window_idx
  on public.topic_register_contrast (window_start desc, shared_terms asc);
