-- ============================================================================
-- 04 · Module C — State Rhetoric Analysis
-- Spec tables 5–6: TBL_STATE_COMMUNICATION_MASTER, TBL_STATE_RHETORIC_PATTERN
-- ============================================================================

-- Spec table 5 · TBL_STATE_COMMUNICATION_MASTER
create table public.state_communication_master (
  communication_id      uuid primary key default gen_random_uuid(),
  content_id            uuid not null
                          references public.digital_content_master (content_id) on delete cascade,
  government_department text not null,
  policy_area           text not null,
  communication_date    date not null,
  communication_type    public.communication_type not null,

  created_at            timestamptz not null default now(),

  constraint state_communication_one_per_content unique (content_id)
);

comment on table public.state_communication_master is
  'Spec table 5 · The official-narrative half of the corpus, enriched with the institution that issued it.';

create index state_communication_dept_idx   on public.state_communication_master (government_department, communication_date desc);
create index state_communication_policy_idx on public.state_communication_master (policy_area, communication_date desc);
create index state_communication_date_idx   on public.state_communication_master (communication_date desc);

-- Spec table 6 · TBL_STATE_RHETORIC_PATTERN
create table public.state_rhetoric_pattern (
  pattern_id       uuid primary key default gen_random_uuid(),
  communication_id uuid not null
                     references public.state_communication_master (communication_id) on delete cascade,
  keyword          text not null,
  theme            text,
  sentiment        double precision not null default 0
                     check (sentiment between -1 and 1),
  frequency        integer not null default 1 check (frequency > 0),
  -- TF-IDF weight of this keyword within the official-narrative sub-corpus. This
  -- is what makes a term "characteristic of state rhetoric" rather than merely common.
  tfidf_weight     double precision not null default 0,

  created_at       timestamptz not null default now(),

  constraint state_rhetoric_pattern_unique unique (communication_id, keyword)
);

comment on table public.state_rhetoric_pattern is
  'Spec table 6 · Extracted vocabulary of official communication — the term side of the state/grassroots comparison.';
comment on column public.state_rhetoric_pattern.tfidf_weight is
  'Distinctiveness, not raw count. A word can be frequent in every register and still carry zero weight here.';

create index state_rhetoric_keyword_idx on public.state_rhetoric_pattern (keyword);
create index state_rhetoric_weight_idx  on public.state_rhetoric_pattern (tfidf_weight desc);
create index state_rhetoric_theme_idx   on public.state_rhetoric_pattern (theme) where theme is not null;
