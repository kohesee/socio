-- ============================================================================
-- 11 · Module J — Research & Analytics
-- Spec tables 19–20: TBL_RESEARCHER_MASTER, TBL_DIGITAL_ETHNOGRAPHY_ANALYTICS
-- ============================================================================

-- Spec table 19 · TBL_RESEARCHER_MASTER
create table public.researcher_master (
  researcher_id uuid primary key default gen_random_uuid(),
  -- Links to Supabase Auth when the researcher has signed in. Nullable so a
  -- research team can be seeded before anyone has an account.
  auth_user_id  uuid unique,
  name          text not null,
  institution   text not null,
  research_area text,
  email         text not null,
  role          text not null default 'researcher'
                  check (role in ('researcher', 'reviewer', 'admin')),
  is_active     boolean not null default true,

  created_at    timestamptz not null default now(),

  constraint researcher_email_unique unique (email)
);

comment on table public.researcher_master is
  'Spec table 19 · The humans in the loop. Validation and acknowledgement rows point here.';

create index researcher_auth_idx on public.researcher_master (auth_user_id) where auth_user_id is not null;

-- Deferred FKs from tables created earlier that reference a researcher.
alter table public.semantic_shift_analysis
  add constraint semantic_shift_validated_by_fk
  foreign key (validated_by) references public.researcher_master (researcher_id) on delete set null;

alter table public.real_time_alert
  add constraint alert_acknowledged_by_fk
  foreign key (acknowledged_by) references public.researcher_master (researcher_id) on delete set null;

-- Spec table 20 · TBL_DIGITAL_ETHNOGRAPHY_ANALYTICS
create table public.digital_ethnography_analytics (
  analytics_id  uuid primary key default gen_random_uuid(),
  metric_name   text not null,
  metric_value  double precision not null,
  analysis_date date not null default current_date,

  -- Optional slice the metric was computed over (a region, a policy area, a
  -- source type). NULL means the metric is global for that date.
  dimension     text,
  dimension_value text,

  -- Sample size behind the number. A narrative-gap score over 12 documents and
  -- one over 12,000 are not the same claim, and the dashboard says so.
  sample_size   integer not null default 0 check (sample_size >= 0),

  created_at    timestamptz not null default now(),

  -- NULLS NOT DISTINCT: `dimension` and `dimension_value` are null for every
  -- global (unsliced) metric, and the default null-comparison semantics would
  -- stop the daily upsert from ever matching an existing row.
  constraint analytics_unique
    unique nulls not distinct (metric_name, analysis_date, dimension, dimension_value)
);

comment on table public.digital_ethnography_analytics is
  'Spec table 20 · Daily time series of platform-level metrics: narrative gap, lexical diversity, topic emergence rate.';
comment on column public.digital_ethnography_analytics.sample_size is
  'Documents the metric was computed from. Carried alongside every value so no chart can imply more confidence than the data supports.';

create index analytics_metric_idx    on public.digital_ethnography_analytics (metric_name, analysis_date desc);
create index analytics_date_idx      on public.digital_ethnography_analytics (analysis_date desc);
create index analytics_dimension_idx on public.digital_ethnography_analytics (dimension, dimension_value)
  where dimension is not null;

-- ----------------------------------------------------------------------------
-- Research hypothesis engine (spec §7 · feature F08)
--
-- The mockup's "Run Experiment" card. A hypothesis is a stated, falsifiable
-- claim; a run records the correlation the platform found for it, on data as of
-- a given date. Keeping runs append-only means a hypothesis cannot be quietly
-- re-tested until it passes.
-- ----------------------------------------------------------------------------
create table public.research_hypothesis (
  hypothesis_id uuid primary key default gen_random_uuid(),
  researcher_id uuid references public.researcher_master (researcher_id) on delete set null,
  statement     text not null,
  -- The two analytics series being correlated.
  metric_a      text not null,
  metric_b      text not null,
  lag_days      integer not null default 0,
  notes         text,

  created_at    timestamptz not null default now()
);

comment on table public.research_hypothesis is
  'A falsifiable claim about the corpus, expressed as a correlation between two analytics series at a given lag.';
comment on column public.research_hypothesis.lag_days is
  'Days metric_b is shifted against metric_a. Non-zero lag is how "grassroots language moves first" becomes testable.';

create table public.hypothesis_run (
  run_id        uuid primary key default gen_random_uuid(),
  hypothesis_id uuid not null
                  references public.research_hypothesis (hypothesis_id) on delete cascade,
  correlation   double precision not null check (correlation between -1 and 1),
  sample_size   integer not null check (sample_size >= 0),
  window_start  date not null,
  window_end    date not null,
  -- Two-tailed p-value for the correlation. Reported so a result can be judged,
  -- not just displayed.
  p_value       double precision check (p_value between 0 and 1),
  run_by        uuid references public.researcher_master (researcher_id) on delete set null,
  ran_at        timestamptz not null default now(),

  constraint hypothesis_run_window_ordered check (window_start <= window_end)
);

comment on table public.hypothesis_run is
  'Append-only log of every time a hypothesis was tested, and what came back. Never updated in place.';

create index hypothesis_run_hypothesis_idx on public.hypothesis_run (hypothesis_id, ran_at desc);

-- ----------------------------------------------------------------------------
-- The correction, stored alongside the raw result
--
-- Every run recorded a correlation and a p-value, and every panel that showed
-- them carried a footnote saying both were optimistic because the series are
-- autocorrelated. The footnote was true and useless: it told the reader the
-- number was untrustworthy without saying how much, so the number got read and
-- the footnote did not.
--
-- These columns replace it with an integer. `effective_n` is how many
-- independent observations the run was actually worth (Bartlett/Quenouille),
-- `corrected_p_value` is the p-value recomputed on that, and `verdict` is the
-- one sentence a reader can act on. The uncorrected pair is kept, because
-- hiding it would be its own dishonesty.
-- ----------------------------------------------------------------------------
alter table public.hypothesis_run
  add column effective_n       integer check (effective_n >= 0),
  add column corrected_p_value double precision check (corrected_p_value between 0 and 1),
  add column verdict           text,
  add column verdict_kind      text
    check (verdict_kind in ('unsupported', 'weak', 'worth-a-look', 'insufficient'));

comment on column public.hypothesis_run.effective_n is
  'Independent observations the paired series were worth after correcting for lag-1 autocorrelation. Always <= sample_size, usually far below it.';
comment on column public.hypothesis_run.corrected_p_value is
  'p-value on effective_n degrees of freedom. This is the one the verdict uses; p_value is retained as the uncorrected figure.';
comment on column public.hypothesis_run.verdict is
  'What the run supports, stated plainly. Derived from corrected_p_value and the coefficient — never asserts causation.';

-- ----------------------------------------------------------------------------
-- Research audit log (spec §"Ethical Controls" · provenance tracking)
-- ----------------------------------------------------------------------------
create table public.research_audit_log (
  audit_id      bigserial primary key,
  researcher_id uuid references public.researcher_master (researcher_id) on delete set null,
  action        text not null,
  entity_table  text not null,
  entity_id     text,
  detail        jsonb not null default '{}'::jsonb,
  occurred_at   timestamptz not null default now()
);

comment on table public.research_audit_log is
  'Who looked at what, and who signed off on what. Backs the Research Audit view and the provenance guarantee.';

create index research_audit_occurred_idx   on public.research_audit_log (occurred_at desc);
create index research_audit_researcher_idx on public.research_audit_log (researcher_id, occurred_at desc);
