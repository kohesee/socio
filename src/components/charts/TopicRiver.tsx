/**
 * Topic river — stacked topic volume over time.
 *
 * The chart the spec's "topic evolution dashboard" asks for. Each band is a
 * topic; band thickness is how many documents that topic held in that window.
 *
 * Stacked rather than a multi-line chart because the question is compositional:
 * "what share of discourse was this topic" rather than "what was its absolute
 * count". Stacking makes the total legible and the share of each topic readable
 * as thickness. The known cost is that bands above the baseline are hard to
 * compare with each other — so the accompanying table carries the exact figures,
 * and the chart is for shape.
 *
 * Topics are ordered by total volume with the largest at the bottom, which
 * keeps the most-read bands against the flat baseline where thickness is
 * easiest to judge.
 */

import type { TopicEvolutionRow } from "@/lib/supabase/types";
import { AxisX, ChartFrame, DEFAULT_MARGIN, GridY, linearScale, niceDomain, ticksFor } from "./primitives";

/**
 * Categorical palette for topic bands.
 *
 * Ordered so adjacent entries differ in both hue and lightness, which keeps
 * neighbouring bands separable for viewers with colour vision deficiency and in
 * greyscale. Deliberately avoids the register blue and amber, which carry a
 * fixed meaning elsewhere in this product and must not be read as "this topic
 * is the state one".
 */
const TOPIC_COLORS = [
  "#0f6cbd", "#0e7c66", "#8a6d3b", "#6b5ca5", "#b4506b", "#2c7a7b",
  "#9a6700", "#4a5568", "#0369a1", "#7c3aed", "#be6b2b", "#166534",
];

export function TopicRiver({
  rows,
  height = 260,
  maxTopics = 8,
}: {
  rows: TopicEvolutionRow[];
  height?: number;
  maxTopics?: number;
}) {
  const width = 720;
  const margin = { ...DEFAULT_MARGIN, bottom: 30, left: 40 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;

  // Distinct windows, chronological.
  const periods = [...new Set(rows.map((r) => r.time_period))].sort();

  // Rank topics by total volume, keep the top N, and fold the remainder into a
  // single band. Twenty hair-thin bands would be unreadable and would suggest a
  // precision the model does not have.
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.topic_id, (totals.get(row.topic_id) ?? 0) + row.frequency);
  }

  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const keptIds = new Set(ranked.slice(0, maxTopics).map(([id]) => id));
  const hasRest = ranked.length > maxTopics;

  const nameById = new Map(rows.map((r) => [r.topic_id, r.topic_name]));

  // series[topicId][periodIndex] = frequency
  const series = new Map<string, number[]>();
  for (const id of keptIds) series.set(id, new Array(periods.length).fill(0));
  if (hasRest) series.set("__rest__", new Array(periods.length).fill(0));

  for (const row of rows) {
    const periodIndex = periods.indexOf(row.time_period);
    if (periodIndex === -1) continue;
    const key = keptIds.has(row.topic_id) ? row.topic_id : "__rest__";
    const target = series.get(key);
    if (target) target[periodIndex] += row.frequency;
  }

  // Largest at the bottom of the stack.
  const orderedKeys = [
    ...(hasRest ? ["__rest__"] : []),
    ...ranked.slice(0, maxTopics).map(([id]) => id).reverse(),
  ];

  const stackTotals = periods.map((_, index) =>
    orderedKeys.reduce((sum, key) => sum + (series.get(key)?.[index] ?? 0), 0),
  );

  const yDomain = niceDomain(0, Math.max(...stackTotals, 1));
  const x = linearScale([0, Math.max(periods.length - 1, 1)], [0, innerWidth]);
  const y = linearScale(yDomain, [innerHeight, 0]);

  // Cumulative baselines for the stack.
  const baselines = periods.map(() => 0);
  const bands: Array<{ key: string; name: string; color: string; path: string }> = [];

  for (const [bandIndex, key] of orderedKeys.entries()) {
    const values = series.get(key) ?? [];

    const upper = values.map((value, i) => {
      const top = baselines[i] + value;
      return `${x(i).toFixed(1)},${y(top).toFixed(1)}`;
    });
    const lower = values
      .map((_, i) => `${x(i).toFixed(1)},${y(baselines[i]).toFixed(1)}`)
      .reverse();

    bands.push({
      key,
      name: key === "__rest__" ? `Other topics (${ranked.length - maxTopics})` : nameById.get(key) ?? key,
      color: key === "__rest__" ? "var(--border-default)" : TOPIC_COLORS[bandIndex % TOPIC_COLORS.length],
      path: `M${upper.join(" L")} L${lower.join(" L")} Z`,
    });

    for (let i = 0; i < values.length; i++) baselines[i] += values[i];
  }

  const labels = periods.map((p) => p.slice(5)); // MM-DD
  const labelEvery = Math.max(1, Math.ceil(periods.length / 8));

  return (
    <div>
      <ChartFrame
        width={width}
        height={height}
        margin={margin}
        title="Topic volume over time"
        description={
          `Stacked document counts for the ${bands.length} largest topics across ` +
          `${periods.length} weekly windows, from ${periods[0] ?? "—"} to ${periods[periods.length - 1] ?? "—"}. ` +
          `Peak total is ${Math.max(...stackTotals)} documents in a window.`
        }
      >
        <GridY scale={y} ticks={ticksFor(yDomain, 4)} width={innerWidth} />

        {bands.map((band) => (
          <path key={band.key} d={band.path} fill={band.color} fillOpacity={0.85}>
            <title>{band.name}</title>
          </path>
        ))}

        <AxisX labels={labels} scale={x} y={innerHeight + 18} every={labelEvery} />
      </ChartFrame>

      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
        {[...bands].reverse().map((band) => (
          <li key={band.key} className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-sm"
              style={{ background: band.color }}
              aria-hidden
            />
            <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              {band.name}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
