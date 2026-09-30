-- ============================================================================
-- The research study's results, for the dashboard.
--
-- `npm run study` (pipeline/study.py) measures, for the words both registers
-- use, whether the state and the public use them the same way, whether either
-- side leads the other's changes in usage, and what happens to the gap when the
-- state takes a word up. See docs/RESEARCH.md.
--
-- A study is a batch computation over a corpus snapshot, not a pipeline stage,
-- so each run is published whole: one row per run, one row per word. The
-- dashboard shows the most recent run; earlier ones stay for comparison.
-- ============================================================================

create table public.convergence_study_run (
  run_id            uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  label             text not null,
  corpus            jsonb not null,
  method            jsonb not null,
  direction_test    jsonb not null,
  takeups           jsonb,
  ablation          jsonb not null,
  word_count        integer not null,
  significant_count integer not null
);

comment on table public.convergence_study_run is
  'One run of the research study (pipeline/study.py): corpus, method, the direction test, take-ups and the erasure ablation.';

create table public.convergence_study_word (
  run_id             uuid not null references public.convergence_study_run (run_id) on delete cascade,
  term               text not null,
  usage_type_count   integer not null,
  gap                double precision,
  gap_excess         double precision,
  q_gap              double precision,
  weeks              integer not null,
  weeks_significant  integer not null,
  state_occurrences  integer not null,
  public_occurrences integer not null,
  code_mixed_share   double precision,
  direction          double precision,
  appropriation      jsonb,
  usage_types        jsonb not null,
  primary key (run_id, term)
);

comment on table public.convergence_study_word is
  'Per word: the calibrated state–public gap in usage-type distribution (bits, observed minus permutation null), its FDR q-value, and the usage types with examples.';
comment on column public.convergence_study_word.gap_excess is
  'Jensen–Shannon divergence between the registers'' usage-type distributions minus its permutation-null mean, in bits.';

create index convergence_study_word_gap_idx
  on public.convergence_study_word (run_id, gap_excess desc);

alter table public.convergence_study_run  enable row level security;
alter table public.convergence_study_word enable row level security;

create policy convergence_study_run_read on public.convergence_study_run
  for select to authenticated using (public.is_researcher());
create policy convergence_study_word_read on public.convergence_study_word
  for select to authenticated using (public.is_researcher());
