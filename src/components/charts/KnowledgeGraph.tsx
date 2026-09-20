"use client";

/**
 * Cultural knowledge graph.
 *
 * The mockup's three-node sketch, made real: concepts extracted from the corpus,
 * positioned by force simulation, coloured by which register talks about them.
 *
 * The colouring is the point. An edge or node seen only in official
 * communication, only in public discourse, or in both, is itself a finding —
 * shared concepts sit between the two clusters, exactly as the mockup drew by
 * hand, except here the position is computed from the data.
 *
 * A client component because `d3-force` is needed to compute the layout. The
 * simulation runs to convergence synchronously during render rather than
 * animating: a dashboard panel that takes seconds to settle is a distraction,
 * and a reader wants to read the layout, not watch it assemble.
 */

import { useMemo } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { KnowledgeGraphEdgeRow } from "@/lib/supabase/types";

interface GraphNode extends SimulationNodeDatum {
  id: string;
  name: string;
  type: string;
  importance: number;
  /** Which registers mention this concept. */
  stateEvidence: number;
  grassrootsEvidence: number;
}

interface GraphLink extends SimulationLinkDatum<GraphNode> {
  register: KnowledgeGraphEdgeRow["register"];
  confidence: number;
}

const REGISTER_COLOR: Record<KnowledgeGraphEdgeRow["register"], string> = {
  state: "var(--register-state)",
  grassroots: "var(--register-grassroots)",
  shared: "var(--register-shared)",
  unattributed: "var(--border-strong)",
};

/** Classify a node by the balance of evidence behind it. */
function nodeRegister(node: GraphNode): KnowledgeGraphEdgeRow["register"] {
  const hasState = node.stateEvidence > 0;
  const hasGrassroots = node.grassrootsEvidence > 0;
  if (hasState && hasGrassroots) return "shared";
  if (hasState) return "state";
  if (hasGrassroots) return "grassroots";
  return "unattributed";
}

