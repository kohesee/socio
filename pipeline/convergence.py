"""Calibrated usage-type distances, and who moves toward whom.

The research question this module answers: when the state and the public use
the same word, do they mean the same thing — and when their meanings converge,
which side moves first?

── Setting ─────────────────────────────────────────────────────────────────────

For one word, every occurrence has been assigned a *usage type* (see
senses.py): a cluster of its contextual embeddings, induced once over all
occurrences from both registers and all weeks so that the two registers are
described in the same coordinates. What this module sees, per word, is a list
of occurrences, each with a register, a week and a usage-type label.

From that, p(r, w) — the distribution over usage types of register r in week w —
and three measurements:

  gap        d(p(state, w), p(public, w))             do they mean the same thing
  drift      d(p(r, w),     p(r, w − 1))              is one side's usage moving
  direction  cov(Δstate(w), Δpublic(w − 1))          who follows whom
           − cov(Δpublic(w), Δstate(w − 1))

── Why every distance is calibrated ────────────────────────────────────────────

A distance between two *samples* of occurrences is biased upward by sampling
alone: two samples of 12 occurrences drawn from one distribution are never
identical, and their Jensen–Shannon divergence is positive in expectation. The
bias grows as samples shrink, and official text is the smaller side on every
word. Measured on the platform's real corpus, the equivalent problem in the
static-embedding drift detector made the median word "drift" 0.74 between two
halves of the same week — an uncalibrated distance is mostly a statement about
sample size.

So each distance is reported against its own permutation null: pool the two
samples' labels, reshuffle them into samples of the original sizes, and
recompute. The calibrated distance is the observed value minus the mean of that
null, and the p-value is the share of null draws at least as large (Phipson &
Smyth 2010, with the +1 correction).

── Why direction is measured this way ──────────────────────────────────────────

Four estimators were built and three rejected, each by the simulation study in
tests/test_convergence.py. The reasons are part of the method, because each
failure is a confound that real data contains.

1. Error-correction regression: each register's week-on-week change on the
   previous week's gap to the other. Sampling noise alone produces a positive
   slope (regression to the mean), larger for the noisier register — so the
   state, with fewer occurrences, "follows" the public by construction.

2. Lagged cross-distance asymmetry, d(public_w, state_{w−1}) −
   d(state_w, public_{w−1}). Rejected 43% of null corpora: when both registers
   respond to one driver *at the same time* but one responds more weakly, the
   more volatile register's future drifts further from anything, and that
   reads as lag. Rogosa's (1980) critique of cross-lagged panel correlation —
   differential stability masquerading as causal order.

3. Relative predictive gain (own past vs the other's past, Granger-style) with
   an exactly unbiased quadratic distance. Unbiased only if the shared driver
   is a martingale in share space. Real usage shares mean-revert, and the
   reversion correlates with the gap: 55% of null corpora rejected. Plain
   Granger regression fails the same way — a noisy synchronous follower of a
   predictable driver is "Granger-caused" by it.

The estimator used is the time-reversal asymmetry of the cross-covariance of
week-on-week *changes* in usage-type shares, pooled over a word's usage types:

    T(w) = Σ_k [ Δs_k(w)·Δp_k(w−1) − Δp_k(w)·Δs_k(w−1) ]

where s_k, p_k are the state's and public's shares of usage type k and
Δx(w) = x(w) − x(w−1). What each confound contributes:

  · Synchronous coupling of any strength, s = λ·p + η: both cross-covariances
    equal λ·γ(1), with γ the autocovariance of the public's changes, so they
    cancel — whatever λ, whatever the state's own noise η.
  · A persistent gap between the registers: removed by differencing.
  · Mean reversion or any other dynamics of a shared driver: enters both terms
    through the same even autocovariance, and cancels.
  · Sampling noise: the two registers are sampled independently, so every
    noise-by-noise product has mean zero. No calibration is needed.
  · A real lag, s(w) = λ·p(w−1): the first term is λ·γ(0), the second λ·γ(2),
    and γ(0) > γ(2) for any process with decaying memory.

Positive T means the state's changes follow the public's earlier changes more
than the reverse: **the public leads**. Significance is by randomisation: under
the null the registers are exchangeable, exchanging them negates a word's T,
and the corpus mean is tested against random sign flips at the word level
(words, not weeks, are the unit, because a word's weeks share its usage types).
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

# ── Distances ───────────────────────────────────────────────────────────────


def jsd(p: np.ndarray, q: np.ndarray) -> float:
    """Jensen–Shannon divergence in bits: 0 identical, 1 disjoint."""
    p = np.asarray(p, dtype=np.float64)
    q = np.asarray(q, dtype=np.float64)
    p = p / p.sum()
    q = q / q.sum()
    m = 0.5 * (p + q)

    def kl(a: np.ndarray, b: np.ndarray) -> float:
        mask = a > 0
        return float(np.sum(a[mask] * np.log2(a[mask] / b[mask])))

    return 0.5 * kl(p, m) + 0.5 * kl(q, m)


def unbiased_sq_distance(labels_a: np.ndarray, labels_b: np.ndarray, k: int) -> float:
    """Unbiased estimate of |x_a − x_b|² between two samples' true share vectors.

    Squared Euclidean distance between the empirical shares is biased upward by
    (1 − |x_a|²)/n_a + (1 − |x_b|²)/n_b. Each squared norm is replaced by its
    unbiased estimate (n|x̂|² − 1)/(n − 1), and the independent samples' inner
    product is already unbiased. Can come out slightly negative when the true
    distance is near zero, as unbiased estimators of non-negative quantities do;
    that is kept rather than clipped, since clipping would reintroduce the bias.
    """
    n_a, n_b = len(labels_a), len(labels_b)
    if n_a < 2 or n_b < 2:
        raise ValueError("each sample needs at least two occurrences")
    x_a = np.bincount(labels_a, minlength=k) / n_a
    x_b = np.bincount(labels_b, minlength=k) / n_b
    norm_a = (n_a * float(x_a @ x_a) - 1.0) / (n_a - 1)
    norm_b = (n_b * float(x_b @ x_b) - 1.0) / (n_b - 1)
    return norm_a + norm_b - 2.0 * float(x_a @ x_b)


def _jsd_rows(p: np.ndarray, q: np.ndarray) -> np.ndarray:
    """JSD for each row pair of two (n, k) count matrices, vectorised."""
    p = p / p.sum(axis=1, keepdims=True)
    q = q / q.sum(axis=1, keepdims=True)
    m = 0.5 * (p + q)
    with np.errstate(divide="ignore", invalid="ignore"):
        a = np.where(p > 0, p * np.log2(p / m), 0.0)
        b = np.where(q > 0, q * np.log2(q / m), 0.0)
    return 0.5 * a.sum(axis=1) + 0.5 * b.sum(axis=1)


@dataclass
class Calibrated:
    """A distance between two samples, against its own permutation null."""

    observed: float
    null_mean: float
    null_sd: float
    #: Share of null draws at least as large as observed, with the +1 correction.
    p_value: float
    n_a: int
    n_b: int

    @property
    def excess(self) -> float:
        """Observed minus what sampling alone produces. The calibrated distance."""
        return self.observed - self.null_mean


def calibrated_jsd(
    labels_a: np.ndarray,
    labels_b: np.ndarray,
    k: int,
    rng: np.random.Generator,
    permutations: int = 200,
) -> Calibrated:
    """JSD between two samples of usage-type labels, with a permutation null."""
    labels_a = np.asarray(labels_a, dtype=np.int64)
    labels_b = np.asarray(labels_b, dtype=np.int64)
    n_a, n_b = len(labels_a), len(labels_b)

    observed = jsd(np.bincount(labels_a, minlength=k) + 0.0, np.bincount(labels_b, minlength=k) + 0.0)

    pooled = np.concatenate([labels_a, labels_b])
    # All permutations at once: each row is a shuffle of the pooled labels, the
    # first n_a columns form sample A and the rest sample B.
    order = np.argsort(rng.random((permutations, n_a + n_b)), axis=1)
    shuffled = pooled[order]
    counts_a = np.zeros((permutations, k))
    counts_b = np.zeros((permutations, k))
    rows = np.arange(permutations)[:, None]
    np.add.at(counts_a, (np.broadcast_to(rows, (permutations, n_a)), shuffled[:, :n_a]), 1.0)
    np.add.at(counts_b, (np.broadcast_to(rows, (permutations, n_b)), shuffled[:, n_a:]), 1.0)
    null = _jsd_rows(counts_a, counts_b)

    return Calibrated(
        observed=observed,
        null_mean=float(null.mean()),
        null_sd=float(null.std(ddof=1)) if permutations > 1 else 0.0,
        p_value=float((1 + np.sum(null >= observed - 1e-12)) / (permutations + 1)),
        n_a=n_a,
        n_b=n_b,
    )


# ── A word's occurrences ────────────────────────────────────────────────────


@dataclass
class WordUsage:
    """Every analysed occurrence of one word: register, week and usage type."""

    term: str
    #: Number of usage types induced for this word.
    k: int
    registers: np.ndarray  # str, "state" | "grassroots"
    weeks: np.ndarray      # int, week index from corpus start
    labels: np.ndarray     # int, usage type in [0, k)

    def sample(self, register: str, week: int) -> np.ndarray:
        mask = (self.registers == register) & (self.weeks == week)
        return self.labels[mask]


@dataclass
class WeekMeasure:
    week: int
    value: Calibrated


@dataclass
class DirectionTerm:
    """One word's time-reversal asymmetry of cross-covariance of changes."""

    term: str
    #: Mean of T(w) over the weeks where it could be measured.
    asymmetry: float
    #: Per-week T(w), for inspection and for the bootstrap interval.
    per_week: list[tuple[int, float]] = field(default_factory=list)
    ci_low: float = float("nan")
    ci_high: float = float("nan")

    @property
    def weeks(self) -> int:
        return len(self.per_week)


