"""Diachronic semantic shift detection.

Hamilton, Leskovec & Jurafsky (2016), "Diachronic Word Embeddings Reveal
Statistical Laws of Semantic Change" — the PPMI-SVD route, with Procrustes
alignment between windows and a local-neighbourhood measure of change.

── Why this is here rather than in TypeScript ──────────────────────────────────

The pipeline this replaces was correct and hand-written: a co-occurrence
builder, a PPMI transform, a randomised truncated SVD (Halko et al.), Jacobi
eigendecomposition, modified Gram-Schmidt, and an orthogonal Procrustes solve.
Roughly 840 lines of loops implementing linear algebra that NumPy and SciPy
already have, tested only against properties it was written to satisfy because
there was no reference implementation to compare with.

Here the Procrustes solve is one call to `scipy.linalg.svd`, the truncated
decomposition is `sklearn.utils.extmath.randomized_svd`, and every similarity is
a matrix product rather than a triple-nested loop.

More usefully, `test_drift.py` applies a random orthogonal rotation on purpose
and checks the aligner undoes it to within 1e-8. That is a correctness check the
hand-written version had no way to make, and it is the one that matters: a
transposed matrix in the Procrustes solve still yields plausible drift scores
for every word, so the failure is silent.

── The measure ─────────────────────────────────────────────────────────────────

Global cosine distance between a word's vector in two windows is the obvious
measure and it does not work at this corpus size: it ranks sampling noise above
real change. Measured on this corpus, the planted road-to-digital shift of
"gateway" came 83rd by that measure, at 0.061.

Hamilton's local neighbourhood measure asks a different question — not "did the
vector move" but "did the company it keeps change". A word is described by its
similarity to its own neighbours, then and now, and those two descriptions are
compared. The same planted shift ranks 1st at 0.948.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy import sparse
from scipy.linalg import svd
from sklearn.utils.extmath import randomized_svd

#: Terms seen fewer times than this in a window are not embedded at all.
MIN_TERM_FREQUENCY = 5

#: Context window, in tokens either side.
CONTEXT_RADIUS = 4

#: Embedding dimensionality.
#:
#: Must match embedding_store.vector_data, which is declared vector(256). The
#: mismatch is not caught anywhere until Postgres rejects the insert — the drift
#: scores themselves come out perfectly well at any dimensionality, so a wrong
#: value here produces correct-looking analysis and silently stores nothing.
DIMENSIONS = 256

#: Neighbours considered when describing a word by its company.
NEIGHBOURHOOD = 25

#: Below this many shared basis words the local measure is itself unstable, and
#: the global one is reported instead rather than a number built on three words.
MIN_BASIS = 6


@dataclass
class WindowEmbedding:
    """One window's vocabulary and vectors."""

    terms: list[str]
    vectors: np.ndarray  # (n_terms, dims), L2-normalised rows
    counts: dict[str, int]
    index: dict[str, int] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.index:
            self.index = {term: i for i, term in enumerate(self.terms)}


def build_cooccurrence(
    sentences: list[list[str]],
    min_frequency: int = MIN_TERM_FREQUENCY,
    radius: int = CONTEXT_RADIUS,
) -> tuple[sparse.csr_matrix, list[str], dict[str, int]]:
    """Symmetric co-occurrence counts within a sliding context window.

    Sparse from the start. A dense vocabulary-squared matrix is mostly zeros and
    the corpus decides how big it is, which is a good way to run a laptop out of
    memory on a window that happens to be wordy.
    """
    counts: dict[str, int] = {}
    for sentence in sentences:
        for token in sentence:
            counts[token] = counts.get(token, 0) + 1

    vocabulary = sorted(term for term, n in counts.items() if n >= min_frequency)
    index = {term: i for i, term in enumerate(vocabulary)}
    if not vocabulary:
        return sparse.csr_matrix((0, 0)), [], {}

    rows: list[int] = []
    cols: list[int] = []

    for sentence in sentences:
        ids = [index[t] for t in sentence if t in index]
        for position, centre in enumerate(ids):
            lo = max(0, position - radius)
            hi = min(len(ids), position + radius + 1)
            for other in range(lo, hi):
                if other == position:
                    continue
                rows.append(centre)
                cols.append(ids[other])

    size = len(vocabulary)
    matrix = sparse.coo_matrix(
        (np.ones(len(rows), dtype=np.float64), (rows, cols)),
        shape=(size, size),
    ).tocsr()

    return matrix, vocabulary, {t: counts[t] for t in vocabulary}


