-- ============================================================================
-- Platform: what the schema needs from the database before any table exists.
--
-- The project ran on Supabase, which supplied three things implicitly: an
-- accounts table (auth.users), a function naming the signed-in user
-- (auth.uid()), and a set of roles the row-level-security policies are
-- written against (anon, authenticated, service_role). On plain PostgreSQL
-- this migration supplies them, so the 33 policies in the RLS migration apply
-- unchanged and still mean what they say.
--
-- How a request is attributed. The web application connects as the owner and,
-- for every query made on a researcher's behalf, runs it in a transaction that
-- does `set local role authenticated` and sets `app.user_id` to the signed-in
-- account. auth.uid() reads that setting, so a policy saying
-- `auth_user_id = auth.uid()` sees exactly the caller. The pipeline worker runs
-- as the owner and, as owner, is not subject to RLS — the same position the
-- service_role key held before.
--
-- Sorted first by filename, so it runs before everything else.
-- ============================================================================

create schema if not exists extensions;
create schema if not exists auth;

-- Extensions live in their own schema, as they did before, so the existing
-- `extensions.vector(256)` and `extensions.gin_trgm_ops` references resolve.
create extension if not exists "pgcrypto" with schema extensions;
create extension if not exists "vector"   with schema extensions;
create extension if not exists "pg_trgm"  with schema extensions;

do $$
begin
  execute format('alter database %I set search_path to "$user", public, extensions', current_database());
end
$$;
set search_path to "$user", public, extensions;

-- ── Roles the policies are written against ──────────────────────────────────
--
-- NOLOGIN: nothing connects as these. The web application assumes
-- `authenticated` for the duration of a transaction; `anon` exists so that
-- revoking from it (as several migrations do) is meaningful rather than an
-- error; `service_role` keeps its grants on pipeline-only functions.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

-- The connecting role must be able to become `authenticated`.
do $$
begin
  execute format('grant authenticated to %I', current_user);
end
$$;

grant usage on schema public, extensions to anon, authenticated, service_role;
grant usage on schema auth to authenticated, service_role;

-- ── Accounts ────────────────────────────────────────────────────────────────
--
-- Passwords are stored as scrypt hashes (`scrypt$N$r$p$salt$hash`, produced by
-- src/lib/auth/password.ts), never in a recoverable form.
-- raw_user_meta_data keeps its Supabase name because the self-registration
-- trigger reads the researcher's name and institution from it.

create table if not exists auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text not null,
  encrypted_password  text not null,
  raw_user_meta_data  jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  last_sign_in_at     timestamptz
);

create unique index if not exists auth_users_email_idx on auth.users (lower(email));

-- ── Sessions ────────────────────────────────────────────────────────────────
--
-- The browser holds a random token; only its SHA-256 is stored, so a copy of
-- this table does not let anyone sign in. Expired rows are deleted on sign-in.

create table if not exists auth.sessions (
  token_hash  text primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

create index if not exists auth_sessions_user_idx on auth.sessions (user_id);

-- ── Who is asking ───────────────────────────────────────────────────────────

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

comment on function auth.uid() is
  'The account the current transaction acts for, from the app.user_id setting the web application sets per request. Null outside such a transaction.';

grant execute on function auth.uid() to anon, authenticated, service_role;
