/**
 * Statistical measures backing the analytics layer.
 *
 * Everything here reports its own uncertainty. A narrative-gap number or a
 * correlation without a sample size is not a finding, and this platform exists
 * to support research claims that have to survive a viva.
 */

/**
 * Jensen-Shannon divergence between two term distributions, in bits.
 *
 * The headline "narrative gap" metric: how differently do official and public
 * language distribute their vocabulary?
 *
 * JS rather than KL because KL is asymmetric and undefined wherever one
 * distribution has mass and the other has none — which for two registers of
 * discourse is most of the vocabulary. JS is symmetric, always finite, and
 * bounded in [0, 1] when computed in base 2, so a score is interpretable
 * without reference to the corpus it came from: 0 means the two registers use
 * words identically, 1 means they share no vocabulary at all.
 */
export function jensenShannonDivergence(
  p: Map<string, number>,
  q: Map<string, number>,
): number {
  const pTotal = sum(p.values());
  const qTotal = sum(q.values());
  if (pTotal === 0 || qTotal === 0) return 0;

  const vocabulary = new Set([...p.keys(), ...q.keys()]);

  let divergence = 0;
  for (const term of vocabulary) {
    const pi = (p.get(term) ?? 0) / pTotal;
    const qi = (q.get(term) ?? 0) / qTotal;
    const mi = (pi + qi) / 2;
    if (mi === 0) continue;

    // 0·log0 is taken as 0, which is the correct limit.
    if (pi > 0) divergence += 0.5 * pi * Math.log2(pi / mi);
    if (qi > 0) divergence += 0.5 * qi * Math.log2(qi / mi);
  }

  // Clamp: floating-point error can push a mathematically-zero divergence very
  // slightly negative.
  return Math.max(0, Math.min(1, divergence));
}

/**
 * Per-term log-odds ratio with an informative Dirichlet prior
 * (Monroe, Colaresi & Quinn, 2008).
 *
 * The right tool for "which words distinguish these two groups". Raw frequency
 * differences are dominated by common words; plain log-odds are dominated by
 * rare ones. This estimator regularises towards the combined corpus and divides
 * by its own standard error, so the result is a z-score: how confidently is
 * this word associated with one side rather than the other.
 *
 * Positive z favours group A, negative favours group B. |z| > 1.96 is the
 * conventional 5% threshold.
 */
export function logOddsRatio(
  groupA: Map<string, number>,
  groupB: Map<string, number>,
  priorStrength = 0.5,
): Array<{ term: string; zScore: number; countA: number; countB: number }> {
  const vocabulary = new Set([...groupA.keys(), ...groupB.keys()]);

  const totalA = sum(groupA.values());
  const totalB = sum(groupB.values());
  const totalAll = totalA + totalB;
  if (totalAll === 0) return [];

  const results: Array<{ term: string; zScore: number; countA: number; countB: number }> = [];

  for (const term of vocabulary) {
    const countA = groupA.get(term) ?? 0;
    const countB = groupB.get(term) ?? 0;
    const countAll = countA + countB;

    // Prior mass for this term, scaled by its share of the combined corpus.
    const prior = priorStrength * (countAll / totalAll) * totalAll;
    if (prior <= 0) continue;

    const numeratorA = countA + prior;
    const numeratorB = countB + prior;
    const denominatorA = totalA + priorStrength * totalAll - numeratorA;
    const denominatorB = totalB + priorStrength * totalAll - numeratorB;

    if (denominatorA <= 0 || denominatorB <= 0) continue;

    const delta = Math.log(numeratorA / denominatorA) - Math.log(numeratorB / denominatorB);
    // Variance of the difference of two log-odds, from the delta method.
    const variance = 1 / numeratorA + 1 / numeratorB;
    if (variance <= 0) continue;

    results.push({ term, zScore: delta / Math.sqrt(variance), countA, countB });
  }

  return results.sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));
}

/**
 * z-score of the log odds ratio between two document proportions.
 *
 * "What share of A's documents contain the term, against what share of B's."
 * Haldane-smoothed (0.5 in every cell) so a term absent from one side has a
 * finite, appropriately uncertain score instead of an infinite one.
 *
 * Preferred to token log-odds wherever the claim is about how widely a term is
 * used rather than how often: one document repeating a word thirty times is
 * one voice, and token counts would record thirty.
 */