def apply_ppmi(matrix: sparse.csr_matrix, alpha: float = 0.75) -> sparse.csr_matrix:
    """Positive pointwise mutual information, with context distribution smoothing.

    Raising the context distribution to alpha (Levy, Goldberg & Dagan 2015)
    flattens it, which damps the pull of very frequent context words. Without it
    the leading dimensions describe how common a word's neighbours are rather
    than which neighbours they are.
    """
    if matrix.nnz == 0:
        return matrix

    total = matrix.sum()
    row_sums = np.asarray(matrix.sum(axis=1)).ravel()
    col_sums = np.asarray(matrix.sum(axis=0)).ravel() ** alpha
    col_total = col_sums.sum()

    coo = matrix.tocoo()
    with np.errstate(divide="ignore", invalid="ignore"):
        pmi = np.log(
            (coo.data / total)
            / ((row_sums[coo.row] / total) * (col_sums[coo.col] / col_total))
        )

    pmi[~np.isfinite(pmi)] = 0.0
    np.maximum(pmi, 0.0, out=pmi)  # the *positive* in PPMI

    return sparse.coo_matrix((pmi, (coo.row, coo.col)), shape=matrix.shape).tocsr()


def embed_window(
    sentences: list[list[str]],
    dimensions: int = DIMENSIONS,
    min_frequency: int = MIN_TERM_FREQUENCY,
    random_state: int = 42,
) -> WindowEmbedding:
    """Embed one window: co-occurrence, PPMI, truncated SVD."""
    matrix, vocabulary, counts = build_cooccurrence(sentences, min_frequency)
    if not vocabulary:
        return WindowEmbedding(terms=[], vectors=np.zeros((0, dimensions)), counts={})

    ppmi = apply_ppmi(matrix)
    rank = int(min(dimensions, min(ppmi.shape) - 1))
    if rank < 2:
        return WindowEmbedding(terms=[], vectors=np.zeros((0, dimensions)), counts={})

    u, s, _ = randomized_svd(ppmi, n_components=rank, n_iter=5, random_state=random_state)

    # U·sqrt(S) rather than U·S: the symmetric weighting is what Levy & Goldberg
    # found works better for similarity, and similarity is all this is used for.
    vectors = u * np.sqrt(s)

    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    vectors = vectors / np.maximum(norms, 1e-12)

    # Always `dimensions` wide. A window with fewer distinct terms than that has
    # a lower-rank SVD, and two windows of different width cannot be aligned:
    # Procrustes failed with "245 is different from 256" on the synthetic
    # corpus's smaller windows, and the half-windows of the noise control are
    # smaller still. Zero columns change no cosine and no rotation, and
    # embedding_store's vector(256) needs the full width regardless.
    if vectors.shape[1] < dimensions:
        vectors = np.pad(vectors, ((0, 0), (0, dimensions - vectors.shape[1])))

    return WindowEmbedding(terms=vocabulary, vectors=vectors, counts=counts)


def align(base: WindowEmbedding, current: WindowEmbedding) -> WindowEmbedding:
    """Rotate `current` onto `base` by orthogonal Procrustes.

    Two SVD embeddings of different windows are in unrelated coordinate systems —
    the factorisation is only defined up to rotation — so comparing a word's
    vector across them without aligning first measures the arbitrary difference
    between two bases, not meaning.

    Orthogonal Procrustes finds the rotation that best superimposes them over
    their shared vocabulary. Rotation only: no scaling, no reflection beyond what
    the orthogonal solution gives, because anything that distorts distances would
    change the very quantity being measured.
    """
    shared = [t for t in current.terms if t in base.index]
    if len(shared) < 10:
        return current

    a = base.vectors[[base.index[t] for t in shared]]
    b = current.vectors[[current.index[t] for t in shared]]

    # argmin ‖B·R − A‖_F over orthogonal R is U·Vᵀ from the SVD of BᵀA.
    u, _, vt = svd(b.T @ a)
    rotation = u @ vt

    rotated = current.vectors @ rotation
    norms = np.linalg.norm(rotated, axis=1, keepdims=True)

    return WindowEmbedding(
        terms=current.terms,
        vectors=rotated / np.maximum(norms, 1e-12),
        counts=current.counts,
    )


@dataclass
class DriftMeasurement:
    term: str
    score: float
    global_score: float
    baseline_count: int
    current_count: int
    baseline_neighbours: list[str]
    current_neighbours: list[str]


