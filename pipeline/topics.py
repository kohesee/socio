"""Dynamic topic modelling on contextual document embeddings.

Replaces TF-IDF + NMF (the former dtm.py and vectorise.py). The factorisation found topics
from words that happened to co-occur in one week's documents, so it could not
tell that "tanker", "water supply" and "pani nahi aaya" are one subject, split a
subject whenever its vocabulary shifted, and had to throw away most of the
vocabulary to stop finding the register split instead of subjects. On the real
corpus its topics were dominated by whichever words the public repeated most
that week.

Here a document is its multilingual-e5-large embedding (encoder.py), computed
once and stored in `digital_content_master.embedding`, and a topic is a region
of embedding space. Three things carry over from the NMF model, because they
were answers to this project's problems rather than to NMF's:

── Register erasure, instead of the shared-vocabulary restriction ─────────────

Embeddings encode style as well as subject, and a press release differs in
style from a Reddit comment whatever it is about. Clustered raw, the documents
split by register first — the same failure the vocabulary restriction existed
to prevent. So register is erased from the window's embeddings with LEACE
(Belrose et al. 2023; senses.py), which removes every linear trace of it at
least cost to everything else, and topics are found in what remains.

The eraser is fitted on the window, so a subject only one register discusses
is register information too, and part of it is erased with the style. At a
realistic share — a state-only subject a seventh or a quarter of the week's
releases — it still gets its own topic (tests/test_topics.py); at nearly half
of them the eraser can merge it into a neighbouring subject.

── Equal register mass ────────────────────────────────────────────────────────

A week is ~150 releases to ~6,000 public posts. Unweighted, the state could
only form topics out of whatever the public left unexplained. Each register's
documents are weighted to equal total mass in the centroid updates — once the
smaller register has 100 documents in the window; below that its share
shrinks in proportion, so a source's gap week cannot make each of a dozen
releases weigh as much as a topic (register_mass).

── A temporal prior, and rows that own topics ─────────────────────────────────

Each window is a k-means fit whose anchored rows start at, and are pulled
toward, the previous window's centroid for the topic owning that row:

    c_k = (Σ_{i∈k} w_i x_i + λ m̄ c_k^prev) / (Σ_{i∈k} w_i + λ m̄)

— the posterior mean under a Gaussian prior centred on last week's centroid,
worth λ of a typical topic's mass m̄. It is the embedding counterpart of the
NMF model's λ‖H − H_prev‖². Unanchored rows are seeded by k-means++ away from
the anchored ones, so a new subject has somewhere to form, and the worker
decides whether it earned a topic.

Centroids are stored in the raw embedding space, not the erased one, and erased
with the current window's eraser before use. LEACE is affine, so the erased
mean of a set is the erasure of its raw mean; storing raw keeps last week's
centroid meaningful when this week's eraser differs slightly.

── Labels ─────────────────────────────────────────────────────────────────────

A topic is named by the words most over-represented in its documents: the
z-scored log odds ratio of document frequencies (Monroe, Colaresi & Quinn
2008), computed *within each register* — a topic's state documents against the
window's other state documents, its public documents against the other public
ones — and combined across registers by Stouffer's method. A register's filler
("shri", "hon'ble", "lol") is as common inside a topic as outside it among that
register's documents, so it cannot name a topic; a subject word can, even for a
topic only one register discusses. The NMF model restricted its vocabulary to
words both registers use to get the same effect, which left state-only topics
named by whatever generic words survived ("general matters").
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

import numpy as np

from .senses import _eraser, _moments

#: Two or more word characters, not purely digits: PIB prints the year on every
#: release, and a year is not a subject.
TOKEN_PATTERN = r"(?u)\b(?!\d+\b)\w\w+\b"

#: Maximum Lloyd iterations. A window converges in 10–30.
MAX_ITER = 100

#: Documents the smaller register needs in a window for an equal say in the
#: fit; see register_mass.
EQUAL_MASS_AT = 100

#: Restarts of the free rows' seeding; the lowest objective is kept.
N_INIT = 5

#: Lloyd iterations stop once fewer than this share of documents change topic.
CONVERGED_SHARE = 5e-3

#: Minimum documents a term must appear in within the window to label a topic.
MIN_LABEL_DF = 3

#: A register contributes to a topic's labels only with at least this many
#: documents on each side of the comparison.
MIN_STRATUM_DOCS = 3

#: A label term must be over-represented in the topic at the 5% level. Without
#: a floor, a term spread evenly across topics enters a label on rounding.
MIN_LABEL_Z = 1.96


@dataclass
class TopicFit:
    #: Raw-space centroids, (k, d): what the worker stores as the next prior.
    centroids: np.ndarray
    #: Topic per document, −1 for a document with no embedding.
    labels: np.ndarray
    #: Simplified silhouette per document, 1 − d_best / d_second, in [0, 1].
    confidence: np.ndarray
    continued: list[bool]
    #: Weighted within-topic sum of squares in the erased space.
    inertia: float
    n_iter: int
    top_terms: list[list[dict]] = field(default_factory=list)
    vocabulary: int = 0


def register_mass(registers: np.ndarray) -> np.ndarray:
    """Weights giving the state and grassroots registers equal total mass —
    once the smaller one has EQUAL_MASS_AT documents in the window.

    Below that, the smaller register's share of the mass shrinks in proportion
    (half at EQUAL_MASS_AT documents, a quarter at half as many). Equal mass
    regardless of size failed on the real snapshot: PIB has no releases for
    3–9 August, a window held 13 releases against 5,600 posts, each release
    weighed as much as 200 posts, and the fit gave single releases rows of their
    own while the public collapsed into two topics.

    Linear weights: k-means weights enter the objective linearly. (The NMF
    model scaled rows by the square root, since row scalings enter it squared.)
    """
    weights = np.ones(len(registers), dtype=np.float64)
    counts = {r: int((registers == r).sum()) for r in ("state", "grassroots")}
    if min(counts.values()) == 0:
        return weights
    minority, majority = sorted(counts, key=counts.get)
    total = counts[minority] + counts[majority]
    share = 0.5 * min(1.0, counts[minority] / EQUAL_MASS_AT)
    # Never below the register's own share of the documents: the correction
    # only ever raises a minority's say.
    share = max(share, counts[minority] / total)
    weights[registers == minority] = share * total / counts[minority]
    weights[registers == majority] = (1 - share) * total / counts[majority]
    return weights


class RegisterEraser:
    """LEACE for a binary register concept, fitted on one window's documents."""

    def __init__(self, x: np.ndarray, registers: np.ndarray, ridge: float = 1e-3) -> None:
        fit_rows = np.isin(registers, ("state", "grassroots"))
        self.fitted = None
        if fit_rows.sum() > 2 and len(np.unique(registers[fit_rows])) == 2:
            x_fit = x[fit_rows]
            self.fitted = _eraser(_moments(x_fit, registers[fit_rows] == "state"), x.shape[1], ridge)

    def __call__(self, x: np.ndarray) -> np.ndarray:
        if self.fitted is None:
            return x.astype(np.float64)
        mu, sigma, w, scale = self.fitted
        x64 = np.atleast_2d(x).astype(np.float64)
        return x64 - np.outer((x64 - mu) @ w, sigma) / scale


