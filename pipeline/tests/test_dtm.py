"""Tests for the dynamic topic model.

The important one is the first. Moving this layer to Python bought a correctness
check that was not available before: at lambda = 0 the implementation here must
agree with scikit-learn's own NMF. A hand-written factorisation in a language
with no reference implementation can only be tested against properties it was
written to satisfy, which is a much weaker thing.

Run with:  python -m pytest pipeline/tests -q
       or:  python pipeline/tests/test_dtm.py
"""

from __future__ import annotations

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.decomposition import NMF

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from pipeline import dtm  # noqa: E402


def synthesise(topics: list[list[int]], n_terms: int, per_topic: int, seed: int) -> csr_matrix:
    """Documents drawn from known topics, so there is an answer to recover."""
    rng = np.random.default_rng(seed)
    rows = []
    for terms in topics:
        for _ in range(per_topic):
            doc = np.zeros(n_terms)
            doc[terms] = rng.uniform(0.5, 1.0, size=len(terms))
            noise = rng.integers(0, n_terms, size=2)
            doc[noise] += rng.uniform(0.0, 0.15, size=2)
            rows.append(doc)
    return csr_matrix(np.vstack(rows))


TERMS = [f"t{i}" for i in range(40)]
TOPICS_A = [[0, 1, 2, 3], [10, 11, 12], [20, 21, 22, 23]]
TOPICS_B = [[0, 1, 2, 4], [10, 11, 13], [20, 21, 24]]


def test_matches_sklearn_without_a_prior() -> None:
    """With no temporal prior this must be scikit-learn's NMF, because it is."""
    matrix = synthesise(TOPICS_A, len(TERMS), 12, seed=1)

    ours = dtm.fit(matrix, TERMS, 3, random_state=7)

    reference = NMF(n_components=3, init="nndsvda", solver="cd", max_iter=400, tol=1e-4, random_state=7)
    reference.fit_transform(matrix)

    assert np.allclose(ours.h, reference.components_), "static path diverged from sklearn"
    assert abs(ours.error - reference.reconstruction_err_) < 1e-9
    assert ours.objective == ours.error, "a static fit has no penalty term"


def test_objective_never_increases() -> None:
    """The guarantee the multiplicative update is chosen for.

    A penalty term on the wrong side of the quotient still converges to
    something, and nothing else here would notice.
    """
    base = dtm.fit(synthesise(TOPICS_A, len(TERMS), 12, seed=2), TERMS, 3, random_state=3)
    later = synthesise(TOPICS_B, len(TERMS), 12, seed=3)

    for lam in (0.05, 0.5, 5.0):
        trace = []
        for iterations in (10, 20, 40, 80, 160):
            model = dtm.fit(
                later,
                TERMS,
                3,
                previous_h=base.h,
                previous_terms=TERMS,
                evolution_rate=lam,
                max_iter=iterations,
                tol=0.0,
                random_state=3,
            )
            trace.append(model.objective)
        deltas = np.diff(trace)
        assert np.all(deltas <= 1e-9), f"objective rose at lambda={lam}: {trace}"


def test_stronger_prior_holds_topics_closer() -> None:
    """If lambda does not control how far topics travel, calling it tunable is false."""
    base = dtm.fit(synthesise(TOPICS_A, len(TERMS), 12, seed=4), TERMS, 3, random_state=9)
    later = synthesise(TOPICS_B, len(TERMS), 12, seed=5)

    def travelled(lam: float) -> float:
        model = dtm.fit(
            later, TERMS, 3,
            previous_h=base.h, previous_terms=TERMS, evolution_rate=lam, random_state=9,
        )
        return float(np.linalg.norm(model.h - base.h))

    assert travelled(20.0) < travelled(0.01)


def test_initialisation_is_deterministic() -> None:
    """NNDSVD removes the dependence on the random seed.

    This was a real hole in the previous implementation, which initialised from
    noise: the same documents under five seeds produced near-orthogonal topics,
    and a fixed seed hid it rather than fixing it. scikit-learn's default
    initialisation is derived from the data's singular vectors, so there is
    nothing left for a seed to change.
    """
    matrix = synthesise(TOPICS_A, len(TERMS), 12, seed=6)
    fits = [dtm.fit(matrix, TERMS, 3, random_state=s) for s in (7, 21, 99, 123, 555)]

    for other in fits[1:]:
        assert np.allclose(fits[0].h, other.h), "fit depends on the random seed"