MIN_SAMPLE = 8
"""Occurrences a register needs in a week before its distribution is compared.

Below this a usage-type distribution is a handful of labels, and even a
calibrated distance between two such handfuls is too noisy to say anything.
"""


def gaps(word: WordUsage, rng: np.random.Generator, permutations: int = 200) -> list[WeekMeasure]:
    """Calibrated state–public distance for each week both registers are measurable."""
    out: list[WeekMeasure] = []
    for week in np.unique(word.weeks):
        a, b = word.sample("state", int(week)), word.sample("grassroots", int(week))
        if len(a) >= MIN_SAMPLE and len(b) >= MIN_SAMPLE:
            out.append(WeekMeasure(int(week), calibrated_jsd(a, b, word.k, rng, permutations)))
    return out


def drifts(
    word: WordUsage, register: str, rng: np.random.Generator, permutations: int = 200
) -> list[WeekMeasure]:
    """Calibrated week-on-week change in one register's usage."""
    out: list[WeekMeasure] = []
    weeks = sorted(int(w) for w in np.unique(word.weeks))
    for week in weeks[1:]:
        a, b = word.sample(register, week - 1), word.sample(register, week)
        if len(a) >= MIN_SAMPLE and len(b) >= MIN_SAMPLE:
            out.append(WeekMeasure(week, calibrated_jsd(a, b, word.k, rng, permutations)))
    return out


