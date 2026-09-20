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
