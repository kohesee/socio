/**
 * Narrative gap — official vocabulary against public vocabulary.
 *
 * Each point is a term. Its x position is how heavily official communication
 * uses it; its y position is how heavily public discourse does. The diagonal is
 * parity: terms on the line are used equally by both registers.
 *
 * A scatter against a parity diagonal, rather than a ranked bar chart of the
 * difference, because the *distance from the line* and the *position along it*
 * are two different findings and a bar chart collapses them. A term far below
 * the line and far out along it is institutional vocabulary in heavy use; a term
 * far below and near the origin is jargon nobody says at all. Both have a large
 * gap; they are not the same observation.
 *
 * Both axes are log-scaled, because term frequency is Zipfian — on a linear
 * axis every point but the top handful collapses into the corner.
 */

import type { NarrativeGapRow } from "@/lib/supabase/types";
import { ChartFrame, DEFAULT_MARGIN, linearScale } from "./primitives";

export function NarrativeGapChart({
  rows,
  height = 340,
  labelCount = 14,
}: {
  rows: NarrativeGapRow[];
  height?: number;
  labelCount?: number;
}) {
  const width = 720;
  const margin = { ...DEFAULT_MARGIN, left: 52, bottom: 44, right: 24 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;

  if (rows.length === 0) return null;

  // log1p rather than log: a term absent from one register has weight zero, and
  // log(0) is undefined. log1p maps zero to zero and keeps the axis honest at
  // the origin, where "this register never uses the word" belongs.
  const toLog = (value: number) => Math.log1p(value);

  const maxWeight = Math.max(
    ...rows.map((r) => Math.max(r.state_weight, r.grassroots_weight)),
    1,
  );
  const axisMax = toLog(maxWeight);

  const x = linearScale([0, axisMax], [0, innerWidth]);
  const y = linearScale([0, axisMax], [innerHeight, 0]);

  // Label only the most divergent terms — labelling every point produces an
  // unreadable thicket, and the interesting terms are precisely the outliers.
  const labelled = new Set(
    [...rows]
      .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
      .slice(0, labelCount)
      .map((r) => r.term),
  );

  const tickValues = [0, 0.5, 1, 2, 5, 10, 25, 50].filter((v) => toLog(v) <= axisMax);

  return (
    <div>
      <ChartFrame
        width={width}
        height={height}
        margin={margin}
        title="Official vocabulary against public vocabulary"
        description={
          `Scatter of ${rows.length} terms. Horizontal axis is usage in state communication, ` +
          `vertical axis is usage in grassroots discourse, both per thousand terms on a log scale. ` +
          `Points above the diagonal are public vocabulary; points below it are institutional vocabulary.`
        }
      >
        {/* Gridlines */}
        <g aria-hidden>
          {tickValues.map((tick) => (
            <g key={tick}>
              <line
                x1={x(toLog(tick))}
                x2={x(toLog(tick))}
                y1={0}
                y2={innerHeight}
                stroke="var(--border-subtle)"
              />
              <line
                x1={0}
                x2={innerWidth}
                y1={y(toLog(tick))}
                y2={y(toLog(tick))}
                stroke="var(--border-subtle)"
              />
              <text
                x={x(toLog(tick))}
                y={innerHeight + 16}
                textAnchor="middle"
                fontSize={10}
                className="tabular"
                fill="var(--text-tertiary)"
              >
                {tick}
              </text>
              <text
                x={-8}
                y={y(toLog(tick))}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={10}
                className="tabular"
                fill="var(--text-tertiary)"
              >
                {tick}
              </text>
            </g>
          ))}
        </g>

        {/* Parity diagonal */}
        <line
          x1={0}
          y1={innerHeight}
          x2={innerWidth}
          y2={0}
          stroke="var(--border-strong)"
          strokeWidth={1}
          strokeDasharray="4 3"
        />
        <text
          x={innerWidth - 6}
          y={12}
          textAnchor="end"
          fontSize={10}
          fill="var(--text-tertiary)"
        >
          equal use
        </text>

        {/* Points */}
        {rows.map((row) => {
          const cx = x(toLog(row.state_weight));
          const cy = y(toLog(row.grassroots_weight));
          const isGrassroots = row.gap < 0;
          const magnitude = Math.abs(row.gap);
          // Radius encodes gap magnitude, clamped so one extreme term cannot
          // produce a blob that hides its neighbours.
          const radius = Math.min(6, 2.5 + Math.sqrt(magnitude) * 0.9);

          return (
            <circle
              key={row.term}
              cx={cx}
              cy={cy}
              r={radius}
              fill={isGrassroots ? "var(--register-grassroots)" : "var(--register-state)"}
              fillOpacity={labelled.has(row.term) ? 0.9 : 0.45}
            >
              <title>
                {`${row.term} — state ${row.state_weight.toFixed(2)}‰ (${row.state_count}), ` +
                  `grassroots ${row.grassroots_weight.toFixed(2)}‰ (${row.grassroots_count})`}
              </title>
            </circle>
          );
        })}

        {/* Labels for the outliers */}
        {rows
          .filter((row) => labelled.has(row.term))
          .map((row) => {
            const cx = x(toLog(row.state_weight));
            const cy = y(toLog(row.grassroots_weight));
            // Nudge the label away from the chart edge it is nearest, so it
            // does not clip.
            const anchor = cx > innerWidth - 70 ? "end" : "start";
            const dx = anchor === "end" ? -8 : 8;

            return (
              <text
                key={`label-${row.term}`}
                x={cx + dx}
                y={cy + 3}
                textAnchor={anchor}
                fontSize={10.5}
                fill="var(--text-secondary)"
                style={{ paintOrder: "stroke", stroke: "var(--surface-raised)", strokeWidth: 3 }}
              >
                {row.term}
              </text>
            );
          })}

        {/* Axis titles */}
        <text
          x={innerWidth / 2}
          y={innerHeight + 36}
          textAnchor="middle"
          fontSize={10.5}
          fill="var(--text-tertiary)"
        >
          state communication (per 1,000 terms)
        </text>
        <text
          transform={`translate(-38,${innerHeight / 2}) rotate(-90)`}
          textAnchor="middle"
          fontSize={10.5}
          fill="var(--text-tertiary)"
        >
          grassroots discourse (per 1,000)
        </text>
      </ChartFrame>
    </div>
  );
}