def _squared_distances(x: np.ndarray, centroids: np.ndarray) -> np.ndarray:
    d = (x * x).sum(1)[:, None] - 2 * x @ centroids.T + (centroids * centroids).sum(1)[None, :]
    return np.maximum(d, 0.0)


def _seed_free_rows(
    x: np.ndarray, weights: np.ndarray, fixed: np.ndarray, count: int, rng: np.random.Generator
) -> list[int]:
    """k-means++ (Arthur & Vassilvitskii 2007), continuing from fixed centres.

    Returns the indices of the documents chosen as seeds.
    """
    chosen: list[int] = []
    if len(fixed):
        nearest = _squared_distances(x, fixed).min(1)
    else:
        first = int(rng.choice(len(x), p=weights / weights.sum()))
        chosen.append(first)
        nearest = _squared_distances(x, x[first : first + 1])[:, 0]
    while len(chosen) < count:
        p = weights * nearest
        if p.sum() <= 0:
            p = weights
        pick = int(rng.choice(len(x), p=p / p.sum()))
        chosen.append(pick)
        nearest = np.minimum(nearest, _squared_distances(x, x[pick : pick + 1])[:, 0])
    return chosen


def _lloyd(x, x_raw, w, erase, centroids_raw, prior_raw, prior_mass):
    """Weighted Lloyd iterations with a per-row prior; centroids kept raw.

    Returns centroids, labels, iterations and the objective: weighted
    within-topic squares plus the prior penalty, both in the erased space.
    """
    n, k = len(x), len(centroids_raw)
    centroids_raw = centroids_raw.copy()
    # Assignment only needs the argmin, so float32 and precomputed document
    # norms: a real week is ~6,000 × 1,024, and the distances are most of the
    # cost of an iteration.
    x32 = x.astype(np.float32)
    x_sq = (x32 * x32).sum(1)
    labels = np.full(n, -1)
    n_iter = 0
    for n_iter in range(1, MAX_ITER + 1):
        c32 = erase(centroids_raw).astype(np.float32)
        new_labels = (-2 * x32 @ c32.T + (c32 * c32).sum(1)[None, :] + x_sq[:, None]).argmin(1)
        changed = int((new_labels != labels).sum())
        labels = new_labels
        one_hot = np.zeros((n, k))
        one_hot[np.arange(n), labels] = w
        mass = one_hot.sum(0)
        denom = mass + prior_mass
        update = denom > 0
        centroids_raw[update] = (
            ((one_hot.T @ x_raw)[update] + prior_mass[update, None] * prior_raw[update])
            / denom[update, None]
        )
        # An unanchored row that lost every document keeps its last position;
        # it carries no documents and the worker will not make it a topic.
        #
        # Stop when almost nothing moves. Exact convergence took ~50 iterations
        # per restart on a real week, the last twenty-odd trading 10–30 boundary
        # documents of 5,500 back and forth.
        if changed <= CONVERGED_SHARE * n:
            break
    erased = erase(centroids_raw)
    within = float((w * ((x - erased[labels]) ** 2).sum(1)).sum())
    anchored = prior_mass > 0
    penalty = 0.0
    if anchored.any():
        shift = erased[anchored] - erase(prior_raw[anchored])
        penalty = float((prior_mass[anchored] * (shift ** 2).sum(1)).sum())
    return centroids_raw, labels, n_iter, within + penalty