def test_identity_survives_a_window() -> None:
    """Row i must continue row i, with no matching step in between."""
    base = dtm.fit(synthesise(TOPICS_A, len(TERMS), 14, seed=8), TERMS, 3, random_state=17)
    model = dtm.fit(
        synthesise(TOPICS_B, len(TERMS), 14, seed=9),
        TERMS, 3,
        previous_h=base.h, previous_terms=TERMS, evolution_rate=0.35, random_state=17,
    )

    assert all(model.continued), "every row should have been anchored"
    for topic in range(3):
        before = int(np.argmax(base.h[topic]))
        after = int(np.argmax(model.h[topic]))
        assert before // 10 == after // 10, f"topic {topic} left its vocabulary block"


def test_a_freed_row_can_host_a_new_topic() -> None:
    """Topic birth. Without it the model can only deform what it started with."""
    base = dtm.fit(synthesise(TOPICS_A[:2], len(TERMS), 12, seed=10), TERMS, 2, random_state=23)
    later = synthesise(TOPICS_A[:2] + [[30, 31, 32]], len(TERMS), 12, seed=11)

    model = dtm.fit(
        later, TERMS, 3,
        previous_h=base.h, previous_terms=TERMS, evolution_rate=0.35,
        free_rows=[False, False, True], random_state=23,
    )

    assert model.continued[2] is False
    row = model.h[2]
    assert row.sum() > 0
    assert row[[30, 31, 32]].sum() / row.sum() > 0.5, "the free row did not take the new topic"


def test_prior_projects_across_a_changed_vocabulary() -> None:
    """Real windows do not share a term list."""
    old_terms = ["water", "supply", "tanker", "pipeline"]
    new_terms = ["supply", "water", "gateway", "portal", "tanker"]

    previous = np.array([[0.9, 0.8, 0.1, 0.0], [0.0, 0.1, 0.7, 0.6]])
    prior, anchored = dtm.project_prior(previous, old_terms, new_terms, rank=2)

    assert prior.shape == (2, len(new_terms))
    # "supply" was column 1 before and is column 0 now.
    assert prior[0, 0] == 0.8
    assert prior[0, 1] == 0.9
    # Terms with no history start at zero, not at a neighbour's weight.
    assert prior[0, 2] == 0.0
    assert prior[0, 3] == 0.0
    assert anchored.all()


def test_truncated_prior_costs_nothing() -> None:
    """The stored prior keeps only the top terms per topic.

    The worker persists 12 terms per topic while the model fits on many more, so
    the prior is a lossy copy. The loss has to be shown harmless rather than
    assumed to be.
    """
    base = dtm.fit(synthesise(TOPICS_A, len(TERMS), 14, seed=12), TERMS, 3, random_state=8)
    later = synthesise(TOPICS_B, len(TERMS), 14, seed=13)

    truncated = np.zeros_like(base.h)
    for topic in range(base.h.shape[0]):
        keep = np.argsort(base.h[topic])[::-1][:12]
        truncated[topic, keep] = base.h[topic, keep]

    shared = dict(previous_terms=TERMS, evolution_rate=0.35, random_state=8)
    full = dtm.fit(later, TERMS, 3, previous_h=base.h, **shared)
    lossy = dtm.fit(later, TERMS, 3, previous_h=truncated, **shared)

    for topic in range(3):
        a, b = full.h[topic], lossy.h[topic]
        cosine = float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b)))
        assert cosine > 0.99, f"truncation changed topic {topic}: cosine {cosine:.4f}"


if __name__ == "__main__":
    passed = 0
    failed = 0
    for name, function in sorted(globals().items()):
        if not name.startswith("test_") or not callable(function):
            continue
        try:
            function()
            print(f"  ok    {name}")
            passed += 1
        except AssertionError as error:
            print(f"  FAIL  {name} — {error}")
            failed += 1

    print(f"\n{'All ' + str(passed) + ' checks passed.' if failed == 0 else f'{failed} of {passed + failed} failed.'}")
    raise SystemExit(0 if failed == 0 else 1)
