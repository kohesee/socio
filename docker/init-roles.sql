-- Roles and grants PostgREST and GoTrue expect to already exist.
--
-- The hosted product and the Supabase CLI both provision these before anything
-- else runs. Self-hosting from the plain postgres image does not, so they are
-- created here — without them PostgREST cannot switch into `anon` for an
-- unauthenticated request and every query fails with a role-does-not-exist
-- error that reads nothing like its cause.
--
-- These roles are the foundation the entire security model stands on. Row-level
-- security policies are written in terms of them, so a missing grant here does
-- not fail loudly, it fails open.

create role anon nologin noinherit;
create role authenticated nologin noinherit;

-- BYPASSRLS is the point of service_role: the worker holds this key and must be
-- able to write analysis rows that no policy grants a human. It is also why the
-- key never reaches the browser — src/lib/supabase/admin.ts throws if it finds
-- itself in one.
create role service_role nologin noinherit bypassrls;

-- The role PostgREST connects as. It has no privileges of its own; it switches
-- into one of the three above based on the JWT.
create role authenticator noinherit login password 'postgres';
grant anon, authenticated, service_role to authenticator;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on functions to anon, authenticated, service_role;

-- GoTrue owns this schema and migrates its own tables into it on first start.
create schema if not exists auth authorization postgres;
grant usage on schema auth to anon, authenticated, service_role;

-- Supabase installs extensions into a dedicated schema rather than public, and
-- the migrations say so (`with schema extensions`). The hosted image creates it;
-- the plain Postgres image does not, so the first migration fails on a fresh
-- volume with "schema extensions does not exist".
create schema if not exists extensions authorization postgres;
grant usage on schema extensions to anon, authenticated, service_role;

create extension if not exists "pgcrypto"  with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists "vector"    with schema extensions;

-- Functions in `extensions` have to be reachable unqualified, because the
-- migrations call gen_random_uuid() and similar without a prefix.
alter database postgres set search_path to "$user", public, extensions;

-- The publication Realtime subscribes to.
--
-- The migrations add tables to it so the live console can stream pipeline
-- activity. The hosted stack ships it; here it has to be created, empty, before
-- anything tries to ALTER it — a missing publication fails the migration rather
-- than degrading the feature.
create publication supabase_realtime;

-- Realtime's own schema and the superuser role it connects as.
--
-- It migrates its tables into _realtime on first start, and it reads the
-- write-ahead log, which needs REPLICATION. Without the role it restarts in a
-- loop with an authentication error that says nothing about replication.
create role supabase_admin login password 'postgres' superuser createdb createrole replication bypassrls;
create schema if not exists _realtime authorization supabase_admin;
grant all on schema _realtime to supabase_admin;
