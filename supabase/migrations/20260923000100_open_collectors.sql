-- ============================================================================
-- Open collectors: real sources that need no paid key.
--
-- Until now the only live path was Bright Data, and without a key the platform
-- replayed a synthetic corpus. Two collectors are added that read public
-- sources directly:
--
--   pib             Press Information Bureau releases (the state register)
--   reddit_archive  Reddit via the Arctic Shift archive (the public register)
--
-- `collection_cursor` records how far each source has been read — the last
-- PRID seen, the last post timestamp — so a poll collects what is new rather
-- than re-reading the same window and leaning on content-hash deduplication to
-- throw most of it away.
-- ============================================================================

alter table public.source_configuration
  drop constraint if exists source_configuration_api_type_check;

alter table public.source_configuration
  add constraint source_configuration_api_type_check
  check (api_type in ('scraper_api', 'web_unlocker', 'rss', 'public_api', 'pib', 'reddit_archive'));

alter table public.source_configuration
  add column if not exists collection_cursor jsonb not null default '{}'::jsonb;

comment on column public.source_configuration.collection_cursor is
  'Collector-specific read position, e.g. {"lastPrid": 2314173} or {"after": 1790177636}.';

-- Subreddit lists and similar per-source inputs live in discover_keywords for
-- reddit_archive, so no further column is needed.

-- ── Real sources ────────────────────────────────────────────────────────────
--
-- Registered here rather than in seed.sql so an existing database gains them
-- on upgrade. Active by default; the synthetic sources are paused, because a
-- dashboard mixing invented documents into real ones would report findings
-- about neither. `npm run sources -- synthetic` swaps them back for the
-- regression fixture.

insert into public.data_source_master
  (source_name, source_type, endpoint, language, region, reliability_score, status)
values
  ('PIB English Releases', 'government',      'https://www.pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3&reg=3', 'en', 'IN', 0.95, 'active'),
  ('Reddit India',         'social_media',    'https://arctic-shift.photon-reddit.com/api',                       'en', 'IN', 0.50, 'active'),
  ('Reddit Indian Cities', 'community_forum', 'https://arctic-shift.photon-reddit.com/api',                       'en', 'IN', 0.50, 'active'),
  ('The Hindu National',   'news_media',      'https://www.thehindu.com/news/national/feeder/default.rss',        'en', 'IN', 0.80, 'active')
on conflict (source_name) do nothing;

insert into public.source_configuration
  (source_id, api_type, collect_urls, discover_keywords, collection_frequency, data_format, limit_per_input, authentication_method)
select s.source_id, c.api_type, c.urls, c.keywords, c.frequency, c.format, c.lim, 'none'
from public.data_source_master s
join (values
  ('PIB English Releases', 'pib', array[]::text[], array[]::text[], 3600, 'html', 40),
  ('Reddit India', 'reddit_archive', array[]::text[], array['india', 'IndiaSpeaks', 'indianews'], 1800, 'json', 3),
  ('Reddit Indian Cities', 'reddit_archive', array[]::text[],
     array['bangalore', 'mumbai', 'delhi', 'hyderabad', 'chennai', 'pune', 'kolkata'], 1800, 'json', 1),
  ('The Hindu National', 'rss', array[]::text[], array[]::text[], 1800, 'json', 40)
) as c(name, api_type, urls, keywords, frequency, format, lim) on c.name = s.source_name
on conflict (source_id) do nothing;

update public.data_source_master
set status = 'paused'
where endpoint like '%.invalid%';

-- ── Drift against a noise floor ─────────────────────────────────────────────
--
-- shift_score alone has no scale: on real text a typical noun scores 0.74
-- between two random halves of the same week. Each detection now records the
-- term's own noise floor (same-period score at matched sample size) and the
-- excess over it, which is what a detection is flagged on.

alter table public.semantic_shift_analysis
  add column if not exists noise_floor  numeric(6,4),
  add column if not exists excess_score numeric(6,4);

comment on column public.semantic_shift_analysis.noise_floor is
  'Mean drift score between two halves of the same period, at the sample size of the cross-period comparison.';
comment on column public.semantic_shift_analysis.excess_score is
  'Cross-period score minus noise_floor. Detections are flagged on this, not on shift_score.';

create or replace view public.v_semantic_drift as
select
  s.shift_id,
  s.term,
  s.original_context,
  s.new_context,
  s.shift_score,
  s.detection_date,
  s.baseline_occurrences,
  s.current_occurrences,
  s.validated_at is not null as is_validated,
  r.name as validated_by_name,
  case
    when s.baseline_occurrences + s.current_occurrences < 30 then 'low'
    when s.baseline_occurrences + s.current_occurrences < 150 then 'moderate'
    else 'strong'
  end as evidence_strength,
  l.region,
  l.popularity_score,
  s.review_outcome,
  -- Appended: CREATE OR REPLACE VIEW may only add columns at the end.
  s.noise_floor,
  s.excess_score
from public.semantic_shift_analysis s
left join public.researcher_master r on r.researcher_id = s.validated_by
left join public.grassroot_lexicon_master l on l.term = s.term;

alter view public.v_semantic_drift set (security_invoker = on);
