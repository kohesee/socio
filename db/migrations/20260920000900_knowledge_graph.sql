-- ============================================================================
-- 09 · Module H — Cultural Knowledge Graph
-- Spec tables 15–16: TBL_CULTURAL_KNOWLEDGE_NODE, TBL_KNOWLEDGE_RELATIONSHIP
--
-- The spec names Neo4j for this layer. The graph here is small (thousands of
-- nodes, not millions) and every query it serves is one or two hops, so it lives
-- in Postgres alongside the rest of the data — one database, real foreign keys
-- to the corpus, and no second system to keep in sync. A recursive CTE covers
-- the deeper traversals; see public.knowledge_graph_neighbourhood below.
-- ============================================================================

-- Spec table 15 · TBL_CULTURAL_KNOWLEDGE_NODE
create table public.cultural_knowledge_node (
  node_id          uuid primary key default gen_random_uuid(),
  entity_name      text not null,
  entity_type      public.entity_type not null,
  importance_score double precision not null default 0 check (importance_score >= 0),

  description      text,
  -- How many corpus documents mention this entity. importance_score is the
  -- graph-centrality-weighted version of this raw count.
  mention_count    integer not null default 0 check (mention_count >= 0),
  first_seen_date  date not null default current_date,
  last_seen_date   date not null default current_date,

  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint cultural_node_unique unique (entity_name, entity_type)
);

comment on table public.cultural_knowledge_node is
  'Spec table 15 · Concepts, policies, communities and places extracted from the corpus.';
comment on column public.cultural_knowledge_node.importance_score is
  'Degree centrality weighted by mention count. Recomputed by the pipeline, not written by hand.';

create index cultural_node_importance_idx on public.cultural_knowledge_node (importance_score desc);
create index cultural_node_type_idx       on public.cultural_knowledge_node (entity_type, importance_score desc);
create index cultural_node_name_trgm_idx  on public.cultural_knowledge_node using gin (entity_name extensions.gin_trgm_ops);

create trigger cultural_node_updated_at
  before update on public.cultural_knowledge_node
  for each row execute function public.set_updated_at();

-- Spec table 16 · TBL_KNOWLEDGE_RELATIONSHIP
create table public.knowledge_relationship (
  relationship_id   uuid primary key default gen_random_uuid(),
  source_node       uuid not null
                      references public.cultural_knowledge_node (node_id) on delete cascade,
  target_node       uuid not null
                      references public.cultural_knowledge_node (node_id) on delete cascade,
  relationship_type public.relationship_type not null,
  confidence        double precision not null default 0.5 check (confidence between 0 and 1),

  -- Co-occurrence evidence: how many documents support this edge, and which
  -- register they came from. An edge seen only in state communication means
  -- something different from one seen only in grassroots talk.
  evidence_count       integer not null default 1 check (evidence_count > 0),
  state_evidence       integer not null default 0 check (state_evidence >= 0),
  grassroots_evidence  integer not null default 0 check (grassroots_evidence >= 0),

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint knowledge_relationship_no_self_loop check (source_node <> target_node),
  constraint knowledge_relationship_unique unique (source_node, target_node, relationship_type)
);

comment on table public.knowledge_relationship is
  'Spec table 16 · Directed, typed, evidence-weighted edges between cultural concepts.';
comment on column public.knowledge_relationship.state_evidence is
  'Documents supporting this edge that came from official sources. The split against grassroots_evidence is itself a finding.';

create index knowledge_rel_source_idx on public.knowledge_relationship (source_node, confidence desc);
create index knowledge_rel_target_idx on public.knowledge_relationship (target_node, confidence desc);
create index knowledge_rel_type_idx   on public.knowledge_relationship (relationship_type);

create trigger knowledge_relationship_updated_at
  before update on public.knowledge_relationship
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Graph traversal
--
-- Breadth-limited neighbourhood expansion, the one query shape the Neo4j layer
-- in the spec was there to serve. Edges are followed in both directions because
-- "what is connected to this concept" does not care which way the arrow points.
-- ----------------------------------------------------------------------------
create or replace function public.knowledge_graph_neighbourhood(
  root_id    uuid,
  max_depth  integer default 2,
  min_confidence double precision default 0.3
)
returns table (
  node_id     uuid,
  entity_name text,
  entity_type public.entity_type,
  importance_score double precision,
  depth       integer,
  path        uuid[]
)
language sql
stable
as $$
  with recursive walk as (
    select
      n.node_id,
      n.entity_name,
      n.entity_type,
      n.importance_score,
      0 as depth,
      array[n.node_id] as path
    from public.cultural_knowledge_node n
    where n.node_id = root_id

    union all

    select
      n.node_id,
      n.entity_name,
      n.entity_type,
      n.importance_score,
      w.depth + 1,
      w.path || n.node_id
    from walk w
    join public.knowledge_relationship r
      on (r.source_node = w.node_id or r.target_node = w.node_id)
     and r.confidence >= min_confidence
    join public.cultural_knowledge_node n
      on n.node_id = case when r.source_node = w.node_id then r.target_node else r.source_node end
    where w.depth < max_depth
      -- Cycle guard. Without it a triangle in the graph loops forever.
      and not n.node_id = any(w.path)
  )
  select distinct on (walk.node_id)
    walk.node_id, walk.entity_name, walk.entity_type, walk.importance_score, walk.depth, walk.path
  from walk
  order by walk.node_id, walk.depth;
