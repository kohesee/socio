-- ============================================================================
-- Knowledge-graph centrality at real-corpus scale.
--
-- recompute_node_centrality() took 3m43s on the graph built from eight weeks
-- of real text (110,970 nodes, 380,512 edges), against PostgREST's 8-second
-- statement timeout — so it failed on every tick and no node was ever
-- rescored. The degree computation itself takes under 100ms. The cost was the
-- second statement, which zeroed isolated nodes with
--
--     where node_id not in (select source_node ... union select target_node ...)
--
-- `NOT IN` over a subquery cannot become a hashed anti-join (NULL semantics
-- forbid it), so Postgres re-scanned ~760k edge endpoints for each of 110k
-- nodes. On the synthetic corpus the graph had a few hundred nodes and the
-- quadratic cost never showed.
--
-- Rewritten as one pass: every node's score from a left join onto its degree,
-- isolated nodes scoring 0, written only where it changed.
-- ============================================================================

create or replace function public.recompute_node_centrality()
returns integer
language plpgsql
as $$
declare
  affected integer;
begin
  with degree as (
    -- Each edge contributes its confidence to both endpoints.
    select node_id, sum(confidence) as weighted_degree
    from (
      select source_node as node_id, confidence from public.knowledge_relationship
      union all
      select target_node as node_id, confidence from public.knowledge_relationship
    ) endpoints
    group by node_id
  ),
  scored as (
    -- Nodes with no edges have no centrality. Left at zero rather than removed:
    -- an isolated concept is a real observation about the corpus.
    select
      n.node_id,
      coalesce(round((d.weighted_degree * ln(1 + n.mention_count))::numeric, 4), 0) as score
    from public.cultural_knowledge_node n
    left join degree d on d.node_id = n.node_id
  )
  update public.cultural_knowledge_node n
  set importance_score = s.score
  from scored s
  where s.node_id = n.node_id
    -- Skip rows whose score would not change, so the updated_at trigger does
    -- not fire on every node on every tick.
    and n.importance_score is distinct from s.score;

  get diagnostics affected = row_count;
  return affected;
end;
$$;

comment on function public.recompute_node_centrality is
  'Rescores every knowledge node as confidence-weighted degree × log(mentions), in one hash-joined pass. Returns the number of rows changed.';

revoke all on function public.recompute_node_centrality() from public, anon, authenticated;
grant execute on function public.recompute_node_centrality() to service_role;
