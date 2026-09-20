-- ============================================================================
-- 13 · Row Level Security
--
-- Posture: the analytical layer is readable by any authenticated researcher;
-- nothing is writable through the Data API. All writes go through the ingestion
-- worker, which holds the service role key and bypasses RLS by design.
--
-- The anon role gets nothing. A dashboard visitor must sign in — this corpus
-- contains political speech, and an unauthenticated read path would be a
-- standing invitation to scrape it back out.
-- ============================================================================

alter table public.data_source_master            enable row level security;
alter table public.source_configuration          enable row level security;
alter table public.digital_content_master        enable row level security;
alter table public.content_metadata              enable row level security;
alter table public.state_communication_master    enable row level security;
alter table public.state_rhetoric_pattern        enable row level security;
alter table public.grassroot_lexicon_master      enable row level security;
alter table public.lexicon_evolution_history     enable row level security;
alter table public.ai_model_master               enable row level security;
alter table public.nlp_processing_result         enable row level security;
alter table public.topic_master                  enable row level security;
alter table public.topic_evolution_timeline      enable row level security;
alter table public.semantic_shift_analysis       enable row level security;
alter table public.embedding_store               enable row level security;
alter table public.cultural_knowledge_node       enable row level security;
alter table public.knowledge_relationship        enable row level security;
alter table public.stream_processing_log         enable row level security;
alter table public.real_time_alert               enable row level security;
alter table public.ingestion_queue               enable row level security;
alter table public.researcher_master             enable row level security;
alter table public.digital_ethnography_analytics enable row level security;
alter table public.research_hypothesis           enable row level security;
alter table public.hypothesis_run                enable row level security;
alter table public.research_audit_log            enable row level security;
alter table public.topic_register_vocabulary    enable row level security;
alter table public.topic_register_contrast      enable row level security;

-- ----------------------------------------------------------------------------
-- Helper: is the caller a registered, active researcher?
--
-- SECURITY DEFINER so the lookup against researcher_master is not itself subject
-- to the policy that calls it — otherwise every policy recurses.
-- search_path is pinned to defeat search_path hijacking.
-- ----------------------------------------------------------------------------
create or replace function public.current_researcher_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select researcher_id
  from public.researcher_master
  where auth_user_id = auth.uid()
    and is_active
  limit 1;
$$;

comment on function public.current_researcher_id is
  'Maps the signed-in auth user to their researcher row, or NULL if they are not a registered researcher.';

create or replace function public.is_researcher()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.researcher_master
    where auth_user_id = auth.uid() and is_active
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.researcher_master
    where auth_user_id = auth.uid() and is_active and role = 'admin'
  );
$$;

-- The caller's institution.
--
-- SECURITY DEFINER for the same reason as the helpers above, and here it is not
-- merely an optimisation: the researcher_master SELECT policy needs to know the
-- caller's institution, and reading researcher_master directly inside that
-- policy makes it invoke itself. Postgres detects the loop and every query
-- against the table — including the joins behind v_semantic_drift — fails with
-- "infinite recursion detected in policy". Routing the lookup through a
-- definer function breaks the cycle, because the function body is not itself
-- subject to the policy.
create or replace function public.current_researcher_institution()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select institution
  from public.researcher_master
  where auth_user_id = auth.uid()
    and is_active
  limit 1;
$$;

comment on function public.current_researcher_institution is
  'The signed-in researcher''s institution. SECURITY DEFINER so the researcher_master policy can call it without recursing into itself.';

-- ----------------------------------------------------------------------------
-- Read policies · every analytical table, registered researchers only
-- ----------------------------------------------------------------------------
do $$
declare
  t text;
  readable text[] := array[
    'data_source_master', 'source_configuration', 'digital_content_master',
    'content_metadata', 'state_communication_master', 'state_rhetoric_pattern',
    'grassroot_lexicon_master', 'lexicon_evolution_history', 'ai_model_master',
    'nlp_processing_result', 'topic_master', 'topic_evolution_timeline',
    'semantic_shift_analysis', 'embedding_store', 'cultural_knowledge_node',
    'knowledge_relationship', 'stream_processing_log', 'real_time_alert',
    'digital_ethnography_analytics', 'research_hypothesis', 'hypothesis_run',
    'topic_register_vocabulary', 'topic_register_contrast'
  ];
