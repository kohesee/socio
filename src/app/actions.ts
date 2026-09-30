"use server";

/**
 * Server actions — the researcher's write path.
 *
 * Every action here runs as the signed-in researcher (`asAccount`), so RLS
 * decides what is permitted. None of them uses the owner connection. That is
 * what makes the policies in the RLS migration load-bearing rather than
 * decorative: a researcher
 * can validate a shift and acknowledge an alert because a policy says so, and
 * cannot touch the corpus or the model output because no policy allows it.
 */

import { revalidatePath } from "next/cache";
import { getCurrentUser, recordAudit } from "@/lib/auth";
import { asAccount } from "@/lib/db";
import { correlateWithCorrection, crossCorrelation } from "@/lib/nlp/metrics";
import type { AnalyticsPoint } from "@/lib/db/types";

export interface ActionResult {
  ok: boolean;
  message: string;
}

/**
 * Mark a detected semantic shift as reviewed by the signed-in researcher.
 *
 * This is the platform's human-in-the-loop control. The researcher is agreeing
 * that they have read the underlying documents and that the shift is real —
 * which is why the action deliberately cannot alter the score, only attest to it.
 */
export async function validateShift(shiftId: string): Promise<ActionResult> {
  const user = await getCurrentUser();
  if (!user?.researcher) {
    return { ok: false, message: "You must be a registered researcher to validate a finding." };
  }

  try {
    await asAccount(user.authUserId).query(
      `update semantic_shift_analysis
       set validated_by = $2, validated_at = now(), review_outcome = 'confirmed'
       where shift_id = $1`,
      [shiftId, user.researcher.researcher_id],
    );
  } catch (error) {
    return { ok: false, message: `Could not record validation: ${error instanceof Error ? error.message : error}` };
  }

  await recordAudit("validate_shift", "semantic_shift_analysis", shiftId);
  revalidatePath("/drift");
  revalidatePath("/");

  return { ok: true, message: "Confirmed." };
}

/**
 * Record that a flagged shift does not hold up.
 *
 * This is the half that was missing, and its absence was not cosmetic. The
 * platform could record that a researcher agreed with the detector and had
 * nowhere to put a disagreement — withdrawing a validation returned the row to
 * "nobody has looked", which is a different statement.
 *
 * Trend detection accuracy, the first KPI the specification asks for, is
 * meaningless without this: if every reviewed row is a confirmation by
 * construction then accuracy is 100% no matter how the detector performs. A
 * measurement that cannot come out badly is not measuring anything.
 */
export async function rejectShift(shiftId: string): Promise<ActionResult> {
  const user = await getCurrentUser();
  if (!user?.researcher) {
    return { ok: false, message: "You must be a registered researcher to review a finding." };
  }

  try {
    await asAccount(user.authUserId).query(
      `update semantic_shift_analysis
       set validated_by = $2, validated_at = now(), review_outcome = 'rejected'
       where shift_id = $1`,
      [shiftId, user.researcher.researcher_id],
    );
  } catch (error) {
    return { ok: false, message: `Could not record the rejection: ${error instanceof Error ? error.message : error}` };
  }

  await recordAudit("reject_shift", "semantic_shift_analysis", shiftId);
  revalidatePath("/drift");
  revalidatePath("/");

  return { ok: true, message: "Recorded as not holding up." };
}

/**
 * Withdraw a review — a researcher may reconsider.
 *
 * Clears review_outcome alongside the attestation. The consistency constraint
 * added with the KPI work requires the three columns to agree, so leaving the
 * outcome behind would fail the update rather than corrupt the row — but it
 * would also mean a withdrawn row still counted toward detection accuracy,
 * which is the more subtle error the constraint exists to prevent.
 */
export async function revokeShiftValidation(shiftId: string): Promise<ActionResult> {
  const user = await getCurrentUser();
  if (!user?.researcher) {
    return { ok: false, message: "You must be a registered researcher." };
  }

  try {
    // Only the researcher who signed off may withdraw it. Reviewing someone
    // else's attestation away is a different act and needs a different control.
    await asAccount(user.authUserId).query(
      `update semantic_shift_analysis
       set validated_by = null, validated_at = null, review_outcome = null
       where shift_id = $1 and validated_by = $2`,
      [shiftId, user.researcher.researcher_id],
    );
  } catch (error) {
    return { ok: false, message: `Could not withdraw validation: ${error instanceof Error ? error.message : error}` };
  }

  await recordAudit("revoke_shift_validation", "semantic_shift_analysis", shiftId);
  revalidatePath("/drift");

  return { ok: true, message: "Review withdrawn." };
}

export async function acknowledgeAlert(alertId: string): Promise<ActionResult> {
  const user = await getCurrentUser();
  if (!user?.researcher) {
    return { ok: false, message: "You must be a registered researcher." };
  }

  try {
    await asAccount(user.authUserId).query(
      "update real_time_alert set acknowledged_by = $2, acknowledged_at = now() where alert_id = $1",
      [alertId, user.researcher.researcher_id],
    );
  } catch (error) {
    return { ok: false, message: `Could not acknowledge: ${error instanceof Error ? error.message : error}` };
  }

  await recordAudit("acknowledge_alert", "real_time_alert", alertId);
  revalidatePath("/");
  revalidatePath("/streams");

  return { ok: true, message: "Alert acknowledged." };
}

/**
 * Test a hypothesis against the platform's own metric series.
 *
 * Correlates the two named series at the hypothesis's stated lag, records the
 * result, and returns it. Runs are append-only — a hypothesis cannot be quietly
 * re-tested until it passes, because every attempt is on the record.
 *
 * Two honest limitations, reported alongside the number rather than buried:
 * daily metric series derived from one corpus are autocorrelated, which inflates
 * apparent significance; and both series are measurements of the same documents,
 * so a correlation between them is association within one observation rather
 * than agreement between two independent ones.
 */
