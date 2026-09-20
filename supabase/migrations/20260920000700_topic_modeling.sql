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