begin
  foreach t in array readable loop
    execute format($f$
      create policy %I on public.%I
        for select to authenticated
        using (public.is_researcher());
    $f$, t || '_read', t);
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- Write policies · the narrow set of things a human is allowed to change
-- ----------------------------------------------------------------------------

-- A researcher sees their own row, and every researcher in their institution.
-- The institution comes from a SECURITY DEFINER helper rather than a subquery
-- against this same table — see current_researcher_institution().
create policy researcher_master_read on public.researcher_master
  for select to authenticated
  using (
    auth_user_id = auth.uid()
    or institution = public.current_researcher_institution()
  );

create policy researcher_master_self_update on public.researcher_master
  for update to authenticated
  using (auth_user_id = auth.uid())
  with check (auth_user_id = auth.uid());

-- Validating a semantic shift is the core human-in-the-loop action. A researcher
-- may only stamp their *own* researcher_id, and may not edit the score itself —
-- the WITH CHECK below constrains the new row, and the model-written columns are
-- protected by the fact that no UPDATE policy grants them.
--
-- The `validated_by is null` arm is what permits *withdrawing* a validation.
-- Without it the check reads `null = <uuid>`, which evaluates to null rather
-- than true, so Postgres rejects the update and a researcher can sign off on a
-- finding but never take it back. The USING clause below restricts withdrawal to
-- rows the caller signed themselves.
create policy semantic_shift_validate on public.semantic_shift_analysis
  for update to authenticated
  using (
    public.is_researcher()
    and (
      -- Claiming an unvalidated row, or re-attesting your own.
      validated_by is null
      or validated_by = public.current_researcher_id()
    )
  )
  with check (
    validated_by = public.current_researcher_id()
    or validated_by is null
  );

-- Acknowledging an alert.
-- Same shape as the validation policy: the null arm permits un-acknowledging.
create policy alert_acknowledge on public.real_time_alert
  for update to authenticated
  using (
    public.is_researcher()
    and (acknowledged_by is null or acknowledged_by = public.current_researcher_id())
  )
  with check (
    acknowledged_by = public.current_researcher_id()
    or acknowledged_by is null
  );

-- Researchers author hypotheses and run them.
create policy hypothesis_insert on public.research_hypothesis
  for insert to authenticated
  with check (researcher_id = public.current_researcher_id());

create policy hypothesis_update_own on public.research_hypothesis
  for update to authenticated
  using (researcher_id = public.current_researcher_id())
  with check (researcher_id = public.current_researcher_id());

create policy hypothesis_delete_own on public.research_hypothesis
  for delete to authenticated
  using (researcher_id = public.current_researcher_id());

create policy hypothesis_run_insert on public.hypothesis_run
  for insert to authenticated
  with check (run_by = public.current_researcher_id());

-- Source configuration is an admin concern: it spends Bright Data credit.
create policy source_config_admin_write on public.source_configuration
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy source_master_admin_write on public.data_source_master
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ----------------------------------------------------------------------------
-- Audit log · append-only, and a researcher can only read their own trail
-- unless they are an admin.
-- ----------------------------------------------------------------------------
create policy audit_log_read on public.research_audit_log
  for select to authenticated
  using (
    public.is_admin()
    or researcher_id = public.current_researcher_id()
  );

create policy audit_log_append on public.research_audit_log
  for insert to authenticated
  with check (researcher_id = public.current_researcher_id());

