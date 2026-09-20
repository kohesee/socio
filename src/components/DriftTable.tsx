"use client";

/**
 * Semantic drift table with the validation control.
 *
 * The two collocate lists are the point of this table. The score tells a reader
 * that something changed; only the before-and-after word lists let them judge
 * whether what changed was the word's sense or merely the news.
 */

import { useState, useTransition } from "react";
import { revokeShiftValidation, validateShift } from "@/app/actions";
import { Badge } from "@/components/ui/Badge";
import type { SemanticDriftRow } from "@/lib/supabase/types";

export function DriftTable({
  rows,
  canValidate,
}: {
  rows: SemanticDriftRow[];
  canValidate: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());
  const [error, setError] = useState<string | null>(null);

  function toggle(row: SemanticDriftRow, currentlyValidated: boolean) {
    startTransition(async () => {
      setError(null);
      const result = currentlyValidated
        ? await revokeShiftValidation(row.shift_id)
        : await validateShift(row.shift_id);

      if (result.ok) {
        setOverrides((previous) => new Map(previous).set(row.shift_id, !currentlyValidated));
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <div>
      {error ? (
        <p
          role="alert"
          className="mx-4 mt-3 rounded-md px-3 py-2 text-[12px]"
          style={{ background: "var(--status-danger-subtle)", color: "var(--status-danger)" }}
        >
          {error}
        </p>
      ) : null}

      <table className="data">
        <thead>
          <tr>
            <th>Term</th>
            <th>Previously alongside</th>
            <th>Now alongside</th>
            <th className="text-right">Score</th>
            <th className="text-right">Occurrences</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const isValidated = overrides.get(row.shift_id) ?? row.is_validated;
            const combined = row.baseline_occurrences + row.current_occurrences;

            return (
              <tr key={row.shift_id}>
                <td>
                  <span className="text-[13.5px] font-semibold">{row.term}</span>
                  {row.region ? (
                    <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                      {row.region}
                    </div>
                  ) : null}
                </td>

                <td className="max-w-[220px] text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                  {stripPrefix(row.original_context)}
                </td>

                <td className="max-w-[220px] text-[12px]" style={{ color: "var(--text-secondary)" }}>
                  {stripPrefix(row.new_context)}
                </td>

                <td className="tabular text-right">
                  <span className="text-[13px] font-semibold">{row.shift_score.toFixed(3)}</span>
                  <div className="mt-1">
                    <ScoreBar score={row.shift_score} />
                  </div>
                </td>

                <td className="tabular text-right text-[12px]" style={{ color: "var(--text-secondary)" }}>
                  {row.baseline_occurrences} → {row.current_occurrences}
                  <div className="mt-0.5">
                    <Badge
                      tone={
                        row.evidence_strength === "strong"
                          ? "success"
                          : row.evidence_strength === "moderate"
                            ? "neutral"
                            : "warning"
                      }
                      title={`${combined} combined occurrences. Under 30 is graded low, under 150 moderate.`}
                    >
                      {row.evidence_strength}
                    </Badge>
                  </div>
                </td>

                <td>
                  {isValidated ? (
                    <div>
                      <Badge tone="success">Validated</Badge>
                      {row.validated_by_name ? (
                        <div className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-tertiary)" }}>
                          {row.validated_by_name}
                        </div>
                      ) : null}
                      {canValidate ? (
                        <button
                          type="button"
                          onClick={() => toggle(row, true)}
                          disabled={pending}
                          className="mt-1 text-[11px] underline disabled:opacity-60"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          Withdraw
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div>
                      <Badge tone="neutral" title="No researcher has reviewed the underlying documents.">
                        Provisional
                      </Badge>
                      {canValidate ? (
                        <button
                          type="button"
                          onClick={() => toggle(row, false)}
                          disabled={pending}
                          className="mt-1 block rounded-md border px-2 py-0.5 text-[11px] font-medium disabled:opacity-60"
                          style={{
                            borderColor: "var(--border-default)",
                            background: "var(--surface-base)",
                            color: "var(--text-secondary)",
                          }}
                          title="Confirms you have read the underlying documents and agree the shift is real. Recorded against your name in the audit log."
                        >
                          Validate
                        </button>
                      ) : null}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Proportional bar for the score, capped at 1.0 where scores stop being informative. */
function ScoreBar({ score }: { score: number }) {
  const width = Math.min(score, 1) * 100;
  return (
    <div
      className="h-1 w-14 overflow-hidden rounded-full"
      style={{ background: "var(--surface-sunken)" }}
      aria-hidden
    >
      <div
        className="h-full rounded-full"
        style={{
          width: `${width}%`,
          background: score >= 0.6 ? "var(--register-grassroots)" : "var(--accent)",
        }}
      />
    </div>
  );
}

function stripPrefix(text: string | null): string {
  if (!text) return "—";
  return text.replace(/^(Previously appeared alongside|Now appears alongside|Associated with):\s*/, "");
}
