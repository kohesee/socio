-- ============================================================================
-- Seed data
--
-- Applied automatically by `supabase db reset`. Registers the sources the
-- platform observes and the research team, so a fresh database is immediately
-- runnable.
--
-- The five sources below correspond one-for-one to the files the corpus
-- generator writes into data/corpus/. The collection stage resolves a source to
-- its file by slugifying source_name, so renaming a source here without
-- renaming its file will silently collect nothing.
--
-- These are `.invalid` endpoints — a reserved TLD that can never resolve. They
-- are seeded *paused*: the real sources (PIB and Reddit, registered by the
-- open-collectors migration) are what the platform observes by default. The
-- synthetic ones are kept as a regression fixture with known planted findings;
-- `npm run sources -- synthetic` switches to them.
-- ============================================================================

-- ── Sources ─────────────────────────────────────────────────────────────────

insert into public.data_source_master
  (source_name, source_type, endpoint, language, region, reliability_score, status)
values
  ('Ministry of Rural Development',   'government',      'https://example-gov.invalid/rural/releases',    'en', 'IN-KA', 0.95, 'paused'),
  ('Department of Digital Services',  'government',      'https://example-gov.invalid/digital/releases',  'en', 'IN-KA', 0.95, 'paused'),
  ('National Press Service',          'news_media',      'https://example-press.invalid/feed',            'en', 'IN',    0.75, 'paused'),
  ('Citizen Community Forum',         'community_forum', 'https://example-forum.invalid/c/civic',         'en', 'IN-KA', 0.55, 'paused'),
  ('Public Social Feed',              'social_media',    'https://example-social.invalid/search',         'en', 'IN-KA', 0.45, 'paused')
on conflict (source_name) do nothing;

-- ── Collection configuration ────────────────────────────────────────────────
--
-- api_type reflects how each source would genuinely be collected in production:
-- government portals have no Bright Data dataset and need Web Unlocker; forums
-- and social feeds have dedicated Scraper API datasets.

insert into public.source_configuration
  (source_id, api_type, dataset_id, collect_urls, discover_keywords,
   collection_frequency, data_format, limit_per_input, is_enabled)
select
  s.source_id,
  'web_unlocker',
  null,
  array[s.endpoint],
  '{}'::text[],
  3600,
  'html',
  25,
  true
from public.data_source_master s
where s.source_type = 'government'
on conflict (source_id) do nothing;

insert into public.source_configuration
  (source_id, api_type, dataset_id, collect_urls, discover_keywords,
   collection_frequency, data_format, limit_per_input, is_enabled)
select
  s.source_id,
  'scraper_api',
  -- Documented public Reddit posts dataset. Overridable via
  -- BRIGHTDATA_DATASET_REDDIT_POSTS; see lib/brightdata/datasets.ts.
  'gd_lvz8ah06191smkebj4',
  '{}'::text[],
  array['water supply', 'road repair', 'digital portal', 'housing allotment', 'wages delayed'],
  1800,
  'json',
  50,
  true
from public.data_source_master s
where s.source_type in ('community_forum', 'social_media')
on conflict (source_id) do nothing;

insert into public.source_configuration
  (source_id, api_type, dataset_id, collect_urls, discover_keywords,
   collection_frequency, data_format, limit_per_input, is_enabled)
select
  s.source_id,
  'rss',
  null,
  array[s.endpoint],
  '{}'::text[],
  1800,
  'json',
  40,
  true
from public.data_source_master s
where s.source_type = 'news_media'
on conflict (source_id) do nothing;

-- ── Research team ───────────────────────────────────────────────────────────
--
-- auth_user_id is left null. It is populated when a researcher signs in for the
-- first time and their account is linked by email — see docs/SETUP.md. Until
-- then these rows exist so validation and audit history has something to point
-- at without inventing a user.

insert into public.researcher_master (name, institution, research_area, email, role)
values
  ('Platform Administrator', 'VIT', 'Digital anthropology', 'admin@vit.example', 'admin'),
  ('Lead Researcher',        'VIT', 'Computational sociolinguistics', 'researcher@vit.example', 'researcher')
on conflict (email) do nothing;

-- ── Research hypotheses ─────────────────────────────────────────────────────
--
-- The spec's hypothesis engine (feature F08). Each is a falsifiable claim the
-- platform can test against its own metric series; none carries a stored
-- result, because a result is something a run produces, not something a seed
-- asserts.

insert into public.research_hypothesis (researcher_id, statement, metric_a, metric_b, lag_days, notes)
select
  r.researcher_id,
  h.statement,
  h.metric_a,
  h.metric_b,
  h.lag_days,
  h.notes
from public.researcher_master r
cross join (values
  (
    'Grassroots vocabulary diversifies before official vocabulary does, following a public event.',
    'lexical_diversity_grassroots',
    'lexical_diversity_state',
    7,
    'Tests the spec''s central claim that grassroots lexicons adapt faster than institutional rhetoric. A positive correlation at positive lag supports it; at zero or negative lag it does not.'
  ),
  (
    'A widening narrative gap coincides with falling public sentiment.',
    'narrative_gap_score',
    'sentiment_grassroots',
    0,
    'Expect a negative coefficient if the two move together. Note that both series are computed from the same corpus, so this is association within one measurement, not two independent observations.'
  ),
  (
    'Periods of higher corpus volume produce more new topics.',
    'corpus_volume',
    'topic_emergence_rate',
    0,
    'Largely a methodological control: a strong positive result here suggests topic emergence is tracking collection volume rather than genuine discursive change.'
  )
) as h(statement, metric_a, metric_b, lag_days, notes)
where r.email = 'researcher@vit.example'
on conflict do nothing;