export async function runHypothesis(hypothesisId: string): Promise<
  ActionResult & {
    correlation?: number;
    pValue?: number;
    sampleSize?: number;
    bestLag?: number;
  }
> {
  const user = await getCurrentUser();
  if (!user?.researcher) {
    return { ok: false, message: "You must be a registered researcher to run an experiment." };
  }

  const database = asAccount(user.authUserId);

  const hypothesis = await database
    .one<{ metric_a: string; metric_b: string; lag_days: number }>(
      "select metric_a, metric_b, lag_days from research_hypothesis where hypothesis_id = $1",
      [hypothesisId],
    )
    .catch(() => null);

  if (!hypothesis) {
    return { ok: false, message: "Hypothesis not found." };
  }

  let points: AnalyticsPoint[];
  try {
    points = await database.query<AnalyticsPoint>(
      `select metric_name, metric_value, analysis_date, sample_size
       from digital_ethnography_analytics
       where metric_name = any($1::text[]) and dimension is null
       order by analysis_date`,
      [[hypothesis.metric_a, hypothesis.metric_b]],
    );
  } catch (error) {
    return { ok: false, message: `Could not read metric series: ${error instanceof Error ? error.message : error}` };
  }

  const byMetric = new Map<string, Map<string, number>>();
  for (const point of points) {
    const bucket = byMetric.get(point.metric_name) ?? new Map<string, number>();
    bucket.set(point.analysis_date, point.metric_value);
    byMetric.set(point.metric_name, bucket);
  }

  const seriesA = byMetric.get(hypothesis.metric_a);
  const seriesB = byMetric.get(hypothesis.metric_b);

  if (!seriesA || !seriesB) {
    const missing = !seriesA ? hypothesis.metric_a : hypothesis.metric_b;
    return {
      ok: false,
      message: `No data recorded for "${missing}". Run the pipeline's metrics stage first.`,
    };
  }

  // Align on the dates both series cover, applying the hypothesis's lag: B is
  // read `lag_days` after A, which is how "grassroots moves first" is tested.
  const dates = [...seriesA.keys()].sort();
  const valuesA: number[] = [];
  const valuesB: number[] = [];

  for (const date of dates) {
    const a = seriesA.get(date);
    if (a === undefined) continue;

    const laggedDate = new Date(new Date(date).getTime() + hypothesis.lag_days * 86_400_000)
      .toISOString()
      .slice(0, 10);

    const b = seriesB.get(laggedDate);
    if (b === undefined) continue;

    valuesA.push(a);
    valuesB.push(b);
  }

  if (valuesA.length < 3) {
    return {
      ok: false,
      message:
        `Only ${valuesA.length} paired observations at a ${hypothesis.lag_days}-day lag. ` +
        `At least 3 are needed, and far more before a correlation means anything.`,
    };
  }

  // Correlate, then correct for the fact that both series are daily aggregates
  // of one corpus and so carry yesterday forward. The uncorrected r is kept —
  // it is what the data says — but the verdict is decided on the effective
  // sample, which on this corpus usually demotes the result. That is correct.
  const result = correlateWithCorrection(valuesA, valuesB);

  // Also scan neighbouring lags, so the researcher can see whether the stated
  // lag is where the relationship actually peaks — or whether the hypothesis
  // picked a lag that happens to flatter it.
  const scan = crossCorrelation(valuesA, valuesB, Math.min(7, Math.floor(valuesA.length / 3)));
  const best = scan.reduce(
    (strongest, candidate) =>
      Math.abs(candidate.correlation) > Math.abs(strongest.correlation) ? candidate : strongest,
    { lag: 0, correlation: 0, pValue: 1, n: 0 },
  );

  try {
    await database.query(
      `insert into hypothesis_run
         (hypothesis_id, correlation, sample_size, window_start, window_end, p_value,
          effective_n, corrected_p_value, verdict, verdict_kind, run_by)
       values ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11)`,
      [
        hypothesisId, result.coefficient, result.n, dates[0], dates[dates.length - 1], result.pValue,
        result.effectiveN, result.correctedPValue, result.verdict, result.verdictKind,
        user.researcher.researcher_id,
      ],
    );
  } catch (error) {
    return { ok: false, message: `Could not record the run: ${error instanceof Error ? error.message : error}` };
  }

  await recordAudit("run_hypothesis", "research_hypothesis", hypothesisId, {
    correlation: result.coefficient,
    p_value: result.pValue,
    corrected_p_value: result.correctedPValue,
    n: result.n,
    effective_n: result.effectiveN,
    verdict_kind: result.verdictKind,
  });

  revalidatePath("/");

  // The lag scan is a warning, not a result. If the relationship is clearly
  // stronger at some other offset, the stated lag was probably chosen to
  // flatter the hypothesis, and the reader should be told so in the same breath
  // as the verdict rather than having to notice it.
  const lagWarning =
    Math.abs(best.correlation) > Math.abs(result.coefficient) + 0.05
      ? ` Note that the relationship is stronger at a ${best.lag}-day lag (r = ${best.correlation.toFixed(2)}), so the ${hypothesis.lag_days}-day lag in the hypothesis is not where the data peaks.`
      : "";

  return {
    ok: true,
    message: result.verdict + lagWarning,
    correlation: result.coefficient,
    pValue: result.pValue,
    sampleSize: result.n,
    bestLag: best.lag,
  };
}
