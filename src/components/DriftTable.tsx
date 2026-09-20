"use client";

/**
 * Semantic drift table with the validation control.
 *
 * The two collocate lists are the point of this table. The score tells a reader
 * that something changed; only the before-and-after word lists let them judge
 * whether what changed was the word's sense or merely the news.
 */

import { useState, useTransition } from "react";
import { rejectShift, revokeShiftValidation, validateShift } from "@/app/actions";
import { Badge } from "@/components/ui/Badge";
import type { SemanticDriftRow } from "@/lib/supabase/types";

type ReviewState = "unreviewed" | "confirmed" | "rejected";

export function DriftTable({
  rows,
  canValidate,
}: {
  rows: SemanticDriftRow[];
  canValidate: boolean;
}) {
  const [pending, startTransition] = useTransition();
  /**
   * Optimistic review state, three-valued.
   *
   * It used to be a boolean, which is exactly the shape of the problem: a
   * researcher could agree with the detector or say nothing, and disagreement
   * had nowhere to go. Trend detection accuracy — the specification's first
   * KPI — is confirmed / (confirmed + rejected), and with no way to record a
   * rejection it was pinned at 100% however badly the detector performed.
   */
  const [overrides, setOverrides] = useState<Map<string, ReviewState>>(new Map());
  const [error, setError] = useState<string | null>(null);

  function review(row: SemanticDriftRow, next: ReviewState) {
    startTransition(async () => {
      setError(null);
      const result =
        next === "confirmed"
          ? await validateShift(row.shift_id)
          : next === "rejected"
            ? await rejectShift(row.shift_id)
            : await revokeShiftValidation(row.shift_id);

      if (result.ok) {
        setOverrides((previous) => new Map(previous).set(row.shift_id, next));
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
          className="mx-4 mt-3 rounded-md px-3 py-2 text-sm"
          style={{ background: "var(--status-danger-subtle)", color: "var(--status-danger)" }}
        >
          {error}
        </p>
      ) : null}

      <table className="data">
        <thead>
          <tr>
            <th>Term</th>
            <th>Was used in</th>
            <th>Now used in</th>
            <th className="text-right">Score</th>
            <th className="text-right">Occurrences</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const state: ReviewState =
              overrides.get(row.shift_id) ??
              (row.review_outcome ?? (row.is_validated ? "confirmed" : "unreviewed"));
            const combined = row.baseline_occurrences + row.current_occurrences;

            return (
              <tr key={row.shift_id}>
                <td>
                  <span className="text-md font-semibold">{row.term}</span>
                  {row.region ? (
                    <div className="text-xs" style={{ color: "var(--text-tertiary)" }}>
                      {row.region}
                    </div>
                  ) : null}
                </td>

                <td className="max-w-[220px]">
                  <Sense text={row.original_context} muted />
                </td>

                <td className="max-w-[220px]">
                  <Sense text={row.new_context} />
                </td>

                <td className="tabular text-right">
                  <span className="text-md font-semibold">{row.shift_score.toFixed(3)}</span>
                  <div className="mt-1">
                    <ScoreBar score={row.shift_score} />
                  </div>
                </td>

                <td className="tabular text-right text-sm" style={{ color: "var(--text-secondary)" }}>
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
                  {state === "confirmed" ? (
                    <div>
                      <Badge tone="success">Confirmed</Badge>
                      {row.validated_by_name ? (
                        <div className="mt-0.5 text-2xs" style={{ color: "var(--text-tertiary)" }}>
                          {row.validated_by_name}
                        </div>
                      ) : null}
                      {canValidate ? (
                        <button
                          type="button"
                          onClick={() => review(row, "unreviewed")}
                          disabled={pending}
                          className="mt-1 text-xs underline disabled:opacity-60"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          Withdraw
                        </button>
                      ) : null}
                    </div>
                  ) : state === "rejected" ? (
                    <div>
                      <Badge tone="danger" title="A researcher read the documents and judged this shift spurious. Counts against trend detection accuracy.">
                        Did not hold up
                      </Badge>
                      {row.validated_by_name ? (
                        <div className="mt-0.5 text-2xs" style={{ color: "var(--text-tertiary)" }}>
                          {row.validated_by_name}
                        </div>
                      ) : null}
                      {canValidate ? (
                        <button
                          type="button"
                          onClick={() => review(row, "unreviewed")}
                          disabled={pending}
                          className="mt-1 text-xs underline disabled:opacity-60"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          Withdraw
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div>
                      <Badge tone="neutral" title="No researcher has reviewed the underlying documents.">
                        Unreviewed
                      </Badge>
                      {canValidate ? (
                        <div className="mt-1 flex gap-1">
                          <button
                            type="button"
                            onClick={() => review(row, "confirmed")}
                            disabled={pending}
                            className="btn btn-secondary btn-sm disabled:opacity-60"
                            title="Confirms you have read the underlying documents and agree the shift is real. Recorded against your name in the audit log."
                          >
                            Holds up
                          </button>
                          <button
                            type="button"
                            onClick={() => review(row, "rejected")}
                            disabled={pending}
                            className="btn btn-secondary btn-sm disabled:opacity-60"
                            title="Records that the documents do not support this shift. This is what makes trend detection accuracy a measurement rather than a tautology."
                          >
                            Does not
                          </button>
                        </div>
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

/**
 * One side of a shift: the named subject, with its collocates beneath.
 *
 * The pipeline stores these as `Used in "Subject" · collocate, collocate, …`.
 * Splitting them lets the subject name carry the weight — that is what a reader
 * takes away — while the collocates stay visible as the evidence for it. A
 * confident label with nothing under it would be exactly the kind of assertion
 * this platform is not entitled to make.
 */
function Sense({ text, muted = false }: { text: string | null; muted?: boolean }) {
  if (!text) return <span style={{ color: "var(--text-tertiary)" }}>—</span>;

  const separator = text.indexOf(" · ");
  const heading = separator === -1 ? null : text.slice(0, separator);
  const collocates = separator === -1 ? text : text.slice(separator + 3);

  const located = heading !== null && heading !== "No matching subject";

  return (
    <div>
      {heading ? (
        <p
          className="text-sm font-medium"
          style={{
            color: located
              ? muted
                ? "var(--text-secondary)"
                : "var(--text-primary)"
              : "var(--text-tertiary)",
          }}
        >
          {located ? heading : "No matching subject"}
        </p>
      ) : null}
      <p className="mt-0.5 text-xs leading-snug" style={{ color: "var(--text-tertiary)" }}>
        {collocates}
      </p>
    </div>
  );
}