export function documentLogOdds(dfA: number, nA: number, dfB: number, nB: number, alpha = 0.5): number {
  if (nA <= 0 || nB <= 0) return 0;
  const a = dfA + alpha;
  const b = Math.max(nA - dfA, 0) + alpha;
  const c = dfB + alpha;
  const d = Math.max(nB - dfB, 0) + alpha;
  return Math.log((a / b) / (c / d)) / Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
}

export interface CorrelationResult {
  /** Pearson r in [-1, 1]. */
  coefficient: number;
  /** Two-tailed p-value under the null of zero correlation. */
  pValue: number;
  /** Number of paired observations. */
  n: number;
}

/**
 * Pearson correlation with a two-tailed significance test.
 *
 * Powers the hypothesis engine. The p-value comes from the t-statistic
 * r·√((n−2)/(1−r²)) on n−2 degrees of freedom.
 *
 * A caveat worth repeating wherever this is displayed: the series being
 * correlated here are daily aggregates of the same underlying corpus, so they
 * are autocorrelated, and autocorrelated series produce significant-looking
 * correlations far more often than the nominal 5%. The p-value is a screening
 * heuristic for which hypotheses deserve a proper look, not evidence of one.
 */
export function pearsonCorrelation(x: number[], y: number[]): CorrelationResult {
  const n = Math.min(x.length, y.length);
  if (n < 3) return { coefficient: 0, pValue: 1, n };

  const meanX = x.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const meanY = y.slice(0, n).reduce((a, b) => a + b, 0) / n;

  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;

  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }

  const denominator = Math.sqrt(varianceX * varianceY);
  // A constant series has no correlation to measure — not a correlation of zero
  // that we are confident about, but no answer at all.
  if (denominator < 1e-12) return { coefficient: 0, pValue: 1, n };

  const r = Math.max(-1, Math.min(1, covariance / denominator));

  if (Math.abs(r) >= 1) return { coefficient: r, pValue: 0, n };

  const t = r * Math.sqrt((n - 2) / (1 - r * r));
  return { coefficient: r, pValue: twoTailedTTest(Math.abs(t), n - 2), n };
}

/**
 * Cross-correlation across a range of lags.
 *
 * This is how "grassroots language moves before official language" becomes a
 * testable claim rather than an impression: correlate the two series at several
 * day offsets and see which offset maximises the relationship.
 *
 * A positive `lag` means `y` is compared against `x` from `lag` days earlier —
 * so a peak at positive lag says x leads y.
 */
export function crossCorrelation(
  x: number[],
  y: number[],
  maxLag = 14,
): Array<{ lag: number; correlation: number; pValue: number; n: number }> {
  const out: Array<{ lag: number; correlation: number; pValue: number; n: number }> = [];

  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const xSlice: number[] = [];
    const ySlice: number[] = [];

    for (let i = 0; i < x.length; i++) {
      const j = i + lag;
      if (j < 0 || j >= y.length) continue;
      xSlice.push(x[i]);
      ySlice.push(y[j]);
    }

    if (xSlice.length < 3) continue;

    const { coefficient, pValue, n } = pearsonCorrelation(xSlice, ySlice);
    out.push({ lag, correlation: coefficient, pValue, n });
  }

  return out;
}

/**
 * Two-tailed p-value for Student's t.
 *
 * Via the regularised incomplete beta function, evaluated by the continued
 * fraction in Numerical Recipes §6.4. Accurate to roughly 1e-10, which is well
 * past what any claim made on this data could justify.
 */
function twoTailedTTest(t: number, degreesOfFreedom: number): number {
  if (degreesOfFreedom <= 0) return 1;
  const x = degreesOfFreedom / (degreesOfFreedom + t * t);
  return Math.max(0, Math.min(1, incompleteBeta(x, degreesOfFreedom / 2, 0.5)));
}

function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const lnBeta =
    logGamma(a + b) - logGamma(a) - logGamma(b) +
    a * Math.log(x) + b * Math.log(1 - x);

  // The continued fraction converges quickly only on one side of the symmetry
  // point; reflect when necessary.
  if (x < (a + 1) / (a + b + 2)) {
    return (Math.exp(lnBeta) * betaContinuedFraction(x, a, b)) / a;
  }
  return 1 - (Math.exp(lnBeta) * betaContinuedFraction(1 - x, b, a)) / b;
}

