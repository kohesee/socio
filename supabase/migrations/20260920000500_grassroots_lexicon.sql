-- ============================================================================
-- 05 · Module D — Grassroots Lexicon
-- Spec tables 7–8: TBL_GRASSROOT_LEXICON_MASTER, TBL_LEXICON_EVOLUTION_HISTORY
-- ============================================================================

-- Spec table 7 · TBL_GRASSROOT_LEXICON_MASTER
create table public.grassroot_lexicon_master (
  lexicon_id          uuid primary key default gen_random_uuid(),
  term                text not null,                -- spec: "Word/Phrase"
  language            text not null default 'en',
  region              text,
  first_detected_date date not null default current_date,
  last_seen_date      date not null default current_date,
  popularity_score    double precision not null default 0 check (popularity_score >= 0),

  -- Raw occurrence count across the grassroots sub-corpus. popularity_score is
  -- the time-decayed, corpus-normalised version of this.
  occurrence_count    integer not null default 0 check (occurrence_count >= 0),

  -- Set once the term also appears with meaningful weight in state communication:
  -- the moment a grassroots coinage gets absorbed into official language.
  adopted_by_state_on date,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  -- NULLS NOT DISTINCT is essential here, not a refinement. `region` is null
  -- for every term that is not region-specific, which is most of them, and
  -- under the default NULLS DISTINCT two rows differing only by a null region
  -- count as different — so ON CONFLICT never fires and each pipeline run
  -- inserts the whole lexicon again.
  constraint grassroot_lexicon_term_unique unique nulls not distinct (term, language, region)
);

comment on table public.grassroot_lexicon_master is
  'Spec table 7 · Emerging public vocabulary. One row per term the public uses that official language does not.';
comment on column public.grassroot_lexicon_master.adopted_by_state_on is
  'Date the term crossed into state rhetoric. NULL for terms the institution has not (yet) taken up.';
comment on column public.grassroot_lexicon_master.popularity_score is
  'Time-decayed relative frequency. Recency-weighted so a term that spiked last year does not outrank one spiking now.';

create index grassroot_lexicon_popularity_idx on public.grassroot_lexicon_master (popularity_score desc);
create index grassroot_lexicon_region_idx     on public.grassroot_lexicon_master (region, popularity_score desc);
create index grassroot_lexicon_detected_idx   on public.grassroot_lexicon_master (first_detected_date desc);
create index grassroot_lexicon_term_trgm_idx  on public.grassroot_lexicon_master using gin (term extensions.gin_trgm_ops);

create trigger grassroot_lexicon_updated_at
  before update on public.grassroot_lexicon_master
  for each row execute function public.set_updated_at();

-- Spec table 8 · TBL_LEXICON_EVOLUTION_HISTORY
create table public.lexicon_evolution_history (
  evolution_id        uuid primary key default gen_random_uuid(),
  lexicon_id          uuid not null
                        references public.grassroot_lexicon_master (lexicon_id) on delete cascade,
  previous_meaning    text,
  current_meaning     text,
  semantic_shift_score double precision not null default 0
                        check (semantic_shift_score between 0 and 2),
  detection_date      date not null default current_date,

  -- The evidence behind the two "meaning" strings: the strongest collocates in
  -- each window. Without this the meanings are unfalsifiable assertions.
  previous_collocates text[] not null default '{}',
  current_collocates  text[] not null default '{}',

  created_at          timestamptz not null default now(),

  constraint lexicon_evolution_unique unique (lexicon_id, detection_date)
);

comment on table public.lexicon_evolution_history is
  'Spec table 8 · Append-only record of how a term''s meaning moved, window over window.';
comment on column public.lexicon_evolution_history.semantic_shift_score is
  'Cosine distance in [0,2] between the term''s aligned context vectors in the two windows.';
comment on column public.lexicon_evolution_history.previous_collocates is
  'Top PPMI collocates in the earlier window. These are the observable facts; "previous_meaning" is the human-readable gloss over them.';

create index lexicon_evolution_lexicon_idx on public.lexicon_evolution_history (lexicon_id, detection_date desc);
create index lexicon_evolution_score_idx   on public.lexicon_evolution_history (semantic_shift_score desc);
