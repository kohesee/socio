"""Tests for the guards added after running the pipeline on real text.

Each one pins a failure that the synthetic corpus could not produce and a real
week of PIB and Reddit did. They use small constructed inputs so they run in a
second and need no network or snapshot.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from pipeline import drift, dtm  # noqa: E402
from pipeline.vectorise import register_weights, shared_vocabulary, vectorise  # noqa: E402


def noisy_window(rng: np.random.Generator, vocabulary: list[str], n: int) -> list[list[str]]:
    """Sentences of random words: no word has a stable neighbourhood at all."""
    return [list(rng.choice(vocabulary, size=8)) for _ in range(n)]


def test_noise_control_does_not_flag_pure_noise() -> None:
    """Two windows of the same random process: nothing changed, nothing is flagged.

    The raw score cannot pass this — on random text every word's neighbourhood
    differs between any two samples, so every word scores high. That is exactly
    what happened on real text, where 717 of 817 nouns cleared the old threshold.
    """
    rng = np.random.default_rng(0)
    vocabulary = [f"w{i}" for i in range(120)]
    base = noisy_window(rng, vocabulary, 1500)
    current = noisy_window(rng, vocabulary, 1500)

    eb = drift.embed_window(base, dimensions=32, min_frequency=5)
    ec = drift.embed_window(current, dimensions=32, min_frequency=5)
    raw = drift.measure(eb, drift.align(eb, ec), min_occurrences=10)
    assert np.median([m.score for m in raw]) > 0.2, "the fixture is not noisy enough to test anything"

    controls = drift.noise_controls(base, current, None, None,
                                    dimensions=32, min_frequency=5, min_occurrences=10)
    flagged = [t for t, c in controls.items() if c.consistent and c.excess >= 0.2]
    assert len(flagged) <= 2, f"noise was flagged as drift: {flagged[:10]}"


def test_noise_control_still_finds_a_real_shift() -> None:
    """A planted change survives the control and ranks first."""
    rng = np.random.default_rng(1)
    road = ["road", "toll", "bypass", "junction", "lane", "traffic"]
    login = ["portal", "login", "password", "account", "otp", "website"]
    filler = [f"f{i}" for i in range(40)]

    def window(gateway_company: list[str]) -> list[list[str]]:
        out = []
        for _ in range(600):
            out.append(["gateway", *rng.choice(gateway_company, size=3), *rng.choice(filler, size=2)])
            out.append([*rng.choice(road, size=3), *rng.choice(filler, size=3)])
            out.append([*rng.choice(login, size=3), *rng.choice(filler, size=3)])
        return out

    before, after = window(road), window(login)
    groups_b = [i // 3 for i in range(len(before))]
    groups_a = [i // 3 for i in range(len(after))]
    controls = drift.noise_controls(before, after, groups_b, groups_a,
                                    dimensions=24, min_frequency=5, min_occurrences=10)
    assert "gateway" in controls, "the shifted word was not controlled"
    top = max(controls, key=lambda t: controls[t].excess)
    assert top == "gateway", f"top excess was {top}, not the planted shift"
    assert controls["gateway"].consistent


def test_shared_vocabulary_excludes_one_sided_terms() -> None:
    """A term in most official documents and a few public ones is not shared.

    "shri" cleared the old bar (three documents on each side) on every real
    week and anchored a topic that absorbed 168 of 198 official documents.
    """
    state = ["shri minister water scheme"] * 40
    public = ["water tank empty again"] * 37 + ["shri minister water"] * 3
    terms = shared_vocabulary(state + public, ["state"] * 40 + ["grassroots"] * 40)
    assert "water" in terms
    assert "shri" not in terms and "minister" not in terms, terms


def test_numbers_are_not_features() -> None:
    docs = ["released on 2026 water scheme", "water scheme 2026 launched"] * 5
    v = vectorise(docs, ["state", "grassroots"] * 5)
    assert "2026" not in v.terms, "a year became a topic feature"


def test_register_weights_equalise_the_registers() -> None:
    registers = ["grassroots"] * 60 + ["state"] * 10
    w = register_weights(registers)
    assert abs((w[:60] ** 2).sum() - (w[60:] ** 2).sum()) < 1e-9


def test_windows_of_different_rank_align() -> None:
    """A small window's SVD has fewer dimensions; it must still align."""
    rng = np.random.default_rng(3)
    small = noisy_window(rng, [f"w{i}" for i in range(40)], 400)
    large = noisy_window(rng, [f"w{i}" for i in range(120)], 1500)
    a = drift.embed_window(small, dimensions=64, min_frequency=5)
    b = drift.embed_window(large, dimensions=64, min_frequency=5)
    assert a.vectors.shape[1] == b.vectors.shape[1] == 64
    assert drift.measure(a, drift.align(a, b), min_occurrences=5)


def test_a_document_with_no_topic_weight_has_no_topic() -> None:
    """argmax of a zero row is 0; that used to pad the first topic."""
    model = dtm.TopicModel(h=np.ones((2, 3)), w=np.array([[0.0, 0.0], [0.1, 0.9]]),
                           terms=["a", "b", "c"], error=0, objective=0, n_iter=1)
    assigned = dtm.assign(model)
    assert assigned[0]["topicIndex"] == -1
    assert assigned[1]["topicIndex"] == 1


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