-- ----------------------------------------------------------------------------
-- The ingestion queue is machine-only. No policy is created for it, so with RLS
-- enabled every Data API role is denied and only the service role can touch it.
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- Views inherit the RLS of their base tables only when they run as the invoker.
-- Postgres 15+ supports this directly; it is what keeps v_* from becoming a
-- back door around the policies above.
-- ----------------------------------------------------------------------------
alter view public.v_dashboard_kpi        set (security_invoker = on);
alter view public.v_topic_evolution      set (security_invoker = on);
alter view public.v_semantic_drift       set (security_invoker = on);
alter view public.v_live_stream          set (security_invoker = on);
alter view public.v_knowledge_graph_edges set (security_invoker = on);

-- ----------------------------------------------------------------------------
-- Function exposure. The analytical functions are stable and read-only, but they
-- must not become a way to read past RLS, so they run as invoker (the default
-- for functions without SECURITY DEFINER) and are granted only to authenticated.
-- ----------------------------------------------------------------------------
revoke all on function public.current_researcher_institution() from public, anon;
grant execute on function public.current_researcher_institution() to authenticated;

revoke all on function public.narrative_gap_terms(date, date, integer, integer) from public, anon;
revoke all on function public.search_corpus(text, integer) from public, anon;
revoke all on function public.knowledge_graph_neighbourhood(uuid, integer, double precision) from public, anon;

grant execute on function public.narrative_gap_terms(date, date, integer, integer) to authenticated;
grant execute on function public.search_corpus(text, integer) to authenticated;
grant execute on function public.knowledge_graph_neighbourhood(uuid, integer, double precision) to authenticated;

-- Queue functions are service-role only.
revoke all on function public.dequeue_ingestion_batch(text, integer, integer) from public, anon, authenticated;
revoke all on function public.complete_ingestion_message(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.dequeue_ingestion_batch(text, integer, integer) to service_role;
grant execute on function public.complete_ingestion_message(bigint, boolean, text) to service_role;

-- ----------------------------------------------------------------------------
-- Structural guard: no table may carry policies without RLS enabled
--
-- A policy on a table whose RLS is switched off does nothing at all. The table
-- stays world-readable through the Data API, while every indication in the
-- schema says otherwise — the policy sits right there in pg_policy, so an audit
-- that greps for policies finds one and moves on.
--
-- This is not hypothetical. `topic_register_vocabulary` shipped in exactly that
-- state: the read policy was added, the ALTER that enables RLS was not, and an
-- anonymous request carrying only the publishable key returned its contents.
-- The tables beside it correctly returned nothing, which is what made the gap
-- invisible in casual testing.
--
-- Failing the migration is the right severity. A permission gap reaching
-- production costs far more than a deploy that stops.
-- ----------------------------------------------------------------------------
do $guard$
declare
  unprotected text;
begin
  select string_agg(c.relname, ', ' order by c.relname)
  into unprotected
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and not c.relrowsecurity
    and exists (select 1 from pg_policy p where p.polrelid = c.oid);

  if unprotected is not null then
    raise exception
      'Row level security is disabled on table(s) that define policies: %. The '
      'policies have no effect and the data is readable by anon. Add: '
      'alter table public.<table> enable row level security;', unprotected;
  end if;
end;
$guard$;

-- ----------------------------------------------------------------------------
-- Structural guard: every public table must be accounted for
--
-- A new table added without either a policy or a deliberate lock-down is a
-- silent hole with the same failure mode as above: nothing looks wrong. Tables
-- intentionally unreachable through the Data API are listed here, so adding one
-- is a decision somebody had to write down.
-- ----------------------------------------------------------------------------
do $guard$
declare
  unmanaged text;
  -- RLS enabled with no policies: reachable only by the service role. The
  -- ingestion queue is machine-only by design.
  intentionally_locked text[] := array['ingestion_queue'];
begin
  select string_agg(c.relname, ', ' order by c.relname)
  into unmanaged
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and not c.relrowsecurity
    and not (c.relname = any(intentionally_locked));

  if unmanaged is not null then
    raise exception
      'Table(s) without row level security: %. Enable it, then either add a '
      'policy or list the table in intentionally_locked here.', unmanaged;
  end if;
end;
$guard$;