def measure(
    base: WindowEmbedding,
    aligned: WindowEmbedding,
    min_occurrences: int = 10,
    neighbourhood: int = NEIGHBOURHOOD,
) -> list[DriftMeasurement]:
    """Score every comparable term by how much its neighbourhood changed.

    Similarities are computed for the eligible terms against the comparable
    vocabulary (E×V), not for the whole vocabulary against itself (V×V). On the
    synthetic corpus V was a few hundred and the square was free; on a week of
    real Reddit and PIB text V is several thousand and each square matrix was
    hundreds of megabytes, computed for rows nothing read.
    """
    comparable = [t for t in aligned.terms if t in base.index]
    if not comparable:
        return []

    position = {t: i for i, t in enumerate(comparable)}
    eligible = [
        t for t in comparable
        if base.counts.get(t, 0) >= min_occurrences
        and aligned.counts.get(t, 0) >= min_occurrences
    ]
    if not eligible:
        return []

    base_sub = base.vectors[[base.index[t] for t in comparable]].astype(np.float32)
    cur_sub = aligned.vectors[[aligned.index[t] for t in comparable]].astype(np.float32)
    rows = np.array([position[t] for t in eligible])

    # Rows are normalised, so a dot product is a cosine.
    base_sim = base_sub[rows] @ base_sub.T
    cur_sim = cur_sub[rows] @ cur_sub.T
    # A word is not its own neighbour.
    base_sim[np.arange(len(rows)), rows] = -np.inf
    cur_sim[np.arange(len(rows)), rows] = -np.inf

    k = min(neighbourhood, len(comparable) - 1)
    if k < 1:
        return []

    def top_k(matrix: np.ndarray) -> np.ndarray:
        part = np.argpartition(-matrix, k - 1, axis=1)[:, :k]
        order = np.take_along_axis(matrix, part, axis=1).argsort(axis=1)[:, ::-1]
        return np.take_along_axis(part, order, axis=1)

    base_nb_idx = top_k(base_sim)
    cur_nb_idx = top_k(cur_sim)

    out: list[DriftMeasurement] = []
    for r, term in enumerate(eligible):
        i = rows[r]
        base_nb = [comparable[j] for j in base_nb_idx[r]]
        cur_nb = [comparable[j] for j in cur_nb_idx[r]]
        global_score = float(1.0 - np.dot(base_sub[i], cur_sub[i]))

        basis = np.union1d(base_nb_idx[r], cur_nb_idx[r])
        if len(basis) < MIN_BASIS:
            score = global_score
        else:
            # The local measure: describe the word by its similarity to its own
            # neighbours in each window, then compare those two descriptions.
            v_before = base_sim[r, basis]
            v_after = cur_sim[r, basis]
            denom = float(np.linalg.norm(v_before) * np.linalg.norm(v_after))
            score = float(1.0 - np.dot(v_before, v_after) / denom) if denom > 1e-12 else 0.0

        out.append(
            DriftMeasurement(term, score, global_score,
                             base.counts[term], aligned.counts[term],
                             base_nb[:12], cur_nb[:12])
        )

    out.sort(key=lambda m: m.score, reverse=True)
    return out


# ── The noise floor ─────────────────────────────────────────────────────────

@dataclass
class Control:
    """How far a term moved between periods, against how far it moves within one."""

    #: Mean score across the four cross-period half-window comparisons.
    between: float
    #: Mean score across the two same-period comparisons — the noise floor.
    within: float
    #: between − within. The quantity a shift is flagged on.
    excess: float
    #: Every cross-period comparison scored above every same-period one.
    consistent: bool


