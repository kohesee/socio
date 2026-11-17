"""Tests for the embedding topic model.

Synthetic windows: each document is a subject direction plus a register style
direction plus noise, with the public outnumbering the state twenty to one —
the real ratio. What must hold:

  · topics are subjects, not registers — the style direction is strong enough
    that clustering without erasure splits documents by who wrote them;
  · the state's subjects get topics even though it writes one document in
    twenty;
  · a topic keeps its row from one window to the next when given the prior;
  · a subject that appears only in the second window forms in a free row;
  · labels name the subject's words, not a register's.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from pipeline import topics  # noqa: E402

D = 48
SUBJECT_WORDS = ["water", "metro", "exam", "power", "housing", "budget"]


def directions(rng: np.random.Generator, count: int) -> np.ndarray:
    q, _ = np.linalg.qr(rng.normal(size=(D, count)))
    return q.T  # orthonormal rows


def window(rng: np.random.Generator, subjects: list[int], basis: np.ndarray, style: np.ndarray,
           per_subject_public: int = 200, per_subject_state: int = 10):
    """Documents over the given subjects; every subject is written by both registers."""
    vectors, registers, truth, texts = [], [], [], []
    for subject in subjects:
        for register, count in (("grassroots", per_subject_public), ("state", per_subject_state)):
            for _ in range(count):
                x = 1.0 * basis[subject] + (1.6 if register == "state" else -0.1) * style
                x = x + rng.normal(scale=0.12, size=D)
                vectors.append(x / np.linalg.norm(x))
                registers.append(register)
                truth.append(subject)
                marker = "shri hon'ble minister" if register == "state" else "lol bro"
                texts.append(f"{SUBJECT_WORDS[subject]} {SUBJECT_WORDS[subject]} supply issue {marker}")
    return np.array(vectors), registers, np.array(truth), texts


def purity(labels: np.ndarray, truth: np.ndarray) -> float:
    """Share of documents in the majority subject of their topic."""
    total = 0
    for label in np.unique(labels):
        members = truth[labels == label]
        total += np.bincount(members).max()
    return total / len(truth)


def state_mixing(labels: np.ndarray, registers: list[str]) -> float:
    """Share of state documents whose topic also holds public documents."""
    registers_array = np.asarray(registers)
    mixed = 0
    state = registers_array == "state"
    for label in np.unique(labels[state]):
        if ((labels == label) & ~state).any():
            mixed += int(((labels == label) & state).sum())
    return mixed / max(int(state.sum()), 1)


def test_topics_are_subjects_not_registers():
    rng = np.random.default_rng(1)
    basis = directions(rng, 7)
    style, subjects = basis[6], basis[:6]
    x, registers, truth, _ = window(rng, [0, 1, 2, 3], subjects, style)
    fitted = topics.fit(x, registers, 4, random_state=0)
    assert purity(fitted.labels, truth) > 0.95, f"topics did not recover subjects ({purity(fitted.labels, truth):.2f})"
    assert state_mixing(fitted.labels, registers) > 0.9, "state documents formed register-only topics"


def test_without_erasure_the_state_splits_off():
    """The control: the same data, clustered raw, puts the state in topics of its own.

    (With enough state documents for an equal say; see register_mass.)"""
    rng = np.random.default_rng(1)
    basis = directions(rng, 7)
    style, subjects = basis[6], basis[:6]
    x, registers, truth, _ = window(rng, [0, 1, 2, 3], subjects, style, per_subject_state=30)

    original = topics.RegisterEraser.__call__
    topics.RegisterEraser.__call__ = lambda self, v: np.atleast_2d(v).astype(np.float64)
    try:
        raw = topics.fit(x, registers, 4, random_state=0)
    finally:
        topics.RegisterEraser.__call__ = original
    assert state_mixing(raw.labels, registers) < 0.5, (
        f"control failed: the style direction is too weak to split registers "
        f"({state_mixing(raw.labels, registers):.2f})"
    )


def test_prior_keeps_row_identity():
    rng = np.random.default_rng(2)
    basis = directions(rng, 7)
    style, subjects = basis[6], basis[:6]
    x1, r1, t1, _ = window(rng, [0, 1, 2, 3], subjects, style)
    first = topics.fit(x1, r1, 4, random_state=0)
    row_subject = {row: np.bincount(t1[first.labels == row]).argmax() for row in range(4)}

    # A different seed and shuffled documents: without the prior the rows
    # would come back in an arbitrary order.
    x2, r2, t2, _ = window(rng, [0, 1, 2, 3], subjects, style)
    order = rng.permutation(len(x2))
    x2, t2 = x2[order], t2[order]
    r2 = [r2[i] for i in order]
    second = topics.fit(x2, r2, 4, prior=first.centroids, anchored=[True] * 4,
                        evolution_rate=0.35, random_state=7)
    for row in range(4):
        members = t2[second.labels == row]
        assert len(members) and np.bincount(members).argmax() == row_subject[row], (
            f"row {row} changed subject between windows"
        )
    assert all(second.continued)


def test_new_subject_forms_in_a_free_row():
    rng = np.random.default_rng(3)
    basis = directions(rng, 7)
    style, subjects = basis[6], basis[:6]
    x1, r1, t1, _ = window(rng, [0, 1, 2], subjects, style)
    first = topics.fit(x1, r1, 3, random_state=0)

    x2, r2, t2, _ = window(rng, [0, 1, 2, 4], subjects, style)
    prior = np.vstack([first.centroids, np.full((1, D), np.nan)])
    second = topics.fit(x2, r2, 4, prior=prior, anchored=[True, True, True, False],
                        evolution_rate=0.35, random_state=0)
    newborn = t2[second.labels == 3]
    assert len(newborn) > 0 and np.bincount(newborn).argmax() == 4, "the new subject did not take the free row"
    assert (newborn == 4).mean() > 0.9
    assert second.continued == [True, True, True, False]


def test_labels_name_the_subject():
    rng = np.random.default_rng(4)
    basis = directions(rng, 7)
    style, subjects = basis[6], basis[:6]
    x, registers, truth, texts = window(rng, [0, 1, 2], subjects, style)
    fitted = topics.fit(x, registers, 3, random_state=0)
    labels, _ = topics.label_topics(texts, registers, fitted.labels, 3, stop_words=set())
    for row in range(3):
        subject = np.bincount(truth[fitted.labels == row]).argmax()
        assert labels[row] and labels[row][0]["term"] == SUBJECT_WORDS[subject], labels[row][:3]
        named = {t["term"] for t in labels[row]}
        assert not named & {"shri", "lol", "bro", "minister"}, f"register marker in label: {named}"


def test_a_state_only_topic_is_named_by_its_subject():
    """Only the state writes about subject 3 — a seventh of its releases, about
    the share of a real state-only topic. It must get a topic, and its label
    must be the subject's word, not the filler every release carries.

    (At nearly half the state's output a state-only subject is itself most of
    the register difference, and the eraser takes part of it with the style;
    see the limitation in topics.py.)"""
    rng = np.random.default_rng(6)
    basis = directions(rng, 7)
    style, subjects = basis[6], basis[:6]
    x, registers, truth, texts = window(rng, [0, 1, 2], subjects, style, per_subject_state=40)
    extra, extra_registers, extra_truth, extra_texts = window(
        rng, [3], subjects, style, per_subject_public=0, per_subject_state=20
    )
    x = np.vstack([x, extra])
    registers = registers + extra_registers
    truth = np.concatenate([truth, extra_truth])
    texts = texts + extra_texts

    fitted = topics.fit(x, registers, 4, random_state=0)
    labels, _ = topics.label_topics(texts, registers, fitted.labels, 4, stop_words=set())
    row = int(np.bincount(fitted.labels[truth == 3]).argmax())
    assert (truth[fitted.labels == row] == 3).mean() > 0.9, "the state-only subject did not get its own topic"
    assert labels[row] and labels[row][0]["term"] == SUBJECT_WORDS[3], labels[row][:3]
    assert not {t["term"] for t in labels[row]} & {"shri", "hon", "ble", "minister"}


def test_a_handful_of_state_documents_cannot_take_over_the_fit():
    """A gap in one source: 8 releases against 800 posts, each release about
    something the public is not discussing. With equal mass each release
    weighed as much as a hundred posts, and on the real snapshot the public
    collapsed into a few topics around them. The public's four subjects must
    each keep a row of their own.

    The subjects are noisier than in the other tests (0.27, like real posts):
    with clean ones the public survives any weighting, and the test would not
    tell the rules apart. Here equal mass breaks them in all of eight seeds.
    """
    for seed in range(4):
        rng = np.random.default_rng(seed)
        basis = directions(rng, 7)
        style, subjects = basis[6], basis[:6]
        vectors, truth = [], []
        for subject in range(4):
            for _ in range(200):
                v = subjects[subject] - 0.1 * style + rng.normal(scale=0.27, size=D)
                vectors.append(v / np.linalg.norm(v))
                truth.append(subject)
        for _ in range(8):
            v = rng.normal(size=D)
            v = v / np.linalg.norm(v) + 1.6 * style
            vectors.append(v / np.linalg.norm(v))
        truth = np.array(truth)

        fitted = topics.fit(np.array(vectors), ["grassroots"] * 800 + ["state"] * 8, 6, random_state=seed)
        public = fitted.labels[:800]
        assert purity(public, truth) > 0.95, f"seed {seed}: public subjects merged ({purity(public, truth):.2f})"
        rows = {int(np.bincount(public[truth == subject]).argmax()) for subject in range(4)}
        assert len(rows) == 4, f"seed {seed}: two public subjects share a row"


def test_register_mass_follows_the_square_root_of_size():
    """The smaller register's share of the mass is sqrt(n_s) / (sqrt(n_s) + sqrt(n_p)):
    more than its raw share, far less than half once it is small."""
    registers = np.array(["grassroots"] * 5500 + ["state"] * 150)
    w = topics.register_mass(registers)
    share = w[5500:].sum() / w.sum()
    expected = np.sqrt(150) / (np.sqrt(150) + np.sqrt(5500))
    assert abs(share - expected) < 1e-9 and 0.1 < share < 0.2, share
    # Never below the register's raw share.
    even = np.array(["grassroots"] * 100 + ["state"] * 100)
    assert np.allclose(topics.register_mass(even), 1.0)


def test_a_few_releases_do_not_name_a_topic_of_posts():
    """"Campaign swachhata": 205 releases about cleanliness inside a topic of
    5,011 posts about everything else. The releases' words were concentrated
    and the posts' were not, so the releases named the topic. A register with
    under a quarter of a topic must not name it."""
    rng = np.random.default_rng(8)
    filler = [f"w{i}" for i in range(2000)]
    texts, registers, labels = [], [], []
    for topic, (subject, official) in enumerate([("metro", "swachhata cleanliness"), ("food", "pension claims")]):
        for _ in range(400):
            words = list(rng.choice(filler, size=8))
            # A weak subject, as in a diffuse topic of posts.
            if rng.random() < 0.15:
                words.append(subject)
            texts.append(" ".join(words)); registers.append("grassroots"); labels.append(topic)
        # Just under a quarter of the topic, every one on its own subject.
        for _ in range(120):
            texts.append(f"shri {official} " + " ".join(rng.choice(filler, size=4)))
            registers.append("state"); labels.append(topic)
    named, _ = topics.label_topics(texts, registers, np.array(labels), 2, stop_words=set())
    assert named[0] and named[0][0]["term"] == "metro", named[0][:3]
    assert named[1] and named[1][0]["term"] == "food", named[1][:3]
    leaked = {t["term"] for terms in named for t in terms} & {"swachhata", "cleanliness", "pension", "claims"}
    assert not leaked, f"the releases named a topic of posts: {leaked}"


def test_missing_embeddings_get_no_topic():
    rng = np.random.default_rng(5)
    basis = directions(rng, 7)
    x, registers, _, _ = window(rng, [0, 1], basis[:6], basis[6])
    x[:5] = np.nan
    fitted = topics.fit(x, registers, 2, random_state=0)
    assert (fitted.labels[:5] == -1).all() and (fitted.labels[5:] >= 0).all()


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
