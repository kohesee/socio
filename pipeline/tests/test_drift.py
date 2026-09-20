"""Tests for diachronic semantic shift detection.

The one that matters is the alignment. Orthogonal Procrustes is four lines and
every one of them is a place to put a transpose the wrong way round — and the
failure is silent, because a wrong rotation still produces plausible drift
scores for every word. The TypeScript implementation this replaces could only be
tested against properties it was written to satisfy; here it can be checked
against a rotation applied on purpose, and against scipy.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from scipy.stats import special_ortho_group

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from pipeline import drift  # noqa: E402


def make_sentences(pairs: list[tuple[str, list[str]]], repeats: int) -> list[list[str]]:
    """Sentences placing each head word beside its given context, repeatedly."""
    out: list[list[str]] = []
    for _ in range(repeats):
        for head, context in pairs:
            out.append([head, *context])
            out.append([*context, head])
    return out


def test_alignment_recovers_a_known_rotation() -> None:
    """A rotation applied on purpose must be undone by the aligner.

    This is the check the hand-written version had no way to make. Embed a
    window, rotate it by a random orthogonal matrix, and the alignment should
    put it back — if it does not, every drift score is measuring the rotation.
    """
    rng = np.random.default_rng(0)
    terms = [f"w{i}" for i in range(30)]
    vectors = rng.normal(size=(30, 8))
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)

    base = drift.WindowEmbedding(terms=terms, vectors=vectors, counts={t: 50 for t in terms})

    rotation = special_ortho_group.rvs(8, random_state=1)
    rotated = drift.WindowEmbedding(
        terms=terms,
        vectors=vectors @ rotation,
        counts={t: 50 for t in terms},
    )

    recovered = drift.align(base, rotated)

    # Every vector should land back on its original, up to floating point.
    deviation = float(np.abs(recovered.vectors - base.vectors).max())
    assert deviation < 1e-8, f"alignment left a residual of {deviation:.2e}"


def test_alignment_is_orthogonal() -> None:
    """The transform must be a rotation, not a distortion.

    Anything that changes lengths or angles changes the quantity being
    measured — a "drift score" from a scaled embedding is measuring the scaling.
    """
    rng = np.random.default_rng(2)
    terms = [f"w{i}" for i in range(40)]
    a = rng.normal(size=(40, 10))
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b = rng.normal(size=(40, 10))
    b /= np.linalg.norm(b, axis=1, keepdims=True)

    base = drift.WindowEmbedding(terms, a, {t: 50 for t in terms})
    other = drift.WindowEmbedding(terms, b, {t: 50 for t in terms})
    aligned = drift.align(base, other)

    # Pairwise similarities within the rotated window must be unchanged.
    before = b @ b.T
    after = aligned.vectors @ aligned.vectors.T
    assert np.abs(before - after).max() < 1e-8, "alignment distorted the space"


def test_unchanged_word_scores_near_zero() -> None:
    """A word kept in identical company across both windows must not drift."""
    shared = [("water", ["tap", "supply", "pipe", "pressure"]),
              ("road", ["lane", "traffic", "bypass", "junction"]),
              ("form", ["office", "clerk", "queue", "stamp"])]

    base = drift.embed_window(make_sentences(shared, 40), dimensions=16, min_frequency=3)
    current = drift.embed_window(make_sentences(shared, 40), dimensions=16, min_frequency=3)
    aligned = drift.align(base, current)

    results = {m.term: m.score for m in drift.measure(base, aligned, min_occurrences=5)}
    assert "water" in results, "the term was not comparable at all"
    assert results["water"] < 0.35, f"a stable word drifted: {results['water']:.3f}"


def test_a_planted_shift_is_detected() -> None:
    """A word moved into new company must rank above words that did not.

    This is the whole product in one test: `gateway` starts among road words and
    ends among login words, while everything else stays put.
    """
    before = [("gateway", ["road", "toll", "bypass", "junction"]),
              ("water", ["tap", "supply", "pipe", "pressure"]),
              ("form", ["office", "clerk", "queue", "stamp"])]
    after = [("gateway", ["portal", "login", "password", "account"]),
             ("water", ["tap", "supply", "pipe", "pressure"]),
             ("form", ["office", "clerk", "queue", "stamp"])]

    # Both windows need the full vocabulary present, or the terms are not
    # comparable and nothing can be scored.
    filler = [("portal", ["login", "password", "account"]),
              ("road", ["toll", "bypass", "junction"])]

    base = drift.embed_window(make_sentences(before + filler, 40), dimensions=16, min_frequency=3)
    current = drift.embed_window(make_sentences(after + filler, 40), dimensions=16, min_frequency=3)
    aligned = drift.align(base, current)

    results = drift.measure(base, aligned, min_occurrences=5)
    assert results, "nothing was comparable"

    ranked = [m.term for m in results]
    assert "gateway" in ranked, "the shifted word was not scored"

    scores = {m.term: m.score for m in results}
    stable = [scores[t] for t in ("water", "form") if t in scores]
    assert stable, "no stable word to compare against"
    assert scores["gateway"] > max(stable), (
        f"the planted shift ({scores['gateway']:.3f}) did not outrank "
        f"stable words ({max(stable):.3f})"
    )


def test_ppmi_is_non_negative() -> None:
    """The P in PPMI. A negative entry means the clamp was dropped."""
    sentences = make_sentences(
        [("a", ["b", "c"]), ("d", ["e", "f"]), ("b", ["c", "a"])], 20
    )
    matrix, vocab, _ = drift.build_cooccurrence(sentences, min_frequency=2)
    assert vocab, "no vocabulary survived"

    ppmi = drift.apply_ppmi(matrix)
    assert ppmi.nnz > 0, "PPMI zeroed everything"
    assert float(ppmi.min()) >= 0.0, "PPMI produced a negative entry"


def test_cooccurrence_is_symmetric() -> None:
    """Context is mutual: if A is near B then B is near A."""
    sentences = make_sentences([("x", ["y", "z"]), ("y", ["z", "x"])], 20)
    matrix, vocab, _ = drift.build_cooccurrence(sentences, min_frequency=2)
    assert vocab
    dense = matrix.toarray()
    assert np.array_equal(dense, dense.T), "co-occurrence counts are asymmetric"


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
