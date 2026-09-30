-- ============================================================================
-- Table privileges for the `authenticated` role.
--
-- Supabase granted every role privileges on every public table by default and
-- left row-level security to decide what each could actually reach. Plain
-- PostgreSQL grants nothing, so without this a researcher's queries would fail
-- with "permission denied" before any policy was consulted. Granting here and
-- keeping RLS as the gate preserves the original design: the policies, not the
-- grants, are what say who may see what.
--
-- Functions are deliberately not granted wholesale. Several migrations revoke
-- execute on pipeline-only functions from `authenticated`, and a blanket grant
-- would silently undo them.
-- ============================================================================

grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant usage, select on sequences to authenticated;