def split_by_group(
    sentences: list[list[str]],
    groups: list[int] | None,
    rng: np.random.Generator,
) -> tuple[list[list[str]], list[list[str]]]:
    """Split a window in two at random, keeping each document's sentences together.

    By document, not by sentence. A sentence-level split puts half of every long
    PIB release in each half, the two halves then share whole documents' worth
    of phrasing, and the noise floor comes out lower than two real weeks could
    ever achieve — which is the one direction this estimate must not err in.
    """
    if groups is None or len(groups) != len(sentences):
        groups = list(range(len(sentences)))
    unique = np.unique(np.asarray(groups))
    chosen = set(rng.permutation(unique)[: len(unique) // 2].tolist())
    first = [s for s, g in zip(sentences, groups) if g in chosen]
    second = [s for s, g in zip(sentences, groups) if g not in chosen]
    return first, second


def noise_controls(
    baseline: list[list[str]],
    current: list[list[str]],
    baseline_groups: list[int] | None,
    current_groups: list[int] | None,
    *,
    dimensions: int,
    min_frequency: int,
    min_occurrences: int,
    random_state: int = 42,
) -> dict[str, Control]:
    """The control that makes a drift score interpretable.

    A drift score on its own has no scale. Every word's neighbourhood wobbles
    from one sample of text to the next, and how much depends on its frequency,
    its polysemy and how varied the week was — measured on real text, the
    median word "drifts" about as far between two random halves of the SAME
    week as between two different weeks. A threshold on the raw score therefore
    flags hundreds of words, and ranks them by how noisy they are.

    So each window is split into halves and the measurement is repeated at
    identical sample sizes: four comparisons across the two periods, two within
    each. A word has changed only if it moves further between periods than it
    does within one. This is the shuffled-corpus control of Dubossarsky,
    Weinshall & Grossman (2017), done per term rather than for the corpus.
    """
    rng = np.random.default_rng(random_state)
    b1, b2 = split_by_group(baseline, baseline_groups, rng)
    c1, c2 = split_by_group(current, current_groups, rng)

    half_frequency = max(3, min_frequency // 2)
    half_occurrences = max(3, min_occurrences // 2)
    halves = {
        name: embed_window(part, dimensions=dimensions, min_frequency=half_frequency,
                           random_state=random_state)
        for name, part in (("b1", b1), ("b2", b2), ("c1", c1), ("c2", c2))
    }

    def scores(a: str, b: str) -> dict[str, float]:
        x, y = halves[a], halves[b]
        if not x.terms or not y.terms:
            return {}
        return {m.term: m.score for m in measure(x, align(x, y), min_occurrences=half_occurrences)}

    between = [scores("b1", "c1"), scores("b2", "c2"), scores("b1", "c2"), scores("b2", "c1")]
    within = [scores("b1", "b2"), scores("c1", "c2")]

    out: dict[str, Control] = {}
    for term in set().union(*between) if between else set():
        cross = [s[term] for s in between if term in s]
        same = [s[term] for s in within if term in s]
        # Both periods must contribute a noise estimate: a term too rare to be
        # measured within a period is too rare to be claimed across them.
        if len(cross) < 2 or len(same) < 2:
            continue
        b, w = float(np.mean(cross)), float(np.mean(same))
        out[term] = Control(between=b, within=w, excess=b - w, consistent=min(cross) > max(same))
    return out


# ── Which words can undergo semantic change ─────────────────────────────────

#: Sentences sampled when deciding a term's part of speech. Enough to settle
#: whether a word is usually a noun; far short of tagging the whole window,
#: which would cost more than the filter saves.
POS_SAMPLE_SENTENCES = 400

#: A term must be tagged one of these in most of its appearances.
NOUN_TAGS = {"NOUN", "PROPN"}


def noun_vocabulary(sentences: list[list[str]], sample: int = POS_SAMPLE_SENTENCES) -> set[str]:
    """The terms that behave as nouns in this window.

    Semantic shift detection needs restricting to words that *have* a sense to
    shift. Run unrestricted, the detector's top results on this corpus were
    `empty`, `stays`, `months` and `may` — an adjective, a verb, a time noun and
    a modal — above `gateway`, which is the one word in the corpus that actually
    changed meaning.

    That is not the detector misfiring. Those words genuinely did change the
    company they keep, because the company an adjective keeps is whatever it was
    describing that week: "empty" sits beside tanks in a window about water and
    beside forms in a window about paperwork. The neighbourhood moved; the word
    did not. Measuring it and reporting it as meaning change is a category
    error, and it buries the one real finding under five spurious ones.

    Restricting to nouns is the standard move in this literature — noun sense
    change is the canonical case — and it is cheap here because the tagger is
    already resident in this process for concept extraction.
    """
    from .entities import _tagger

    try:
        tagger = _tagger()
    except Exception:  # noqa: BLE001 — a missing model must not fail the stage
        return set()

    # Longer sentences first: a term's grammatical role is clearer with context
    # around it, and a window's short fragments settle nothing.
    ordered = sorted(sentences, key=len, reverse=True)[:sample]
    texts = [" ".join(tokens) for tokens in ordered if len(tokens) >= 3]
    if not texts:
        return set()

    tallies: dict[str, dict[str, int]] = {}

    for start in range(0, len(texts), 64):
        batch = texts[start : start + 64]
        tagged_batch = tagger(batch)
        if tagged_batch and isinstance(tagged_batch[0], dict):
            tagged_batch = [tagged_batch]

        for tagged in tagged_batch:
            word = ""
            tag = ""
            for token in tagged:
                piece = token.get("word", "")
                current = token.get("entity") or token.get("entity_group") or ""
                if piece.startswith("##"):
                    word += piece[2:]
                    continue
                if word:
                    counts = tallies.setdefault(word, {})
                    counts[tag] = counts.get(tag, 0) + 1
                word, tag = piece, current
            if word:
                counts = tallies.setdefault(word, {})
                counts[tag] = counts.get(tag, 0) + 1

    nouns: set[str] = set()
    for term, counts in tallies.items():
        total = sum(counts.values())
        if total == 0:
            continue
        noun_share = sum(n for tag, n in counts.items() if tag in NOUN_TAGS) / total
        # A clear majority, not a plurality: words that are noun about half the
        # time are exactly the ambiguous ones whose neighbourhoods wander.
        if noun_share >= 0.6:
            nouns.add(term)

    return nouns
