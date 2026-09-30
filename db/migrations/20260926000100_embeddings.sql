-- ============================================================================
-- Contextual embeddings replace TF-IDF.
--
-- Every analysed document gets a 1024-dimensional multilingual-e5-large
-- embedding, computed once and stored here, so the topic model reads vectors
-- rather than re-encoding each document for every sliding window containing
-- it — and so the Python service can read them straight from the table instead
-- of the worker shipping tens of megabytes of floats per window over HTTP.
-- ============================================================================

alter table public.digital_content_master
  add column if not exists embedding extensions.vector(1024);

comment on column public.digital_content_master.embedding is
  'multilingual-e5-large passage embedding (L2-normalised), written by the NLP stage.';

-- No ANN index: nothing searches documents by similarity yet, and an HNSW
-- index over the corpus would be maintained on every write for no reader.

-- A topic is now a direction in embedding space. The centroid is what the next
-- window's fit is anchored to, the way the NMF topic-term row used to be.
alter table public.topic_master
  add column if not exists centroid extensions.vector(1024);

comment on column public.topic_master.centroid is
  'Topic centroid in raw embedding space; the prior for the next window (see pipeline/topics.py).';

-- Topics the NMF model found have no centroid and cannot be continued by the
-- embedding model: a row owned by one would be "continued" by whatever formed
-- there. They are retired, keeping their history, and free their rows.
update public.topic_master
   set retired_at = current_date, model_row = null
 where retired_at is null;

-- ── LLM cache ───────────────────────────────────────────────────────────────
--
-- Gemma is asked to name usage types the statistics cannot name confidently.
-- Replies are cached by a hash of model and prompt, so a rerun costs nothing.

create table if not exists public.llm_judgement (
  prompt_hash text primary key,
  model       text not null,
  purpose     text not null,
  subject     text,
  response    jsonb not null,
  created_at  timestamptz not null default now()
);

alter table public.llm_judgement enable row level security;

create policy llm_judgement_read on public.llm_judgement
  for select to authenticated using (public.is_researcher());

comment on table public.llm_judgement is
  'Cached LLM replies (usage-type labels). Labels only; no measurement is ever decided by an LLM.';