function betaContinuedFraction(x: number, a: number, b: number): number {
  const MAX_ITERATIONS = 200;
  const EPS = 3e-16;
  const FPMIN = 1e-300;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITERATIONS; m++) {
    const m2 = 2 * m;

    // Even step.
    let numerator = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + numerator * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + numerator / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;

    // Odd step.
    numerator = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + numerator * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + numerator / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;

    const delta = d * c;
    h *= delta;

    if (Math.abs(delta - 1) < EPS) break;
  }

  return h;
}

/** Lanczos approximation to log Γ(x), g=7, n=9. */
function logGamma(x: number): number {
  const COEFFICIENTS = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];

  if (x < 0.5) {
    // Reflection formula, for the half-plane the series does not cover.
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }

  const z = x - 1;
  let series = COEFFICIENTS[0];
  for (let i = 1; i < COEFFICIENTS.length; i++) {
    series += COEFFICIENTS[i] / (z + i);
  }

  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(series);
}

/**
 * Exponentially time-decayed frequency.
 *
 * `popularity_score` on the lexicon table. A term that appeared 500 times last
 * year should not outrank one appearing 50 times this week, because the
 * question the column answers is "what are people saying now".
 *
 * `halfLifeDays` is the time for an occurrence's contribution to halve.
 */
export function decayedFrequency(
  occurrences: Array<{ date: Date; count: number }>,
  asOf: Date,
  halfLifeDays = 30,
): number {
  const lambda = Math.LN2 / halfLifeDays;
  let total = 0;

  for (const { date, count } of occurrences) {
    const ageDays = (asOf.getTime() - date.getTime()) / 86_400_000;
    if (ageDays < 0) continue; // future-dated rows are clock skew, not signal
    total += count * Math.exp(-lambda * ageDays);
  }

  return total;
}

/**
 * Burst detection by comparing a value against a trailing baseline.
 *
 * Returns how many standard deviations the current value sits above the mean of
 * the preceding window — the "topic explosion" and "emerging terminology"
 * alerts. A minimum baseline standard deviation is enforced so that a series
 * which has been flat at zero does not report an infinite z the moment it
 * records its first observation.
 */