export function KnowledgeGraph({
  edges,
  height = 380,
  maxNodes = 60,
}: {
  edges: KnowledgeGraphEdgeRow[];
  height?: number;
  maxNodes?: number;
}) {
  const width = 720;

  /*
   * Build the graph and run the layout in one memo.
   *
   * The simulation is deterministic and synchronous — it is run to convergence
   * with `.tick()` rather than animated — so it is a pure function of the edge
   * set and belongs in render, not in an effect. Running it in an effect and
   * calling setState to show the result would mean rendering the graph twice on
   * every mount, once with every node stacked at the origin.
   *
   * Nodes are ranked by importance and truncated: beyond about sixty, a force
   * layout becomes a hairball that communicates nothing.
   */
  const { nodes, links } = useMemo(() => {
    const nodeMap = new Map<string, GraphNode>();

    const record = (
      id: string,
      name: string,
      type: string,
      importance: number,
      state: number,
      grassroots: number,
    ) => {
      const existing = nodeMap.get(id);
      if (existing) {
        existing.stateEvidence += state;
        existing.grassrootsEvidence += grassroots;
        return;
      }
      nodeMap.set(id, {
        id,
        name,
        type,
        importance,
        stateEvidence: state,
        grassrootsEvidence: grassroots,
      });
    };

    for (const edge of edges) {
      record(edge.source_id, edge.source_name, edge.source_type, edge.source_importance, edge.state_evidence, edge.grassroots_evidence);
      record(edge.target_id, edge.target_name, edge.target_type, edge.target_importance, edge.state_evidence, edge.grassroots_evidence);
    }

    const ranked = [...nodeMap.values()]
      .sort((a, b) => b.importance - a.importance)
      .slice(0, maxNodes);

    const keptIds = new Set(ranked.map((n) => n.id));

    const keptLinks: GraphLink[] = edges
      .filter((edge) => keptIds.has(edge.source_id) && keptIds.has(edge.target_id))
      .map((edge) => ({
        source: edge.source_id,
        target: edge.target_id,
        register: edge.register,
        confidence: edge.confidence,
      }));

    if (ranked.length === 0) return { nodes: ranked, links: keptLinks };

    // -- Layout -----------------------------------------------------------
    // forceSimulation mutates the node objects, assigning x and y. Because
    // `ranked` and `keptLinks` were both constructed inside this memo, nothing
    // outside observes them mid-mutation.
    const simulation = forceSimulation<GraphNode>(ranked)
      .force(
        "link",
        forceLink<GraphNode, GraphLink>(keptLinks)
          .id((node) => node.id)
          // Higher-confidence edges pull harder, so well-evidenced
          // relationships dominate the layout over incidental co-occurrences.
          .strength((link) => 0.08 + link.confidence * 0.25)
          .distance(70),
      )
      .force("charge", forceManyBody<GraphNode>().strength(-180))
      .force("center", forceCenter(width / 2, height / 2))
      // Collision radius tracks the drawn radius, so labels have room and
      // circles do not overlap into an unreadable mass.
      .force("collide", forceCollide<GraphNode>((node) => radiusFor(node) + 10))
      .stop();

    // Run to convergence in one go. d3's own tick loop would animate for
    // several seconds to reach the same arrangement, and a dashboard panel that
    // takes five seconds to settle is a distraction rather than a feature.
    const iterations = Math.ceil(
      Math.log(simulation.alphaMin()) / Math.log(1 - simulation.alphaDecay()),
    );
    for (let i = 0; i < iterations; i++) simulation.tick();

    return { nodes: ranked, links: keptLinks };
  }, [edges, maxNodes, height]);

  if (nodes.length === 0) return null;

  return (
    <div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={
          `Force-directed graph of ${nodes.length} cultural concepts connected by ${links.length} ` +
          `co-occurrence relationships. Concepts are coloured by whether they appear in official ` +
          `communication, public discourse, or both.`
        }
        style={{ display: "block", background: "var(--surface-base)", borderRadius: "var(--radius-md)" }}
      >
        <g>
          {links.map((link, index) => {
            const source = link.source as GraphNode;
            const target = link.target as GraphNode;
            if (typeof source !== "object" || typeof target !== "object") return null;

            return (
              <line
                key={index}
                x1={source.x ?? 0}
                y1={source.y ?? 0}
                x2={target.x ?? 0}
                y2={target.y ?? 0}
                stroke={REGISTER_COLOR[link.register]}
                strokeOpacity={0.15 + link.confidence * 0.35}
                strokeWidth={0.5 + link.confidence * 1.5}
              />
            );
          })}
        </g>

        <g>
          {nodes.map((node) => {
            const register = nodeRegister(node);
            const radius = radiusFor(node);

            return (
              <g key={node.id} transform={`translate(${node.x ?? 0},${node.y ?? 0})`}>
                <circle
                  r={radius}
                  fill={REGISTER_COLOR[register]}
                  fillOpacity={0.85}
                  stroke="var(--surface-raised)"
                  strokeWidth={1.5}
                >
                  <title>
                    {`${node.name} (${node.type}) — importance ${node.importance.toFixed(2)}, ` +
                      `${node.stateEvidence} state / ${node.grassrootsEvidence} grassroots mentions`}
                  </title>
                </circle>
                {/* Label only the larger nodes; labelling all sixty is noise. */}
                {radius >= 7 ? (
                  <text
                    y={radius + 10}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill="var(--text-secondary)"
                    style={{ paintOrder: "stroke", stroke: "var(--surface-base)", strokeWidth: 3 }}
                  >
                    {node.name.length > 22 ? `${node.name.slice(0, 21)}…` : node.name}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>

      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
        {(
          [
            ["state", "Official only"],
            ["grassroots", "Public only"],
            ["shared", "Both registers"],
          ] as const
        ).map(([key, label]) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ background: REGISTER_COLOR[key] }}
              aria-hidden
            />
            <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              {label}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Node radius from importance, square-rooted so area tracks the value. */
function radiusFor(node: GraphNode): number {
  return Math.max(4, Math.min(20, 3 + Math.sqrt(node.importance) * 1.6));
}
