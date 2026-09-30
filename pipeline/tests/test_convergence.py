"""Simulation checks for the calibrated distances and the direction test.

These are the validation study for the method, not just unit tests: each one
constructs data where the right answer is known and checks the estimator gets
it. The null scenarios are built adversarially — unequal sample sizes,
persistent gaps between the registers, trends common to both — because those
are exactly what made the rejected regression estimator report a direction
where there was none (see convergence.py).
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from pipeline import convergence as cv  # noqa: E402

K = 3
WEEKS = 8


def random_walk_simplex(rng: np.random.Generator, weeks: int, k: int, step: float) -> np.ndarray:
    """A distribution over k usage types that drifts week to week."""
    logits = rng.normal(size=k)
    out = []
    for _ in range(weeks):
        out.append(np.exp(logits) / np.exp(logits).sum())
        logits = logits + rng.normal(scale=step, size=k)
    return np.array(out)


def simulate_word(
    rng: np.random.Generator,
    scenario: str,
    n_state: tuple[int, int] = (9, 20),
    n_public: tuple[int, int] = (60, 120),
) -> cv.WordUsage:
    """One word's occurrences under a known relationship between the registers.

    scenario:
      null          both registers follow the same drifting distribution in the
                    same week, with a persistent offset between them — a gap
                    that never closes and a trend they share, but no leader.
                    The state responds more weakly than the public, which is
                    the differential-stability trap.
      null_nonlinear  as null, but the coupling is in logit space rather than
                    linear in shares, so the estimator's exact-cancellation
                    argument does not apply and only the simulation can say
                    whether it still holds its size
      public_leads  the state's distribution is the public's from a week earlier
      state_leads   the public's distribution is the state's from a week earlier
    """
    driver = random_walk_simplex(rng, WEEKS + 1, K, step=0.8)
    offset = rng.dirichlet(np.ones(K))

    def mix(p: np.ndarray) -> np.ndarray:
        q = 0.6 * p + 0.4 * offset
        return q / q.sum()

    logit_offset = rng.normal(scale=1.0, size=K)

    def softmix(p: np.ndarray) -> np.ndarray:
        z = 0.5 * np.log(p) + logit_offset
        return np.exp(z) / np.exp(z).sum()

    registers, weeks, labels = [], [], []
    for week in range(1, WEEKS + 1):
        if scenario == "null":
            p_public, p_state = driver[week], mix(driver[week])
        elif scenario == "null_nonlinear":
            p_public, p_state = driver[week], softmix(driver[week])
        elif scenario == "public_leads":
            p_public, p_state = driver[week], mix(driver[week - 1])
        elif scenario == "state_leads":
            p_state, p_public = mix(driver[week]), mix(driver[week - 1])
        else:
            raise ValueError(scenario)

        for register, dist, (lo, hi) in (("state", p_state, n_state), ("grassroots", p_public, n_public)):
            n = int(rng.integers(lo, hi + 1))
            labels.extend(rng.choice(K, size=n, p=dist))
            registers.extend([register] * n)
            weeks.extend([week] * n)

    return cv.WordUsage("w", K, np.array(registers), np.array(weeks), np.array(labels))


def corpus_test(rng: np.random.Generator, scenario: str, words: int = 40) -> cv.DirectionTest:
    terms = []
    for _ in range(words):
        result = cv.direction(simulate_word(rng, scenario), rng, bootstrap=0)
        if result:
            terms.append(result)
    return cv.direction_test(terms, rng, draws=2000)


def test_calibrated_distance_is_uniform_under_the_null() -> None:
    """Two samples from one distribution: p-values uniform, excess centred on 0."""
    rng = np.random.default_rng(0)
    p_values, excess = [], []
    for _ in range(300):
        dist = rng.dirichlet(np.ones(K))
        a = rng.choice(K, size=12, p=dist)
        b = rng.choice(K, size=90, p=dist)
        c = cv.calibrated_jsd(a, b, K, rng, permutations=100)
        p_values.append(c.p_value)
        excess.append(c.excess)
    false_positive = np.mean(np.array(p_values) < 0.05)
    assert false_positive < 0.09, f"false positive rate {false_positive:.3f} at alpha 0.05"
    assert abs(np.mean(excess)) < 0.01, f"calibrated distance biased: mean excess {np.mean(excess):.4f}"


def test_raw_distance_is_biased_by_sample_size() -> None:
    """The reason calibration exists: identical distributions, positive raw JSD."""
    rng = np.random.default_rng(1)
    dist = np.array([0.5, 0.3, 0.2])
    raw = [cv.jsd(np.bincount(rng.choice(K, 10, p=dist), minlength=K) + 0.0,
                  np.bincount(rng.choice(K, 10, p=dist), minlength=K) + 0.0) for _ in range(200)]
    assert np.mean(raw) > 0.02, "raw JSD was not biased; the calibration check is vacuous"


def test_direction_test_holds_its_size_under_an_adversarial_null() -> None:
    """Persistent gap, common trend, a small noisy state sample — and no leader.

    Three rejected estimators reported a leader in this setting (43–63% of
    null corpora; see convergence.py). This one must reject at no more than
    about the nominal 5%.
    """
    rng = np.random.default_rng(2)
    rejections = sum(corpus_test(rng, "null").p_value < 0.05 for _ in range(60))
    rate = rejections / 60
    assert rate <= 0.12, f"direction test rejected {rate:.0%} of null corpora at alpha 0.05"


def test_the_direction_test_holds_its_size_under_a_nonlinear_null() -> None:
    """Coupling in logit space: the case the cancellation argument does not cover."""
    rng = np.random.default_rng(5)
    rejections = sum(corpus_test(rng, "null_nonlinear").p_value < 0.05 for _ in range(60))
    rate = rejections / 60
    assert rate <= 0.12, f"direction test rejected {rate:.0%} of nonlinear-null corpora at alpha 0.05"


def test_unbiased_distance_is_unbiased() -> None:
    """Mean over many draws equals the true squared distance, even at n = 8."""
    rng = np.random.default_rng(6)
    x_a, x_b = np.array([0.5, 0.3, 0.2]), np.array([0.2, 0.5, 0.3])
    truth = float(np.sum((x_a - x_b) ** 2))
    draws = [cv.unbiased_sq_distance(rng.choice(K, 8, p=x_a), rng.choice(K, 30, p=x_b), K) for _ in range(20000)]
    assert abs(np.mean(draws) - truth) < 0.004, f"mean {np.mean(draws):.4f} vs truth {truth:.4f}"


def test_a_planted_public_lead_is_recovered() -> None:
    rng = np.random.default_rng(3)
    result = corpus_test(rng, "public_leads")
    assert result.mean_asymmetry > 0, f"asymmetry {result.mean_asymmetry:.4f} has the wrong sign"
    assert result.p_value < 0.01, f"planted public lead not detected (p = {result.p_value:.3f})"


def test_a_planted_state_lead_is_recovered_with_the_opposite_sign() -> None:
    rng = np.random.default_rng(4)
    result = corpus_test(rng, "state_leads")
    assert result.mean_asymmetry < 0, f"asymmetry {result.mean_asymmetry:.4f} has the wrong sign"
    assert result.p_value < 0.01, f"planted state lead not detected (p = {result.p_value:.3f})"


def test_benjamini_hochberg_matches_a_known_example() -> None:
    q = cv.benjamini_hochberg([0.01, 0.04, 0.03, 0.2])
    assert np.allclose(q, [0.04, 0.0533333, 0.0533333, 0.2], atol=1e-6), q


if __name__ == "__main__":
    passed = failed = 0
    for name, fn in sorted(globals().items()):
        if not name.startswith("test_") or not callable(fn):
            continue
        try:
            fn()
            print(f"  ok    {name}")
            passed += 1
        except AssertionError as error:
            print(f"  FAIL  {name} — {error}")
            failed += 1

    print(f"\n{'All ' + str(passed) + ' checks passed.' if failed == 0 else f'{failed} of {passed + failed} failed.'}")
    raise SystemExit(0 if failed == 0 else 1)
