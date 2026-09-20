-- ============================================================================
-- 06 · Module E — NLP Processing
-- Spec tables 9–10: TBL_AI_MODEL_MASTER, TBL_NLP_PROCESSING_RESULT
-- ============================================================================

-- Spec table 9 · TBL_AI_MODEL_MASTER
create table public.ai_model_master (
  model_id    uuid primary key default gen_random_uuid(),
  model_name  text not null,
  model_type  public.model_type not null,
  algorithm   text not null,
  framework   text not null,
  version     text not null,

  -- Hyper-parameters the model was registered with. Pinned per version so a
  -- result row can always be reproduced from the model that produced it.
  parameters  jsonb not null default '{}'::jsonb,
  is_active   boolean not null default true,

  created_at  timestamptz not null default now(),

  constraint ai_model_name_version_unique unique (model_name, version)
);

comment on table public.ai_model_master is
  'Spec table 9 · Model registry. Every analytical row in this database names the model version that produced it.';

-- At most one active model per type, so the pipeline never has to guess which
-- sentiment model "the" sentiment model is.
create unique index ai_model_one_active_per_type
  on public.ai_model_master (model_type)
  where is_active;

-- Spec table 10 · TBL_NLP_PROCESSING_RESULT
create table public.nlp_processing_result (
  nlp_result_id      uuid primary key default gen_random_uuid(),
  content_id         uuid not null
                       references public.digital_content_master (content_id) on delete cascade,
  model_id           uuid not null
                       references public.ai_model_master (model_id) on delete restrict,

  extracted_entities jsonb not null default '[]'::jsonb,
  sentiment_score    double precision check (sentiment_score between -1 and 1),
  topic_id           uuid,   -- FK added in the topic migration, which runs after this one
  topic_confidence   double precision check (topic_confidence between 0 and 1),

  -- Token-level products of the pipeline, kept for auditability.
  token_count        integer not null default 0,
  keywords           text[] not null default '{}',

  processing_date    timestamptz not null default now(),

  constraint nlp_result_content_model_unique unique (content_id, model_id)
);

comment on table public.nlp_processing_result is
  'Spec table 10 · One row per (document, model) pair. The join between raw corpus and everything derived from it.';
comment on column public.nlp_processing_result.extracted_entities is
  'Array of {text, type, offset} objects. Feeds the cultural knowledge graph.';

create index nlp_result_content_idx   on public.nlp_processing_result (content_id);
create index nlp_result_topic_idx     on public.nlp_processing_result (topic_id) where topic_id is not null;
create index nlp_result_sentiment_idx on public.nlp_processing_result (sentiment_score);
create index nlp_result_date_idx      on public.nlp_processing_result (processing_date desc);
create index nlp_result_entities_idx  on public.nlp_processing_result using gin (extracted_entities);
