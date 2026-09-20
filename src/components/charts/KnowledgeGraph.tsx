"use client";

/**
 * Cultural knowledge graph.
 *
 * Concepts extracted from the corpus, positioned by co-occurrence and coloured
 * by which register talks about them. Shared concepts land between the two
 * clusters — the mockup drew that arrangement by hand; here it falls out of the
 * data.
 *
 * Interaction, because a static picture of sixty overlapping nodes is not a
 * graph you can read:
 *
 *   drag background  pan
 *   scroll / pinch   zoom about the cursor
 *   drag a node      pull it out of the tangle; it stays where you drop it
 *   click a node     isolate it and its neighbours, dimming everything else
 *   double-click     reset the view
 *
 * The layout is computed once, synchronously, at full convergence. Dragging a
 * node moves that node rather than re-running the simulation: a layout that
 * rearranges itself while you are trying to read it is actively hostile, and
 * the reason to drag here is to uncover a label, not to re-solve the physics.
 */

import { useCallback, useMemo, useRef, useState } from "react";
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

const REGISTER_LABEL: Record<KnowledgeGraphEdgeRow["register"], string> = {
  state: "Only officials use this",
  grassroots: "Only the public uses this",
  shared: "Both registers use this",
  unattributed: "Register unknown",
};

function nodeRegister(node: GraphNode): KnowledgeGraphEdgeRow["register"] {
  const hasState = node.stateEvidence > 0;
  const hasGrassroots = node.grassrootsEvidence > 0;
  if (hasState && hasGrassroots) return "shared";
  if (hasState) return "state";
  if (hasGrassroots) return "grassroots";
  return "unattributed";
}

interface Viewport {
  x: number;
  y: number;
  scale: number;
}

const WIDTH = 720;

