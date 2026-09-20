"use client";

/**
 * Research hypothesis engine — the mockup's "Run Experiment" card, made real.
 *
 * The mockup's version printed a hard-coded correlation and popped an alert.
 * This one actually correlates two metric series at the stated lag, writes the
 * result to an append-only run log, and shows the p-value and sample size
 * alongside the coefficient.
 *
 * It also states the caveats in the panel rather than in documentation nobody
 * opens. A correlation between two daily series derived from the same corpus is
 * a weaker thing than it looks, and a research tool that displays r = 0.78
 * without saying so is inviting a bad claim.
 */

import { useState, useTransition } from "react";
import { runHypothesis } from "@/app/actions";
import { Badge } from "@/components/ui/Badge";
import type { ResearchHypothesis } from "@/lib/supabase/types";

type HypothesisWithRun = ResearchHypothesis & {
  latest_run: {
    correlation: number;
    p_value: number | null;
    sample_size: number;
    ran_at: string;
  } | null;
};

export function HypothesisPanel({ hypotheses }: { hypotheses: HypothesisWithRun[] }) {
  if (hypotheses.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-[12px]" style={{ color: "var(--text-tertiary)" }}>
        No hypotheses registered.
      </p>
    );
  }

  return (
    <div>
      <ul>
        {hypotheses.map((hypothesis) => (
          <HypothesisRow key={hypothesis.hypothesis_id} hypothesis={hypothesis} />
        ))}
      </ul>
      <p
        className="border-t px-4 py-2.5 text-[11px] leading-relaxed"
        style={{ borderColor: "var(--border-subtle)", color: "var(--text-tertiary)" }}
      >
        Both series in each test are daily aggregates of the same corpus, so they
        are autocorrelated and not independent measurements. Treat p-values as a
        screen for which hypotheses deserve a proper look, not as evidence.
      </p>
    </div>
  );
}

function HypothesisRow({ hypothesis }: { hypothesis: HypothesisWithRun }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  function onRun() {
    startTransition(async () => {
      setResult(await runHypothesis(hypothesis.hypothesis_id));
    });
  }

  const latest = hypothesis.latest_run;

  return (
    <li
      className="border-b px-4 py-3.5 last:border-b-0"
      style={{ borderColor: "var(--border-subtle)" }}
    >
      <p className="text-[12.5px] font-medium leading-snug">{hypothesis.statement}</p>

      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]" style={{ color: "var(--text-tertiary)" }}>
        <code>{hypothesis.metric_a}</code>
        <span>vs</span>
        <code>{hypothesis.metric_b}</code>
        {hypothesis.lag_days !== 0 ? <Badge tone="neutral">{hypothesis.lag_days}d lag</Badge> : null}
      </p>

      {latest ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-3">
          <span className="tabular text-[13px] font-semibold">
            r = {latest.correlation.toFixed(3)}
          </span>
          {latest.p_value !== null ? (
            <Badge
              tone={latest.p_value < 0.05 ? "accent" : "neutral"}
              title={
                latest.p_value < 0.05
                  ? "Below the conventional 0.05 threshold — but see the caveat below this panel."
                  : "Not significant at the conventional 0.05 threshold."
              }
            >
              p = {latest.p_value.toFixed(3)}
            </Badge>
          ) : null}
          <span className="tabular text-[11px]" style={{ color: latest.sample_size < 10 ? "var(--status-warning)" : "var(--text-tertiary)" }}>
            n = {latest.sample_size}
            {latest.sample_size < 10 ? " · too few to interpret" : ""}
          </span>
        </div>
      ) : (
        <p className="mt-2 text-[11.5px]" style={{ color: "var(--text-tertiary)" }}>
          Not yet tested.
        </p>
      )}

      {result ? (
        <p
          className="mt-2 rounded-md px-2.5 py-1.5 text-[11.5px] leading-relaxed"
          style={{
            background: result.ok ? "var(--status-info-subtle)" : "var(--status-warning-subtle)",
            color: result.ok ? "var(--status-info)" : "var(--status-warning)",
          }}
        >
          {result.message}
        </p>
      ) : null}

      <button
        type="button"
        onClick={onRun}
        disabled={pending}
        className="mt-2.5 rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors disabled:opacity-60"
        style={{
          borderColor: "var(--border-default)",
          background: "var(--surface-base)",
          color: "var(--text-secondary)",
        }}
      >
        {pending ? "Running…" : latest ? "Re-run" : "Run experiment"}
      </button>
    </li>
  );
}