export function burstScore(
  current: number,
  baseline: number[],
  minStdDev = 0.5,
): number {
  if (baseline.length < 3) return 0;

  const mean = baseline.reduce((a, b) => a + b, 0) / baseline.length;
  const variance =
    baseline.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (baseline.length - 1);
  const stdDev = Math.max(Math.sqrt(variance), minStdDev);

  return (current - mean) / stdDev;
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

// ----------------------------------------------------------------------------
// Autocorrelation and effective sample size
//
// Every panel displaying a correlation here has carried the same footnote: the
// two series are daily aggregates of one corpus, so they are autocorrelated,
// and autocorrelated series manufacture significant-looking correlations far
// more often than the nominal 5%.
//
// A footnote is not good enough. It tells a reader the number in front of them
// is untrustworthy without telling them how much, so in practice they read the
// number and skip the footnote. The correction below is old and standard
// (Bartlett 1935; Quenouille 1952; the staple of trend testing in climate
// science, where the same problem is unavoidable), and it replaces the footnote
// with an integer.
// ----------------------------------------------------------------------------

/**
 * Lag-1 autocorrelation: how much of today is predictable from yesterday.
 *
 * Near 0 means successive observations are effectively independent and the
 * ordinary p-value is fine. Near 1 means the series barely moves day to day, so
 * a hundred observations carry the information of a handful.
 */
export function lag1Autocorrelation(series: number[]): number {
  const n = series.length;
  if (n < 3) return 0;

  const mean = series.reduce((a, b) => a + b, 0) / n;

  let numerator = 0;
  let denominator = 0;

  for (let i = 0; i < n; i++) {
    const d = series[i] - mean;
    denominator += d * d;
    if (i > 0) numerator += d * (series[i - 1] - mean);
  }

  if (denominator < 1e-12) return 0;

  // Clamped below at 0: a negative lag-1 autocorrelation would *inflate* the
  // effective sample size above n under the formula, which is not a claim this
  // is willing to make. Treating it as independent is the conservative read.
  return Math.max(0, Math.min(0.99, numerator / denominator));
}

export interface EffectiveSample {
  /** Paired observations actually present. */
  n: number;
  /** Independent observations they are worth, after the correction. */
  effective: number;
  /** Lag-1 autocorrelation of each series, for display. */
  autocorrelationA: number;
  autocorrelationB: number;
}

/**
 * How many independent observations two autocorrelated series are worth.
 *
 *     n_eff = n · (1 − r₁r₂) / (1 + r₁r₂)
 *
 * with r₁, r₂ the lag-1 autocorrelations. Two series that each carry yesterday
 * forward at 0.8 give n_eff ≈ 0.22n: forty days of data worth about nine.
 *
 * Floored at 3, which is where a correlation stops being computable at all.
 */
export function effectiveSampleSize(x: number[], y: number[]): EffectiveSample {
  const n = Math.min(x.length, y.length);
  const a = lag1Autocorrelation(x.slice(0, n));
  const b = lag1Autocorrelation(y.slice(0, n));

  const product = a * b;
  const effective = Math.max(3, Math.round((n * (1 - product)) / (1 + product)));

  return {
    n,
    effective: Math.min(n, effective),
    autocorrelationA: a,
    autocorrelationB: b,
  };
}

export interface CorrectedCorrelation extends CorrelationResult {
  /** Independent observations the series are worth. */
  effectiveN: number;
  /** p-value recomputed on the effective sample. Always ≥ the naive one. */
  correctedPValue: number;
  autocorrelationA: number;
  autocorrelationB: number;
  /** What this supports, in one sentence a reader can act on. */
  verdict: string;
  /** Machine-readable form of the verdict, for styling and storage. */
  verdictKind: "unsupported" | "weak" | "worth-a-look" | "insufficient";
}

/**
 * Correlate two series and say what the result actually supports.
 *
 * The naive r is kept and reported — it is what the data says — but the p-value
 * that decides the verdict is recomputed on the effective sample. In practice
 * this demotes most results on this corpus, which is the correct outcome: a
 * platform whose whole argument is that evidence must be legible cannot then
 * present r = 0.41 on forty autocorrelated days as though it had found
 * something.
 *
 * The verdict never asserts causation, never says a hypothesis is "true", and
 * "the data does not support this" is produced as readily as anything else.
 */
export function correlateWithCorrection(x: number[], y: number[]): CorrectedCorrelation {
  const base = pearsonCorrelation(x, y);
  const sample = effectiveSampleSize(x, y);

  const r = base.coefficient;
  const effectiveN = sample.effective;

  let correctedPValue = 1;
  if (effectiveN > 2 && Math.abs(r) < 1) {
    const t = r * Math.sqrt((effectiveN - 2) / (1 - r * r));
    correctedPValue = twoTailedTTest(Math.abs(t), effectiveN - 2);
  } else if (Math.abs(r) >= 1) {
    correctedPValue = 0;
  }

  const direction = r > 0 ? "together" : "in opposite directions";
  const strength = Math.abs(r) >= 0.7 ? "strongly" : Math.abs(r) >= 0.4 ? "moderately" : "weakly";

  let verdict: string;
  let verdictKind: CorrectedCorrelation["verdictKind"];

  if (effectiveN < 8) {
    verdictKind = "insufficient";
    verdict =
      `Not enough independent data to judge. The ${sample.n} days on record move ` +
      `slowly enough to be worth about ${effectiveN} independent observations, ` +
      `which cannot separate a real relationship from chance.`;
  } else if (correctedPValue >= 0.05) {
    verdictKind = "unsupported";
    verdict =
      `The data does not support this. The two series move ${strength} ${direction} ` +
      `(r = ${r.toFixed(2)}), but across ${effectiveN} independent observations that ` +
      `is within what unrelated series do by chance.`;
  } else if (Math.abs(r) < 0.4) {
    verdictKind = "weak";
    verdict =
      `A weak relationship, more than chance but not much. The series move ${direction} ` +
      `(r = ${r.toFixed(2)}) across ${effectiveN} independent observations. ` +
      `Too slight to build a claim on by itself.`;
  } else {
    verdictKind = "worth-a-look";
    verdict =
      `Worth investigating. The two move ${strength} ${direction} (r = ${r.toFixed(2)}) ` +
      `across ${effectiveN} independent observations, which is more than chance would ` +
      `usually produce. This is a reason to read the documents, not a finding on its own.`;
  }

  return {
    ...base,
    effectiveN,
    correctedPValue,
    autocorrelationA: sample.autocorrelationA,
    autocorrelationB: sample.autocorrelationB,
    verdict,
    verdictKind,
  };
}
