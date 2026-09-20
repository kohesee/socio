"use client";

/**
 * Research hypothesis engine — the mockup's "Run Experiment" card, made real.
 *
 * The mockup's version printed a hard-coded correlation and popped an alert.
 * This one actually correlates two metric series at the stated lag and writes
 * the result to an append-only run log.
 *
 * It used to lead with `r = 0.412  p = 0.031  n = 44` and carry a footnote
 * admitting both figures were optimistic, because daily aggregates of one
 * corpus are autocorrelated and autocorrelated series manufacture
 * significant-looking correlations. That footnote was true and useless: it told
 * the reader the number was untrustworthy without saying how much, so in
 * practice the number got read and the footnote did not. Displaying a figure
 * you have just disclaimed is not caution, it is having it both ways.
 *
 * So the verdict leads, the footnote is now an integer — how many independent
 * observations the run was worth — and the coefficient sits underneath as the
 * evidence. "The data does not support this" appears as readily as anything
 * else, which for most hypotheses on this corpus is the honest answer.
 */

import { useState, useTransition } from "react";
import { runHypothesis } from "@/app/actions";
import { Badge } from "@/components/ui/Badge";
import type { ResearchHypothesis } from "@/lib/supabase/types";

type VerdictKind = "unsupported" | "weak" | "worth-a-look" | "insufficient";

type HypothesisWithRun = ResearchHypothesis & {
  latest_run: {
    correlation: number;
    p_value: number | null;
    sample_size: number;
    effective_n: number | null;
    corrected_p_value: number | null;
    verdict: string | null;
    verdict_kind: VerdictKind | null;
    ran_at: string;
  } | null;
};

/**
 * Metric keys are database identifiers. A researcher reading this panel should
 * not have to parse `lexical_diversity_grassroots` to know what was measured.
 */
const METRIC_LABELS: Record<string, string> = {
  narrative_gap_score: "how far apart the two registers are",
  lexical_diversity_state: "how varied official vocabulary is",
  lexical_diversity_grassroots: "how varied public vocabulary is",
  sentiment_state: "sentiment in official documents",
  sentiment_grassroots: "sentiment in public documents",
  topic_emergence_rate: "how fast new subjects appear",
  lexicon_growth: "how fast new public terms appear",
  corpus_volume: "how much was published",
};

function describeMetric(key: string): string {
  return METRIC_LABELS[key] ?? key.replace(/_/g, " ");
}

const VERDICT_STYLE: Record<
  VerdictKind,
  { background: string; color: string; label: string; tone: "neutral" | "accent" | "warning" }
> = {
  "worth-a-look": {
    background: "var(--accent-subtle)",
    color: "var(--accent)",
    label: "worth a look",
    tone: "accent",
  },
  weak: {
    background: "var(--surface-base)",
    color: "var(--text-secondary)",
    label: "weak",
    tone: "neutral",
  },
  unsupported: {
    background: "var(--surface-base)",
    color: "var(--text-secondary)",
    label: "not supported",
    tone: "neutral",
  },
  insufficient: {
    background: "var(--status-warning-subtle)",
    color: "var(--status-warning)",
    label: "not enough data",
    tone: "warning",
  },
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
        Both series in each test are daily aggregates of the same corpus, so
        consecutive days are not independent measurements. Each verdict is
        decided on the number of <em>independent</em> observations the data is
        worth, not the number of days on record &mdash; usually a good deal
        fewer. Nothing here establishes cause.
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
  const style = latest?.verdict_kind ? VERDICT_STYLE[latest.verdict_kind] : null;

  return (
    <li
      className="border-b px-4 py-3.5 last:border-b-0"
      style={{ borderColor: "var(--border-subtle)" }}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[12.5px] font-medium leading-snug">{hypothesis.statement}</p>
        {style ? <Badge tone={style.tone}>{style.label}</Badge> : null}
      </div>

      {/* The verdict. */}
      {latest?.verdict ? (
        <p
          className="mt-2 rounded-md px-3 py-2 text-[12px] leading-relaxed"
          style={{ background: style?.background, color: style?.color }}
        >
          {latest.verdict}
        </p>
      ) : latest ? (
        // A run predating the correction. Say so rather than silently showing r,
        // which is the presentation this rewrite exists to remove.
        <p className="mt-2 text-[11.5px]" style={{ color: "var(--text-tertiary)" }}>
          Last tested before the autocorrelation correction was added &mdash;
          re-run for a verdict.
        </p>
      ) : (
        <p className="mt-2 text-[11.5px]" style={{ color: "var(--text-tertiary)" }}>
          Not yet tested.
        </p>
      )}

      {/* What was actually compared. */}
      <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
        Compares <strong>{describeMetric(hypothesis.metric_a)}</strong> against{" "}
        <strong>{describeMetric(hypothesis.metric_b)}</strong>
        {hypothesis.lag_days !== 0
          ? `, measured ${Math.abs(hypothesis.lag_days)} days ${hypothesis.lag_days > 0 ? "later" : "earlier"}.`
          : ", on the same day."}
      </p>

      {/* The evidence. */}
      {latest ? (
        <p
          className="tabular mt-1.5 text-[11px]"
          style={{ color: "var(--text-tertiary)" }}
          title="r is the correlation coefficient. The independent count corrects the raw day count for the fact that consecutive days largely repeat each other."
        >
          r = {latest.correlation.toFixed(3)}
          {latest.corrected_p_value !== null
            ? ` · p = ${latest.corrected_p_value.toFixed(3)}`
            : ""}
          {latest.effective_n !== null
            ? ` · ${latest.sample_size} days ≈ ${latest.effective_n} independent`
            : ` · n = ${latest.sample_size}`}
        </p>
      ) : null}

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