$$;

comment on function public.knowledge_graph_neighbourhood is
  'Bidirectional breadth-limited expansion from a root concept. Returns each reachable node once, at its shortest depth.';

-- ----------------------------------------------------------------------------
-- Centrality recomputation
--
-- Importance is confidence-weighted degree centrality scaled by log mention
-- count: how connected a concept is, damped by how often it is actually talked
-- about. Degree rather than PageRank or betweenness because these edges are
-- undirected co-occurrence — there is no link semantics for a random surfer to
-- model, and betweenness over a dense co-occurrence graph mostly measures how
-- many entities the longest document happened to mention.
--
-- Done in SQL rather than in the worker so the whole graph is rescored in one
-- statement. Pulling every node and edge over PostgREST to divide numbers in
-- TypeScript would be several thousand rows of transfer per tick to compute
-- something Postgres can do in a single pass.
-- ----------------------------------------------------------------------------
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
  )
  update public.cultural_knowledge_node n
  set importance_score = round((d.weighted_degree * ln(1 + n.mention_count))::numeric, 4)
  from degree d
  where d.node_id = n.node_id
    -- Skip rows whose score would not change, so the updated_at trigger does
    -- not fire on every node on every tick.
    and n.importance_score is distinct from
        round((d.weighted_degree * ln(1 + n.mention_count))::numeric, 4);

  get diagnostics affected = row_count;

  -- Nodes with no edges have no centrality. Left at zero rather than removed:
  -- an isolated concept is a real observation about the corpus.
  update public.cultural_knowledge_node
  set importance_score = 0
  where importance_score <> 0
    and node_id not in (
      select source_node from public.knowledge_relationship
      union
      select target_node from public.knowledge_relationship
    );

  return affected;
end;
$$;

comment on function public.recompute_node_centrality is
  'Rescores every knowledge node as confidence-weighted degree × log(mentions). Returns the number of rows changed.';

revoke all on function public.recompute_node_centrality() from public, anon, authenticated;
grant execute on function public.recompute_node_centrality() to service_role;

-- ----------------------------------------------------------------------------
-- Additive edge merge
--
-- The NLP stage processes the corpus in batches, and an edge between two
-- concepts is normally seen in many of them. Writing those batches through
-- PostgREST's upsert replaced the row each time, so every field was whatever
-- the last batch happened to observe rather than the total across the corpus.
--
-- On evidence_count that understated the edge. On the register split it was
-- worse than an understatement, it was a silent falsification: an edge seen in
-- forty official documents and then in one public document ended up recorded as
-- purely public. Because a batch rarely mixes registers, this meant *no edge in
-- the entire graph* ever carried evidence from both sides — so the graph could
-- never show a shared concept, and the one thing it exists to show, where the
-- two registers describe the same thing, was structurally unreachable. The
-- picture looked plausible throughout, which is what made it worth catching.
--
-- The node path already accumulated correctly by reading the previous count
-- first. Doing that for edges would race between workers, so the accumulation
-- happens here, in the statement, where the database can make it atomic.
-- ----------------------------------------------------------------------------
create or replace function public.merge_knowledge_edges(edges jsonb)
returns integer
language plpgsql
as $$
declare
  affected integer;
begin
  with input as (
    select
      (value ->> 'source_node')::uuid            as source_node,
      (value ->> 'target_node')::uuid            as target_node,
      (value ->> 'relationship_type')::public.relationship_type as relationship_type,
      (value ->> 'confidence')::double precision as confidence,
      (value ->> 'evidence_count')::integer      as evidence_count,
      (value ->> 'state_evidence')::integer      as state_evidence,
      (value ->> 'grassroots_evidence')::integer as grassroots_evidence
    from jsonb_array_elements(edges)
  ),
  -- One row per edge per call. A batch can name the same pair twice and
  -- ON CONFLICT cannot touch a row twice in one statement, so they are summed
  -- before the insert rather than left to fail.
  collapsed as (
    select
      source_node,
      target_node,
      relationship_type,
      max(confidence)          as confidence,
      sum(evidence_count)      as evidence_count,
      sum(state_evidence)      as state_evidence,
      sum(grassroots_evidence) as grassroots_evidence
    from input
    group by source_node, target_node, relationship_type
  )
  insert into public.knowledge_relationship as r (
    source_node, target_node, relationship_type,
    confidence, evidence_count, state_evidence, grassroots_evidence
  )
  select
    source_node, target_node, relationship_type,
    confidence, greatest(evidence_count, 1), state_evidence, grassroots_evidence
  from collapsed
  on conflict (source_node, target_node, relationship_type) do update
  set evidence_count      = r.evidence_count + excluded.evidence_count,
      state_evidence      = r.state_evidence + excluded.state_evidence,
      grassroots_evidence = r.grassroots_evidence + excluded.grassroots_evidence,
      -- Confidence is a property of the strongest observation, not a total.
      confidence          = greatest(r.confidence, excluded.confidence),
      updated_at          = now();

  get diagnostics affected = row_count;
  return affected;
end;
$$;

comment on function public.merge_knowledge_edges is
  'Adds edge evidence to what is already recorded instead of replacing it. Required for an edge to accumulate evidence from both registers across batches.';

revoke all on function public.merge_knowledge_edges(jsonb) from public, anon, authenticated;
grant execute on function public.merge_knowledge_edges(jsonb) to service_role;