def _shares(labels: np.ndarray, k: int) -> np.ndarray:
    return np.bincount(labels, minlength=k) / len(labels)


def direction(
    word: WordUsage,
    rng: np.random.Generator,
    bootstrap: int = 500,
) -> DirectionTerm | None:
    """Time-reversal asymmetry of cross-covariance of changes. Positive: public leads.

    Needs three consecutive measurable weeks (w−2, w−1, w) in both registers
    for each term of the sum, since a change at w−1 needs week w−2.
    """
    weeks = sorted(int(w) for w in np.unique(word.weeks))
    shares: dict[tuple[str, int], np.ndarray] = {}
    for week in weeks:
        for register in ("state", "grassroots"):
            sample = word.sample(register, week)
            if len(sample) >= MIN_SAMPLE:
                shares[(register, week)] = _shares(sample, word.k)

    def change(register: str, week: int) -> np.ndarray | None:
        now, before = shares.get((register, week)), shares.get((register, week - 1))
        return None if now is None or before is None else now - before

    per_week: list[tuple[int, float]] = []
    for week in weeks:
        ds_now, dp_now = change("state", week), change("grassroots", week)
        ds_then, dp_then = change("state", week - 1), change("grassroots", week - 1)
        if ds_now is None or dp_now is None or ds_then is None or dp_then is None:
            continue
        per_week.append((week, float(ds_now @ dp_then - dp_now @ ds_then)))

    if not per_week:
        return None

    values = np.array([v for _, v in per_week])
    result = DirectionTerm(word.term, float(values.mean()), per_week)
    if bootstrap > 0 and len(values) >= 3:
        draws = rng.choice(values, size=(bootstrap, len(values)), replace=True).mean(axis=1)
        result.ci_low, result.ci_high = (float(x) for x in np.percentile(draws, [2.5, 97.5]))
    return result


