/**
 * KPI tile — the four cards across the top of the mockup.
 *
 * `context` is mandatory, not decorative. A bare number like "2,486" tells a
 * reader nothing about whether that is a lot, whether it is rising, or what it
 * counts. Every tile has to say what the figure is over.
 */

import type { ReactNode } from "react";
import { Sparkline } from "@/components/charts/primitives";

export function KpiCard({
  label,
  value,
  context,
  trend,
  tone = "accent",
}: {
  label: string;
  value: string | number;
  context: ReactNode;
  /** Optional recent history, drawn as a sparkline. */
  trend?: { values: number[]; label: string };
  tone?: "accent" | "warning" | "neutral";
}) {
  const valueColor =
    tone === "warning" ? "var(--status-warning)" : tone === "neutral" ? "var(--text-primary)" : "var(--accent)";

  return (
    <div className="card">
      <div className="px-4 py-3.5">
        <p className="eyebrow">{label}</p>
        <div className="mt-1.5 flex items-end justify-between gap-3">
          <span
            className="tabular text-[26px] font-semibold leading-none tracking-tight"
            style={{ color: valueColor }}
          >
            {typeof value === "number" ? value.toLocaleString() : value}
          </span>
          {trend && trend.values.length > 1 ? (
            <Sparkline values={trend.values} label={trend.label} color={valueColor} width={76} height={24} />
          ) : null}
        </div>
        <p className="mt-1.5 text-[11.5px] leading-snug" style={{ color: "var(--text-tertiary)" }}>
          {context}
        </p>
      </div>
    </div>
  );
}
