/**
 * Empty and insufficient-data states.
 *
 * This platform is frequently, legitimately empty: a window that has not
 * collected enough documents, a drift comparison that could not be aligned, a
 * metric that needs both registers present. Those are analytical outcomes, not
 * errors, and the interface has to say which is which — a blank panel invites
 * the reader to assume the number is zero when the truth is that no number
 * could be computed.
 */

import type { ReactNode } from "react";

export function EmptyState({
  title,
  detail,
  action,
  tone = "neutral",
}: {
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
  /** `insufficient` marks "we declined to compute this", which is different from "nothing happened". */
  tone?: "neutral" | "insufficient";
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <div
        className="flex h-8 w-8 items-center justify-center rounded-full text-[15px]"
        style={{
          background: tone === "insufficient" ? "var(--status-warning-subtle)" : "var(--surface-sunken)",
          color: tone === "insufficient" ? "var(--status-warning)" : "var(--text-tertiary)",
        }}
        aria-hidden
      >
        {tone === "insufficient" ? "!" : "—"}
      </div>
      <p className="text-[13px] font-medium" style={{ color: "var(--text-secondary)" }}>
        {title}
      </p>
      {detail ? (
        <p className="max-w-md text-[12px] leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
          {detail}
        </p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

/**
 * Inline sample-size annotation.
 *
 * Attached to every aggregate the platform displays. The threshold wording
 * matches `v_semantic_drift.evidence_strength` so the same number is described
 * the same way wherever it appears.
 */
export function SampleSize({ n, unit = "documents" }: { n: number; unit?: string }) {
  const weak = n < 30;
  return (
    <span
      className="tabular text-[11px]"
      style={{ color: weak ? "var(--status-warning)" : "var(--text-tertiary)" }}
      title={
        weak
          ? `Computed from only ${n} ${unit}. Treat as indicative rather than established.`
          : `Computed from ${n} ${unit}.`
      }
    >
      n = {n.toLocaleString()}
      {weak ? " · low" : ""}
    </span>
  );
}
