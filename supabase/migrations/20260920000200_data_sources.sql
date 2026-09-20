-- ============================================================================
-- 02 · Module A — Data Source Management
-- Spec tables 1–2: TBL_DATA_SOURCE_MASTER, TBL_SOURCE_CONFIGURATION
-- ============================================================================

-- Spec table 1 · TBL_DATA_SOURCE_MASTER
create table public.data_source_master (
  source_id         uuid primary key default gen_random_uuid(),
  source_name       text not null,
  source_type       public.source_type not null,
  endpoint          text not null,                       -- spec: "URL/API"
  language          text not null default 'en',          -- ISO-639-1
  region            text,                                -- ISO-3166-2 where known
  reliability_score double precision not null default 0.5
                      check (reliability_score between 0 and 1),
  status            public.source_status not null default 'active',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint data_source_master_name_unique unique (source_name)
);

comment on table public.data_source_master is
  'Spec table 1 · Registry of every digital source the platform observes.';
comment on column public.data_source_master.reliability_score is
  'Analyst-assigned trust weight in [0,1]. Feeds the confidence of every metric derived from this source.';

create index data_source_master_type_idx   on public.data_source_master (source_type) where status = 'active';
create index data_source_master_status_idx on public.data_source_master (status);

create trigger data_source_master_updated_at
  before update on public.data_source_master
  for each row execute function public.set_updated_at();

-- Spec table 2 · TBL_SOURCE_CONFIGURATION
create table public.source_configuration (
  configuration_id       uuid primary key default gen_random_uuid(),
  source_id              uuid not null
                           references public.data_source_master (source_id) on delete cascade,

  -- Which Bright Data surface collects this source.
  --   scraper_api  → POST /datasets/v3/trigger with a dataset_id
  --   web_unlocker → POST /request with a zone, for sites with no dataset
  --   rss / public_api → plain HTTP, no Bright Data credit spent
  api_type               text not null default 'web_unlocker'
                           check (api_type in ('scraper_api', 'web_unlocker', 'rss', 'public_api')),

  -- Bright Data Scraper API dataset identifier (gd_...), when api_type is scraper_api.
  dataset_id             text,
  -- Bright Data Web Unlocker zone, when api_type is web_unlocker.
  unlocker_zone          text,

  -- Discovery inputs: either explicit URLs to collect, or keywords to discover by.
  collect_urls           text[] not null default '{}',
  discover_keywords      text[] not null default '{}',

  collection_frequency   integer not null default 3600
                           check (collection_frequency >= 60),  -- seconds between polls
  data_format            text not null default 'json'
                           check (data_format in ('json', 'ndjson', 'csv', 'html')),
  authentication_method  text not null default 'bearer_token',
  limit_per_input        integer not null default 20 check (limit_per_input > 0),

  is_enabled             boolean not null default true,
  last_collected_at      timestamptz,
  next_due_at            timestamptz not null default now(),

  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  constraint source_configuration_one_per_source unique (source_id),
  -- A scraper_api config is useless without the dataset it points at.
  constraint source_configuration_dataset_required
    check (api_type <> 'scraper_api' or dataset_id is not null)
);

comment on table public.source_configuration is
  'Spec table 2 · Per-source collection policy: which Bright Data surface to use, how often, and with what inputs.';
comment on column public.source_configuration.next_due_at is
  'Scheduler cursor. The worker claims configs where next_due_at <= now(), then pushes it forward by collection_frequency.';

create index source_configuration_due_idx
  on public.source_configuration (next_due_at)
  where is_enabled;

create trigger source_configuration_updated_at
  before update on public.source_configuration
  for each row execute function public.set_updated_at();