@dataclass
class DirectionTest:
    """Corpus-level test: across words, does one register lead the other?"""

    mean_asymmetry: float
    p_value: float
    n_terms: int
    #: Words with positive asymmetry (public leads) out of n_terms.
    public_leads: int
    null: np.ndarray = field(repr=False, default_factory=lambda: np.zeros(0))


def direction_test(
    terms: list[DirectionTerm],
    rng: np.random.Generator,
    draws: int = 10_000,
    weight_by_weeks: bool = True,
) -> DirectionTest:
    """Sign-flip randomisation test of the mean asymmetry across words.

    Under the null the registers are exchangeable; exchanging them negates a
    word's asymmetry. Words are the unit of randomisation because weeks within a
    word share its usage-type inventory and are not independent.
    """
    values = np.array([t.asymmetry for t in terms])
    weights = np.array([t.weeks for t in terms], dtype=np.float64) if weight_by_weeks else np.ones(len(terms))
    weights = weights / weights.sum()

    observed = float(np.sum(weights * values))
    signs = rng.choice([-1.0, 1.0], size=(draws, len(values)))
    null = (signs * values) @ weights
    p = float((1 + np.sum(np.abs(null) >= abs(observed) - 1e-15)) / (draws + 1))

    return DirectionTest(
        mean_asymmetry=observed,
        p_value=p,
        n_terms=len(terms),
        public_leads=int(np.sum(values > 0)),
        null=null,
    )


def benjamini_hochberg(p_values: list[float]) -> list[float]:
    """False discovery rate q-values (Benjamini & Hochberg 1995)."""
    p = np.asarray(p_values, dtype=np.float64)
    n = len(p)
    if n == 0:
        return []
    order = np.argsort(p)
    ranked = p[order] * n / (np.arange(n) + 1)
    q = np.minimum.accumulate(ranked[::-1])[::-1]
    out = np.empty(n)
    out[order] = np.minimum(q, 1.0)
    return out.tolist()


def combine_p(p_values: list[float]) -> float:
    """Fisher's method, for a word's weekly gap p-values. Assumes independence
    across weeks, which disjoint weekly samples satisfy."""
    from scipy.stats import chi2

    p = np.clip(np.asarray(p_values, dtype=np.float64), 1e-300, 1.0)
    if len(p) == 0:
        return 1.0
    return float(chi2.sf(-2 * np.log(p).sum(), 2 * len(p)))


def doc_log_odds(df_a: int, n_a: int, df_b: int, n_b: int, alpha: float = 0.5) -> float:
    """z of the log odds ratio of two document proportions (Haldane-smoothed)."""
    if n_a == 0 or n_b == 0:
        return 0.0
    a, b = df_a + alpha, n_a - df_a + alpha
    c, d = df_b + alpha, n_b - df_b + alpha
    return float(np.log((a / b) / (c / d)) / np.sqrt(1 / a + 1 / b + 1 / c + 1 / d))