export function KnowledgeGraph({
  edges,
  height = 420,
  maxNodes = 60,
}: {
  edges: KnowledgeGraphEdgeRow[];
  height?: number;
  maxNodes?: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  const [selected, setSelected] = useState<string | null>(null);

  /**
   * Whether a background pan is in progress.
   *
   * State rather than a read of the drag ref, because the cursor has to change
   * when the drag starts — and a ref does not trigger the re-render that would
   * apply it.
   */
  const [panning, setPanning] = useState(false);

  /** Nodes the user has dragged, keyed by id. Overrides the computed layout. */
  const [pinned, setPinned] = useState<Map<string, { x: number; y: number }>>(new Map());

  const drag = useRef<
    | { kind: "pan"; startX: number; startY: number; originX: number; originY: number }
    | { kind: "node"; id: string; startX: number; startY: number; originX: number; originY: number }
    | null
  >(null);

  // Layout runs once per edge set, synchronously. See the note in the header.
  const { nodes, links } = useMemo(() => {
    const nodeMap = new Map<string, GraphNode>();

    const record = (
      id: string, name: string, type: string,
      importance: number, state: number, grassroots: number,
    ) => {
      const existing = nodeMap.get(id);
      if (existing) {
        existing.stateEvidence += state;
        existing.grassrootsEvidence += grassroots;
        return;
      }
      nodeMap.set(id, { id, name, type, importance, stateEvidence: state, grassrootsEvidence: grassroots });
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
      .filter((e) => keptIds.has(e.source_id) && keptIds.has(e.target_id))
      .map((e) => ({
        source: e.source_id,
        target: e.target_id,
        register: e.register,
        confidence: e.confidence,
      }));

    if (ranked.length === 0) return { nodes: ranked, links: keptLinks };

    const simulation = forceSimulation<GraphNode>(ranked)
      .force(
        "link",
        forceLink<GraphNode, GraphLink>(keptLinks)
          .id((n) => n.id)
          .strength((l) => 0.08 + l.confidence * 0.25)
          .distance(80),
      )
      .force("charge", forceManyBody<GraphNode>().strength(-220))
      .force("center", forceCenter(WIDTH / 2, height / 2))
      .force("collide", forceCollide<GraphNode>((n) => radiusFor(n) + 12))
      .stop();

    const iterations = Math.ceil(
      Math.log(simulation.alphaMin()) / Math.log(1 - simulation.alphaDecay()),
    );
    for (let i = 0; i < iterations; i++) simulation.tick();

    return { nodes: ranked, links: keptLinks };
  }, [edges, maxNodes, height]);

  /** Neighbours of the selected node, for the focus dimming. */
  const neighbourhood = useMemo(() => {
    if (!selected) return null;
    const ids = new Set<string>([selected]);
    for (const link of links) {
      const source = typeof link.source === "object" ? (link.source as GraphNode).id : String(link.source);
      const target = typeof link.target === "object" ? (link.target as GraphNode).id : String(link.target);
      if (source === selected) ids.add(target);
      if (target === selected) ids.add(source);
    }
    return ids;
  }, [selected, links]);

  const positionOf = useCallback(
    (node: GraphNode) => pinned.get(node.id) ?? { x: node.x ?? 0, y: node.y ?? 0 },
    [pinned],
  );

  /** Convert a pointer event to SVG user space, accounting for pan and zoom. */
  const toGraphSpace = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      // The SVG scales to its container, so convert through the viewBox first.
      const vx = ((clientX - rect.left) / rect.width) * WIDTH;
      const vy = ((clientY - rect.top) / rect.height) * height;
      return { x: (vx - viewport.x) / viewport.scale, y: (vy - viewport.y) / viewport.scale };
    },
    [viewport, height],
  );

  function onPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    (event.target as Element).setPointerCapture?.(event.pointerId);

    const nodeId = (event.target as Element).closest("[data-node-id]")?.getAttribute("data-node-id");

    if (nodeId) {
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) return;
      const position = positionOf(node);
      drag.current = {
        kind: "node",
        id: nodeId,
        startX: event.clientX,
        startY: event.clientY,
        originX: position.x,
        originY: position.y,
      };
      return;
    }

    drag.current = {
      kind: "pan",
      startX: event.clientX,
      startY: event.clientY,
      originX: viewport.x,
      originY: viewport.y,
    };
    setPanning(true);
  }

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    const state = drag.current;
    if (!state) return;

    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const scaleX = WIDTH / rect.width;
    const scaleY = height / rect.height;

    if (state.kind === "pan") {
      setViewport((v) => ({
        ...v,
        x: state.originX + (event.clientX - state.startX) * scaleX,
        y: state.originY + (event.clientY - state.startY) * scaleY,
      }));
      return;
    }

    const dx = ((event.clientX - state.startX) * scaleX) / viewport.scale;
    const dy = ((event.clientY - state.startY) * scaleY) / viewport.scale;

    setPinned((previous) => {
      const next = new Map(previous);
      next.set(state.id, { x: state.originX + dx, y: state.originY + dy });
      return next;
    });
  }

  function onPointerUp(event: React.PointerEvent<SVGSVGElement>) {
    const state = drag.current;
    drag.current = null;
    setPanning(false);

    // A pointer-down and -up in the same place on a node is a click, not a drag.
    if (
      state?.kind === "node" &&
      Math.abs(event.clientX - state.startX) < 4 &&
      Math.abs(event.clientY - state.startY) < 4
    ) {
      setSelected((current) => (current === state.id ? null : state.id));
    }
  }

  function onWheel(event: React.WheelEvent<SVGSVGElement>) {
    event.preventDefault();

    const point = toGraphSpace(event.clientX, event.clientY);
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;

    setViewport((v) => {
      const scale = Math.min(6, Math.max(0.3, v.scale * factor));
      // Keep the point under the cursor fixed while zooming — zooming about the
      // centre instead makes it impossible to inspect anything near an edge.
      return { scale, x: v.x + point.x * (v.scale - scale), y: v.y + point.y * (v.scale - scale) };
    });
  }

  function reset() {
    setPanning(false);
    setViewport({ x: 0, y: 0, scale: 1 });
    setPinned(new Map());
    setSelected(null);
  }

  if (nodes.length === 0) return null;

  const selectedNode = selected ? nodes.find((n) => n.id === selected) ?? null : null;

  /**
   * What the picture amounts to, in a sentence.
   *
   * A force layout of sixty concepts is a shape, and a reader who cannot
   * already see the answer in it will not find one by panning around. The
   * analytically interesting fact here is not the shape but the count: how many
   * concepts both registers discuss, versus how many belong to one side alone.
   * That is the narrative gap again, in concept form, and it is a number.
   *
   * The bridging concepts are named because they are the short list worth
   * reading — the places where officials and the public are demonstrably
   * talking about the same thing and can therefore be compared at all.
   */
  const shared = nodes.filter((n) => nodeRegister(n) === "shared");
  const stateOnly = nodes.filter((n) => nodeRegister(n) === "state").length;
  const publicOnly = nodes.filter((n) => nodeRegister(n) === "grassroots").length;
  const attributed = shared.length + stateOnly + publicOnly;

  const bridgeNames = [...shared]
    .sort((a, b) => b.importance - a.importance)
    .slice(0, 5)
    .map((n) => n.name);

  return (
    <div>
      {attributed > 0 ? (
        <p
          className="mb-2.5 rounded-md px-3 py-2 text-sm leading-relaxed"
          style={{ background: "var(--surface-base)", color: "var(--text-secondary)" }}
        >
          {shared.length === 0 ? (
            <>
              Of {attributed} concepts, <strong>none</strong> are discussed by both
              sides &mdash; {stateOnly} appear only in official documents and{" "}
              {publicOnly} only in public ones. On this evidence the two registers
              are not describing the same things at all.
            </>
          ) : (
            <>
              Of {attributed} concepts, <strong>{shared.length}</strong> are
              discussed by both sides: {bridgeNames.join(", ")}
              {shared.length > bridgeNames.length
                ? ` and ${shared.length - bridgeNames.length} more`
                : ""}
              . The other {stateOnly + publicOnly} belong to one side alone &mdash;{" "}
              {stateOnly} official, {publicOnly} public. Those {shared.length} are
              where the two can be compared directly.
            </>
          )}
        </p>
      ) : null}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs" style={{ color: "var(--text-tertiary)" }}>
          Drag to pan · scroll to zoom · drag a concept to move it · click to isolate
        </p>
        <button
          type="button"
          onClick={reset}
          className="rounded-md border px-2 py-0.5 text-xs font-medium"
          style={{
            borderColor: "var(--border-default)",
            background: "var(--surface-base)",
            color: "var(--text-secondary)",
          }}
        >
          Reset view
        </button>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={
          `Network of ${nodes.length} concepts from the corpus, joined by ${links.length} ` +
          `co-occurrence links. Blue concepts appear only in official communication, ` +
          `amber only in public discourse, green in both.`
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={reset}
        style={{
          display: "block",
          background: "var(--surface-base)",
          borderRadius: "var(--radius-md)",
          cursor: panning ? "grabbing" : "grab",
          touchAction: "none",
        }}
      >
        <g transform={`translate(${viewport.x},${viewport.y}) scale(${viewport.scale})`}>
          <g>
            {links.map((link, index) => {
              const source = link.source as GraphNode;
              const target = link.target as GraphNode;
              if (typeof source !== "object" || typeof target !== "object") return null;

              const sourcePosition = positionOf(source);
              const targetPosition = positionOf(target);

              const dimmed =
                neighbourhood !== null &&
                !(neighbourhood.has(source.id) && neighbourhood.has(target.id));

              return (
                <line
                  key={index}
                  x1={sourcePosition.x}
                  y1={sourcePosition.y}
                  x2={targetPosition.x}
                  y2={targetPosition.y}
                  stroke={REGISTER_COLOR[link.register]}
                  strokeOpacity={dimmed ? 0.04 : 0.15 + link.confidence * 0.35}
                  strokeWidth={(0.5 + link.confidence * 1.5) / viewport.scale}
                />
              );
            })}
          </g>

          <g>
            {nodes.map((node) => {
              const register = nodeRegister(node);
              const radius = radiusFor(node);
              const position = positionOf(node);
              const dimmed = neighbourhood !== null && !neighbourhood.has(node.id);
              const isSelected = node.id === selected;

              return (
                <g
                  key={node.id}
                  data-node-id={node.id}
                  transform={`translate(${position.x},${position.y})`}
                  style={{ cursor: "pointer", opacity: dimmed ? 0.12 : 1 }}
                >
                  {/* A concept both registers use is drawn as both of them:
                      an institutional fill inside a vernacular ring.

                      The alternative was a third hue for "shared", which is
                      what this had, and it does not survive dichromacy — a
                      dichromat has one chromatic axis plus lightness, so a
                      third chart colour that reads as distinct to us collapses
                      into one of the other two for them. A ring is a shape, and
                      shape does not care about cone response. It also happens
                      to be the truer picture: "shared" is not its own category,
                      it is the overlap of the two. */}
                  <circle
                    r={radius}
                    fill={register === "shared" ? REGISTER_COLOR.state : REGISTER_COLOR[register]}
                    fillOpacity={0.85}
                    stroke={
                      isSelected
                        ? "var(--text-primary)"
                        : register === "shared"
                          ? REGISTER_COLOR.grassroots
                          : "var(--surface-raised)"
                    }
                    strokeWidth={
                      (isSelected ? 2.5 : register === "shared" ? 2.75 : 1.5) / viewport.scale
                    }
                  />
                  {/* Labels stay a constant on-screen size as you zoom, so
                      zooming in reveals more of them rather than magnifying
                      the few already visible. */}
                  {radius >= 7 || isSelected || viewport.scale > 1.6 ? (
                    <text
                      y={radius + 10 / viewport.scale}
                      textAnchor="middle"
                      fontSize={9.5 / viewport.scale}
                      fill="var(--text-secondary)"
                      style={{
                        paintOrder: "stroke",
                        stroke: "var(--surface-base)",
                        strokeWidth: 3 / viewport.scale,
                        pointerEvents: "none",
                      }}
                    >
                      {node.name.length > 26 ? `${node.name.slice(0, 25)}…` : node.name}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      {selectedNode ? (
        <div
          className="mt-2 rounded-md border px-3 py-2"
          style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)" }}
        >
          <p className="text-md font-semibold">{selectedNode.name}</p>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-tertiary)" }}>
            {selectedNode.type} · {REGISTER_LABEL[nodeRegister(selectedNode)]} ·{" "}
            {selectedNode.stateEvidence} official / {selectedNode.grassrootsEvidence} public mentions ·{" "}
            {(neighbourhood?.size ?? 1) - 1} connected concepts
          </p>
        </div>
      ) : null}

      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2 px-0.5">
        {(["state", "grassroots", "shared"] as const).map((key) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={
                key === "shared"
                  ? {
                      background: REGISTER_COLOR.state,
                      boxShadow: `0 0 0 2px ${REGISTER_COLOR.grassroots}`,
                    }
                  : { background: REGISTER_COLOR[key] }
              }
              aria-hidden
            />
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {REGISTER_LABEL[key]}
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
