-- ============================================================================
-- 03 · Module B — Digital Content
-- Spec tables 3–4: TBL_DIGITAL_CONTENT_MASTER, TBL_CONTENT_METADATA
-- ============================================================================

-- Spec table 3 · TBL_DIGITAL_CONTENT_MASTER
create table public.digital_content_master (
  content_id    uuid primary key default gen_random_uuid(),
  source_id     uuid not null
                  references public.data_source_master (source_id) on delete cascade,
  content_type  public.content_type not null,
  content_text  text not null check (length(content_text) > 0),
  author_type   public.author_type not null default 'unknown',
  publish_date  timestamptz not null,
  language      text not null default 'en',

  -- Provenance. The spec's ethical controls require that every derived claim can
  -- be walked back to the exact document it came from.
  source_url    text,
  -- Stable hash of (source_id, source_url, content_text) used to make repeated
  -- collection runs idempotent — re-scraping a page must not duplicate the corpus.
  content_hash  text not null,

  collected_at  timestamptz not null default now(),
  processed_at  timestamptz,

  constraint digital_content_master_hash_unique unique (content_hash)
);

comment on table public.digital_content_master is
  'Spec table 3 · The raw corpus. Every utterance the platform has ever ingested, verbatim.';
comment on column public.digital_content_master.content_hash is
  'Idempotency key. Collection is at-least-once, so the unique index here is what makes it effectively exactly-once.';
comment on column public.digital_content_master.processed_at is
  'NULL means the NLP pipeline has not consumed this row yet — this column is the work queue.';

-- The pipeline''s hot path: "give me the next N unprocessed documents, oldest first".
create index digital_content_unprocessed_idx
  on public.digital_content_master (publish_date)
  where processed_at is null;

create index digital_content_source_idx  on public.digital_content_master (source_id, publish_date desc);
create index digital_content_author_idx  on public.digital_content_master (author_type, publish_date desc);
create index digital_content_period_idx  on public.digital_content_master (publish_date desc);

-- Full-text search over the corpus, for the "Search narratives" box in the header.
create index digital_content_fts_idx
  on public.digital_content_master
  using gin (to_tsvector('english', content_text));

-- Spec table 4 · TBL_CONTENT_METADATA
create table public.content_metadata (
  metadata_id      uuid primary key default gen_random_uuid(),
  content_id       uuid not null
                     references public.digital_content_master (content_id) on delete cascade,
  location         text,
  topic            text,        -- source-declared topic/flair, distinct from the modelled topic
  author           text,        -- handle or department, never a private individual's legal name
  engagement_count integer not null default 0 check (engagement_count >= 0),
  raw_payload      jsonb not null default '{}'::jsonb,

  created_at       timestamptz not null default now(),

  constraint content_metadata_one_per_content unique (content_id)
);

comment on table public.content_metadata is
  'Spec table 4 · Side-channel signals about a document: where it came from, how far it travelled.';
comment on column public.content_metadata.raw_payload is
  'The untouched Bright Data record. Kept so a later schema change can re-derive fields without re-scraping.';

create index content_metadata_location_idx on public.content_metadata (location) where location is not null;
create index content_metadata_engagement_idx on public.content_metadata (engagement_count desc);
