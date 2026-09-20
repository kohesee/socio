-- ============================================================================
-- VIT-IND-13 · Live Digital Ethnography
-- 01 · Extensions, enums and shared helpers
-- ============================================================================

create extension if not exists "pgcrypto" with schema extensions;
create extension if not exists "vector"   with schema extensions;
create extension if not exists "pg_trgm"  with schema extensions;

-- ----------------------------------------------------------------------------
-- Enumerations
--
-- The spec models these columns as VARCHAR. We promote them to enums so the
-- database itself rejects the "Government/Media/Social" style typos that would
-- otherwise silently fracture every downstream aggregate.
-- ----------------------------------------------------------------------------

create type public.source_type as enum (
  'government',
  'news_media',
  'social_media',
  'community_forum'
);

create type public.source_status as enum ('active', 'paused', 'error', 'archived');

create type public.content_type as enum (
  'speech',
  'post',
  'article',
  'public_comment',
  'policy_document'
);

-- Who produced the text. This is the axis the whole platform pivots on:
-- `state` utterances form the official narrative, `grassroots` utterances form
-- the public lexicon, and the research question is the gap between them.
create type public.author_type as enum ('state', 'press', 'grassroots', 'unknown');

create type public.communication_type as enum (
  'policy_speech',
  'announcement',
  'press_release',
  'circular',
  'interview'
);

create type public.model_type as enum (
  'topic_model',
  'sentiment_model',
  'embedding_model',
  'semantic_shift_model',
  'entity_model'
);

create type public.entity_type as enum (
  'policy',
  'community',
  'region',
  'movement',
  'concept',
  'institution'
);

create type public.relationship_type as enum (
  'supports',
  'opposes',
  'related_to',
  'emerged_from',
  'responds_to'
);

create type public.stream_status as enum ('queued', 'running', 'succeeded', 'failed', 'skipped');

create type public.alert_severity as enum ('info', 'low', 'medium', 'high', 'critical');

create type public.alert_trigger as enum (
  'sentiment_swing',
  'emerging_terminology',
  'topic_explosion',
  'semantic_drift',
  'narrative_divergence',
  'source_failure'
);

-- ----------------------------------------------------------------------------
-- Shared helpers
-- ----------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

comment on function public.set_updated_at is
  'Trigger function: stamps updated_at on every UPDATE.';