def fit(
    embeddings: np.ndarray,
    registers: list[str],
    n_topics: int,
    *,
    prior: np.ndarray | None = None,
    anchored: list[bool] | None = None,
    evolution_rate: float = 0.0,
    random_state: int = 42,
) -> TopicFit:
    """Fit one window.

    `embeddings` may contain NaN rows (documents not yet embedded); they get
    topic −1. `prior` is (n_topics, d) raw-space centroids, used for the rows
    `anchored` marks.
    """
    registers_array = np.asarray(registers)
    present = ~np.isnan(embeddings).any(1)
    x_raw = embeddings[present].astype(np.float64)
    reg = registers_array[present]
    n, d = x_raw.shape
    k = int(min(n_topics, n))

    labels_out = np.full(len(embeddings), -1, dtype=np.int64)
    confidence_out = np.zeros(len(embeddings))
    if k <= 0:
        return TopicFit(np.zeros((0, d)), labels_out, confidence_out, [], 0.0, 0)

    erase = RegisterEraser(x_raw, reg)
    x = erase(x_raw)
    w = register_mass(reg)
    rng = np.random.default_rng(random_state)

    anchor = np.zeros(k, dtype=bool)
    prior_raw = np.zeros((k, d))
    if prior is not None and anchored is not None and evolution_rate > 0:
        rows = min(k, len(prior), len(anchored))
        anchor[:rows] = np.asarray(anchored[:rows], dtype=bool) & ~np.isnan(prior[:rows]).any(1)
        prior_raw[anchor] = prior[:rows][anchor[:rows]]

    lam = np.where(anchor, float(evolution_rate), 0.0)
    typical_mass = w.sum() / k
    free = np.flatnonzero(~anchor)
    fixed = erase(prior_raw[anchor]) if anchor.any() else np.zeros((0, d))

    # Restarts vary only the free rows' seeds; anchored rows always start at
    # their prior. k-means++ from one seed lands in a poor local optimum about
    # half the time on the synthetic test (two subjects merged, a stray topic
    # of twenty state documents), and the objective tells the good fits apart.
    best = None
    for _ in range(N_INIT if len(free) else 1):
        start = np.zeros((k, d))
        start[anchor] = prior_raw[anchor]
        if len(free):
            seeds = _seed_free_rows(x, w, fixed, len(free), rng)
            start[free] = x_raw[seeds]
        result = _lloyd(x, x_raw, w, erase, start, prior_raw, lam * typical_mass)
        if best is None or result[3] < best[3]:
            best = result
    centroids_raw, labels, n_iter, _ = best

    distances = _squared_distances(x, erase(centroids_raw))
    order = np.sort(np.sqrt(distances), axis=1)
    nearest = order[:, 0]
    second = order[:, 1] if k > 1 else nearest
    confidence = np.where(second > 0, 1 - nearest / np.maximum(second, 1e-12), 0.0)
    inertia = float((w * distances[np.arange(n), labels]).sum())

    labels_out[present] = labels
    confidence_out[present] = np.clip(confidence, 0.0, 1.0)
    return TopicFit(
        centroids=centroids_raw,
        labels=labels_out,
        confidence=confidence_out,
        continued=[bool(a) for a in anchor],
        inertia=inertia,
        n_iter=n_iter,
    )


