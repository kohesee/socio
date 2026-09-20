/**
 * The specification's Expected Outcomes, on the dashboard.
 *
 * Section 8 of the brief pairs five outcomes with five KPIs. What the dashboard
 * showed instead was live sources, corpus size, active topics, words shifting
 * and open alerts — operational counters. Those say whether the pipeline is
 * running. They do not say whether the platform achieved what it was
 * commissioned to achieve, and that is what the brief asks to be shown.
 *
 * Each tile states the outcome it serves, because a KPI without its outcome is
 * a number nobody can act on — which is the failure this whole platform has
 * been corrected for twice already.
 *
 * Every figure carries its sample. Where the sample is too small the tile says
 * so instead of printing the number: "100% accurate" over three adjudicated
 * findings is worse than no figure at all, because it looks like evidence.
 */

import Link from "next/link";
import type { SpecKpi } from "@/lib/supabase/types";

/**
 * Manual close-reading rate for qualitative coding, in words per minute.
 *
 * This is the one estimate on the strip and it is labelled as one wherever it
 * appears. Ordinary silent reading runs 200-260 wpm; coding a transcript —
 * reading, re-reading, tagging — is far slower, and 120 wpm is a deliberately
 * conservative figure for it. Conservative means it understates the saving: a
 * faster assumed reader makes the platform look better, so the number is
 * chosen to make the claim harder to dispute rather than larger.
 */
const MANUAL_CODING_WPM = 120;

/** Below this many adjudicated findings, accuracy is not reported. */
const MIN_ADJUDICATED = 10;

