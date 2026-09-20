-- ============================================================================
-- 08 · Module G — Semantic Shift Analysis
-- Spec tables 13–14: TBL_SEMANTIC_SHIFT_ANALYSIS, TBL_EMBEDDING_STORE
-- ============================================================================

-- Spec table 13 · TBL_SEMANTIC_SHIFT_ANALYSIS
create table public.semantic_shift_analysis (
  shift_id         uuid primary key default gen_random_uuid(),
  term             text not null,
  original_context text,            -- gloss of the earlier sense
  new_context      text,            -- gloss of the current sense
  shift_score      double precision not null default 0
                     check (shift_score between 0 and 2),
  detection_date   date not null default current_date,

  -- The two windows the comparison was made across. Without these the score is
  -- not interpretable: "drifted by 0.6" is meaningless without "between when and when".
  baseline_window_start date not null,
  baseline_window_end   date not null,
  current_window_start  date not null,
  current_window_end    date not null,

  -- Sample sizes. A dramatic score computed from nine occurrences is noise, and
  -- the dashboard greys those rows out rather than hiding the fact.
  baseline_occurrences integer not null default 0 check (baseline_occurrences >= 0),
  current_occurrences  integer not null default 0 check (current_occurrences >= 0),

  model_id         uuid references public.ai_model_master (model_id) on delete set null,

  -- Cleared by a researcher once they have read the underlying documents and
  -- agree the shift is real. The spec's "human validation" ethical control.
  validated_by     uuid,            -- FK added in the research migration
  validated_at     timestamptz,

  created_at       timestamptz not null default now(),

  constraint semantic_shift_windows_ordered
    check (baseline_window_start <= baseline_window_end
           and current_window_start <= current_window_end
           and baseline_window_end <= current_window_start),
  constraint semantic_shift_unique unique (term, detection_date)
);

comment on table public.semantic_shift_analysis is
  'Spec table 13 · Detected changes in word meaning, each pinned to the two time windows it was measured between.';
comment on column public.semantic_shift_analysis.shift_score is
  'Cosine distance between the term''s context vectors in the baseline and current windows, after Procrustes alignment.';
comment on column public.semantic_shift_analysis.validated_by is
  'Human sign-off. Unvalidated rows are shown as provisional — the platform never asserts a meaning change on its own authority.';

create index semantic_shift_score_idx on public.semantic_shift_analysis (shift_score desc, detection_date desc);
create index semantic_shift_term_idx  on public.semantic_shift_analysis (term, detection_date desc);
create index semantic_shift_pending_idx
  on public.semantic_shift_analysis (detection_date desc)
  where validated_at is null;

-- Spec table 14 · TBL_EMBEDDING_STORE
--
-- Dimension note: 256 is the width of the SVD-reduced PPMI space built by
-- src/lib/nlp/embeddings.ts. Changing the model means changing this number,
-- which is why model_name is stored alongside every vector.
create table public.embedding_store (
  embedding_id uuid primary key default gen_random_uuid(),
  content_id   uuid references public.digital_content_master (content_id) on delete cascade,

  -- Either a document embedding (content_id set) or a per-window term embedding
  -- (term + window_start set). The term vectors are what semantic drift compares.
  term         text,
  window_start date,

  vector_data  extensions.vector(256) not null,
  model_name   text not null,
  created_date timestamptz not null default now(),

  constraint embedding_store_target_check
    check ((content_id is not null and term is null)
        or (content_id is null and term is not null and window_start is not null)),

  -- Plain unique constraints rather than partial unique indexes, because
  -- ON CONFLICT can only target a constraint or a total index — a partial index
  -- needs its predicate restated at every call site, which the client library
  -- has no way to express.
  --
  -- Nullability does the partitioning instead. Under the default NULLS DISTINCT
  -- every document row (term null) is unique to the first constraint and every
  -- term row (content_id null) is unique to the second, so each constraint
  -- polices exactly the rows it is meant to.
  constraint embedding_store_term_window_unique unique (term, window_start, model_name),
  constraint embedding_store_content_unique unique (content_id, model_name)
);

comment on table public.embedding_store is
  'Spec table 14 · pgvector store holding both document vectors and per-window term vectors.';
comment on column public.embedding_store.window_start is
  'For term vectors: the start of the time window this vector characterises. Diachronic embeddings are per-window by construction.';

-- Approximate nearest-neighbour index for "terms that mean something similar".
-- Cosine distance, matching how the NLP layer compares vectors.
create index embedding_store_vector_idx
  on public.embedding_store
  using hnsw (vector_data extensions.vector_cosine_ops);
