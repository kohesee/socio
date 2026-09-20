/**
 * Chart primitives shared across the visualisations.
 *
 * Rendered as inline SVG rather than through a charting library. Every chart
 * here is bespoke to one question — a register-split topic river, a
 * narrative-gap scatter with a diagonal of parity — and none is a stock chart
 * type, so a library would mostly be something to fight. Inline SVG also means
 * the charts render on the server with the data already in them, which matters
 * for a dashboard whose panels are read more often than they are interacted
 * with.
 *
 * All colour comes from the CSS tokens, so charts follow the theme without a
 * JavaScript theme-change listener.
 */

import type { ReactNode } from "react";

export interface Margin {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const DEFAULT_MARGIN: Margin = { top: 12, right: 16, bottom: 28, left: 44 };

/** Linear scale factory. Returns a function mapping domain → range. */
export function linearScale(
  domain: [number, number],
  range: [number, number],
): (value: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;

  // A zero-width domain would divide by zero. Every value maps to the midpoint,
  // which is the honest rendering of "all these values are the same".
  if (span === 0) return () => (r0 + r1) / 2;

  return (value: number) => r0 + ((value - d0) / span) * (r1 - r0);
}

/**
 * Round a domain outward to "nice" bounds.
 *
 * Axis ticks landing on 0, 25, 50 rather than 0, 23.7, 47.4 is the difference
 * between a chart a reader can estimate values from and one they cannot.
 */
export function niceDomain(min: number, max: number, ticks = 5): [number, number] {
  if (min === max) return [min - 1, max + 1];

  const span = max - min;
  const rawStep = span / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalised = rawStep / magnitude;

  const step =
    (normalised <= 1 ? 1 : normalised <= 2 ? 2 : normalised <= 5 ? 5 : 10) * magnitude;

  return [Math.floor(min / step) * step, Math.ceil(max / step) * step];
}

export function ticksFor(domain: [number, number], count = 5): number[] {
  const [min, max] = domain;
  const step = (max - min) / count;
  if (!Number.isFinite(step) || step === 0) return [min];

  const out: number[] = [];
  for (let i = 0; i <= count; i++) out.push(min + i * step);
  return out;
}

/** Horizontal gridlines with left-hand value labels. */
export function GridY({
  scale,
  ticks,
  width,
  format = (v: number) => String(Math.round(v)),
}: {
  scale: (value: number) => number;
  ticks: number[];
  width: number;
  format?: (value: number) => string;
}) {
  return (
    <g aria-hidden>
      {ticks.map((tick) => {
        const y = scale(tick);
        return (
          <g key={tick}>
            <line
              x1={0}
              x2={width}
              y1={y}
              y2={y}
              stroke="var(--border-subtle)"
              strokeWidth={1}
            />
            <text
              x={-8}
              y={y}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize={10}
              className="tabular"
              fill="var(--text-tertiary)"
            >
              {format(tick)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** Category labels along the bottom edge. */
export function AxisX({
  labels,
  scale,
  y,
  every = 1,
}: {
  labels: string[];
  scale: (index: number) => number;
  y: number;
  /** Render every nth label, to avoid overlap on dense axes. */
  every?: number;
}) {
  return (
    <g aria-hidden>
      {labels.map((label, index) => {
        if (index % every !== 0 && index !== labels.length - 1) return null;
        return (
          <text
            key={`${label}-${index}`}
            x={scale(index)}
            y={y}
            textAnchor="middle"
            fontSize={10}
            fill="var(--text-tertiary)"
          >
            {label}
          </text>
        );
      })}
    </g>
  );
}

/**
 * Chart frame.
 *
 * `title` and `description` populate the accessible name and description. A
 * chart with no text alternative is unreadable to a screen reader, and these
 * charts carry the findings, not decoration.
 */
export function ChartFrame({
  width,
  height,
  margin = DEFAULT_MARGIN,
  title,
  description,
  children,
}: {
  width: number;
  height: number;
  margin?: Margin;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      role="img"
      aria-label={`${title}. ${description}`}
      style={{ display: "block", overflow: "visible" }}
    >
      <title>{title}</title>
      <desc>{description}</desc>
      <g transform={`translate(${margin.left},${margin.top})`}>{children}</g>
    </svg>
  );
}

/** Colour-swatch legend. */
export function Legend({
  items,
  className = "",
}: {
  items: Array<{ label: string; color: string; note?: string }>;
  className?: string;
}) {
  return (
    <ul className={`flex flex-wrap items-center gap-x-4 gap-y-1.5 ${className}`}>
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-sm"
            style={{ background: item.color }}
            aria-hidden
          />
          <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
            {item.label}
          </span>
          {item.note ? (
            <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
              {item.note}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * A single-series sparkline.
 *
 * No axes by design — a sparkline answers "which way is this going", and a
 * reader wanting the values has the table beside it.
 */
export function Sparkline({
  values,
  width = 120,
  height = 28,
  color = "var(--accent)",
  label,
}: {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
  label: string;
}) {
  if (values.length < 2) {
    return (
      <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
        —
      </span>
    );
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = linearScale([0, values.length - 1], [1, width - 1]);
  // Inverted range: SVG y grows downward.
  const y = linearScale([min, max], [height - 2, 2]);

  const path = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${label}: ${values.length} points, from ${values[0].toFixed(2)} to ${values[values.length - 1].toFixed(2)}`}
      style={{ display: "block" }}
    >
      <path d={path} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r={2} fill={color} />
    </svg>
  );
}