def label_topics(
    documents: list[str],
    registers: list[str],
    labels: np.ndarray,
    k: int,
    stop_words: set[str],
    top_n: int = 12,
) -> tuple[list[list[dict]], int]:
    """Keywords per topic by register-stratified log odds; see the module notes.

    Returns the terms per topic and the size of the vocabulary considered.
    """
    from sklearn.feature_extraction.text import CountVectorizer

    try:
        counter = CountVectorizer(
            lowercase=True, token_pattern=TOKEN_PATTERN, binary=True,
            stop_words=sorted(stop_words) or None, min_df=min(MIN_LABEL_DF, len(documents)),
        )
        presence = counter.fit_transform(documents)
    except ValueError:  # nothing survived
        return [[] for _ in range(k)], 0
    vocabulary = counter.get_feature_names_out()
    registers_array = np.asarray(registers)
    presence = presence.tocsr()
    alpha = 0.5
    labelled = labels >= 0

    # Per register: document frequency of every term in every topic, as one
    # sparse product, and the register's total over labelled documents.
    strata = []
    for register in np.unique(registers_array):
        rows = np.flatnonzero((registers_array == register) & labelled)
        if len(rows) == 0:
            continue
        membership = np.zeros((k, len(rows)))
        membership[labels[rows], np.arange(len(rows))] = 1.0
        df_in = np.asarray((presence[rows].T @ membership.T).T)  # (k, V)
        n_in = membership.sum(1)
        strata.append((df_in, n_in, np.asarray(presence[rows].sum(0)).ravel(), len(rows)))

    out: list[list[dict]] = []
    for topic in range(k):
        numerator = np.zeros(len(vocabulary))
        weight_sq = 0.0
        present_in_topic = np.zeros(len(vocabulary), dtype=bool)
        for df_all_topics, n_all_topics, df_total, n_total in strata:
            df_in, n_in = df_all_topics[topic], n_all_topics[topic]
            df_out, n_out = df_total - df_in, n_total - n_in
            if n_in < MIN_STRATUM_DOCS or n_out < MIN_STRATUM_DOCS:
                continue
            a, b = df_in + alpha, n_in - df_in + alpha
            c, d = df_out + alpha, n_out - df_out + alpha
            z = np.log((a / b) / (c / d)) / np.sqrt(1 / a + 1 / b + 1 / c + 1 / d)
            # Stouffer, weighted by the square root of the topic's documents in
            # this register: a register with two documents in the topic should
            # not outvote one with two hundred.
            numerator += np.sqrt(n_in) * z
            weight_sq += n_in
            present_in_topic |= df_in > 0
        if weight_sq == 0:
            out.append([])
            continue
        combined = np.where(present_in_topic, numerator / np.sqrt(weight_sq), -np.inf)
        order = np.argsort(-combined)[:top_n]
        out.append([
            {"term": str(vocabulary[j]), "weight": round(float(combined[j]), 4)}
            for j in order if np.isfinite(combined[j]) and combined[j] >= MIN_LABEL_Z
        ])
    return out, len(vocabulary)


def describe(fitted: TopicFit) -> list[dict]:
    """Per-topic summary in the shape the worker expects."""
    k = len(fitted.centroids)
    assigned = fitted.labels[fitted.labels >= 0]
    counts = np.bincount(assigned, minlength=k) if len(assigned) else np.zeros(k)
    total = max(int(counts.sum()), 1)
    return [
        {
            "index": topic,
            "topTerms": fitted.top_terms[topic] if topic < len(fitted.top_terms) else [],
            "mass": float(counts[topic]) / total,
            "continued": fitted.continued[topic],
        }
        for topic in range(k)
    ]