export function SpecKpiStrip({ kpi }: { kpi: SpecKpi | null }) {
  if (!kpi) {
    return (
      <div
        className="rounded-lg border px-4 py-3 text-sm"
        style={{ borderColor: "var(--border-subtle)", color: "var(--text-tertiary)" }}
      >
        Outcome measures are unavailable — the analytics view returned nothing.
      </div>
    );
  }

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <p className="eyebrow">Expected outcomes</p>
        <p className="text-2xs" style={{ color: "var(--text-tertiary)" }}>
          The five measures the project specification asks for
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <TrendAccuracy kpi={kpi} />
        <TimeReduction kpi={kpi} />
        <NarrativeAlignment kpi={kpi} />
        <EmergingTopics kpi={kpi} />
        <RegionalLexicon kpi={kpi} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Tile({
  outcome,
  kpi,
  value,
  unit,
  detail,
  tone = "accent",
  href,
}: {
  outcome: string;
  kpi: string;
  value: string;
  unit?: string;
  detail: React.ReactNode;
  tone?: "accent" | "warning" | "neutral";
  href?: string;
}) {
  const colour =
    tone === "warning"
      ? "var(--status-warning)"
      : tone === "neutral"
        ? "var(--text-tertiary)"
        : "var(--accent)";

  const body = (
    <div className="card h-full">
      <div className="flex h-full flex-col px-4 py-3.5">
        <p className="eyebrow" title={`Specification outcome: ${outcome}`}>
          {kpi}
        </p>

        <div className="mt-1.5 flex items-baseline gap-1">
          <span className="figure text-3xl font-semibold" style={{ color: colour }}>
            {value}
          </span>
          {unit ? (
            <span className="text-sm font-medium" style={{ color: colour }}>
              {unit}
            </span>
          ) : null}
        </div>

        <p
          className="mt-1.5 text-2xs leading-snug"
          style={{ color: "var(--text-tertiary)" }}
        >
          {detail}
        </p>

        <p
          className="mt-auto pt-2 text-2xs italic"
          style={{ color: "var(--text-tertiary)", opacity: 0.85 }}
        >
          {outcome}
        </p>
      </div>
    </div>
  );

  return href ? (
    <Link href={href} className="no-underline">
      {body}
    </Link>
  ) : (
    body
  );
}

/** KPI 1 · Trend detection accuracy. */
function TrendAccuracy({ kpi }: { kpi: SpecKpi }) {
  const enough = kpi.trend_reviewed >= MIN_ADJUDICATED;
  const pct =
    kpi.trend_detection_accuracy !== null
      ? Math.round(kpi.trend_detection_accuracy * 100)
      : null;

  return (
    <Tile
      outcome="Understand cultural changes"
      kpi="Trend detection accuracy"
      value={enough && pct !== null ? `${pct}` : "—"}
      unit={enough && pct !== null ? "%" : undefined}
      tone={enough ? (pct !== null && pct >= 70 ? "accent" : "warning") : "neutral"}
      href="/drift"
      detail={
        enough ? (
          <>
            {kpi.trend_confirmed} of {kpi.trend_reviewed} reviewed shifts held up.
            Precision against researcher judgement, not recall — nothing here
            knows what the detector missed.
          </>
        ) : (
          <>
            Needs {MIN_ADJUDICATED} adjudicated findings; {kpi.trend_reviewed} so
            far, of {kpi.trend_detected} detected. Review shifts to populate this.
          </>
        )
      }
    />
  );
}

/** KPI 2 · Research time reduction. */
function TimeReduction({ kpi }: { kpi: SpecKpi }) {
  const manualMinutes = kpi.corpus_words / MANUAL_CODING_WPM;
  const machineMinutes = kpi.machine_seconds / 60;

  // Guard the ratio: a corpus that has not been processed yet would divide by
  // roughly zero and report an absurd multiple.
  const ready = machineMinutes > 0.01 && kpi.corpus_words > 0;
  const factor = ready ? manualMinutes / machineMinutes : 0;
  const manualHours = manualMinutes / 60;

  return (
    <Tile
      outcome="Faster social research"
      kpi="Research time reduction"
      value={ready ? `${factor < 100 ? factor.toFixed(0) : Math.round(factor / 10) * 10}` : "—"}
      unit={ready ? "×" : undefined}
      detail={
        ready ? (
          <>
            {kpi.documents.toLocaleString()} documents analysed in{" "}
            {machineMinutes < 1
              ? `${kpi.machine_seconds.toFixed(0)}s`
              : `${machineMinutes.toFixed(0)} min`}
            . Reading and coding the same {Math.round(kpi.corpus_words / 1000)}k
            words by hand is an estimated {manualHours.toFixed(0)} hours at{" "}
            {MANUAL_CODING_WPM} wpm. Compares reading time only — interpreting
            the output is still the researcher&rsquo;s work.
          </>
        ) : (
          <>Nothing processed yet — run the pipeline.</>
        )
      }
    />
  );
}

/** KPI 3 · Narrative alignment score. */
function NarrativeAlignment({ kpi }: { kpi: SpecKpi }) {
  const score = kpi.narrative_alignment_score;

  return (
    <Tile
      outcome="Better communication strategy"
      kpi="Narrative alignment"
      value={score !== null ? score.toFixed(2) : "—"}
      tone={score !== null && score < 0.3 ? "warning" : "accent"}
      href="/narrative-gap"
      detail={
        score !== null ? (
          <>
            1 = officials and the public use vocabulary identically, 0 = they
            share none. From {kpi.alignment_sample_size ?? 0} documents on{" "}
            {kpi.alignment_date}.
          </>
        ) : (
          <>Needs a window with both registers present.</>
        )
      }
    />
  );
}

/** KPI 4 · Emerging topic identification. */
function EmergingTopics({ kpi }: { kpi: SpecKpi }) {
  return (
    <Tile
      outcome="Early issue detection"
      kpi="Emerging topics identified"
      value={`${kpi.emerged_persisting}`}
      tone="accent"
      href="/topics"
      detail={
        <>
          Subjects that appeared after the first window <em>and</em> persisted
          into a later one. {kpi.emerged_total - kpi.emerged_persisting} more
          appeared once and did not return; those are sampling noise, not issues.
        </>
      }
    />
  );
}

/** KPI 5 · Regional lexicon mapping. */
function RegionalLexicon({ kpi }: { kpi: SpecKpi }) {
  const pct =
    kpi.regional_terms_total > 0
      ? Math.round((kpi.regional_terms_mapped / kpi.regional_terms_total) * 100)
      : 0;

  return (
    <Tile
      outcome="Language preservation"
      kpi="Regional lexicon mapped"
      value={`${kpi.regional_terms_mapped}`}
      tone={kpi.regional_terms_mapped > 0 ? "accent" : "neutral"}
      detail={
        kpi.regional_terms_mapped > 0 ? (
          <>
            Of {kpi.regional_terms_total} public terms, {pct}% are used
            predominantly in one of {kpi.regions_covered} regions. The rest are
            shared vocabulary and are deliberately left unattributed.
          </>
        ) : (
          <>
            No term yet concentrates in a single region strongly enough to
            attribute. Needs sources tagged with distinct regions.
          </>
        )
      }
    />
  );
}
