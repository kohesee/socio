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

── Where the clustering happens ───────────────────────────────────────────────

Not in the 1,024 raw dimensions. e5 embeddings occupy a narrow cone: on a real
week every document sat 0.42–0.49 from every topic centre, the median margin
between a post's nearest and second-nearest topic was 3–5%, and posts that
matched no subject were scattered almost arbitrarily — then piled into
whichever topic was nearest. So after erasure the window is centred, reduced to
CLUSTER_DIMS principal components and put back on the unit sphere (ClusterSpace),
which removes the shared direction the cone points along. The median margin
roughly doubles (0.04 → 0.09 on four real weeks).

── Register mass ──────────────────────────────────────────────────────────────

A week is ~150 releases to ~5,500 public posts. Unweighted, the state could
only form topics out of whatever the public left unexplained. Equal mass was
the first answer and over-corrected: each release weighed as much as thirty
posts, ten of sixteen topics went to clusters of 2–31 releases, and the public
— 97% of the documents — was squeezed into a few catch-alls of 1,000+ posts
(job ads, fuel prices, a lost Uber parcel) that then attached themselves to
release topics and were named after them ("Campaign swachhata": 205 releases,
5,011 unrelated posts). The smaller register now gets a share of the mass
proportional to the square root of its size: about 15% for 150 releases against
5,500 posts, never less than its raw share (register_mass).

── A temporal prior, and rows that own topics ─────────────────────────────────

Each window is a k-means fit whose anchored rows start at, and are pulled
toward, the previous window's centroid for the topic owning that row:

    c_k = (Σ_{i∈k} w_i x_i + λ m̄ c_k^prev) / (Σ_{i∈k} w_i + λ m̄)

— the posterior mean under a Gaussian prior centred on last week's centroid,
worth λ of a typical topic's mass m̄. It is the embedding counterpart of the
NMF model's λ‖H − H_prev‖². Unanchored rows are seeded by k-means++ away from
the anchored ones, so a new subject has somewhere to form, and the worker
decides whether it earned a topic.

Centroids are stored in the raw embedding space and mapped through the current
window's eraser and cluster space before use, so last week's centroid stays
meaningful when this week's eraser and principal components differ. The update
above runs in the cluster space; the stored centroid is the same posterior mean
taken over the raw embeddings.

── Labels ─────────────────────────────────────────────────────────────────────

A topic is named only by the registers that hold at least MIN_LABEL_SHARE of
its documents. The registers rarely discuss the same thing in the same week —
on four real weeks, when a topic held both, its releases and its posts shared
almost no distinctive words (Jaccard 0.00–0.04) — so a few releases sitting in
a topic of posts are not evidence of a shared subject, and must not name it.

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

#: What the token pattern leaves of a contraction ("I've" → "ve", "wasn't" →
#: "wasn"). Frequent in posts and in no stopword list, so they named topics
#: ("Parents ve").
CONTRACTION_FRAGMENTS = frozenset({
    "ve", "ll", "re", "didn", "doesn", "don", "isn", "wasn", "weren", "aren", "hasn", "haven",
    "hadn", "couldn", "wouldn", "shouldn", "mustn", "needn", "won", "ain", "im", "ive", "dont",
})

#: Principal components kept for clustering; see ClusterSpace.
CLUSTER_DIMS = 64

#: A register names a topic only if it holds at least this share of it.
MIN_LABEL_SHARE = 0.25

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
    #: Each document's second-nearest row, −1 if none: where it goes if the
    #: worker refuses its row as a new topic.
    alternative: np.ndarray
    continued: list[bool]
    #: Weighted within-topic sum of squares in the erased space.
    inertia: float
    n_iter: int
    top_terms: list[list[dict]] = field(default_factory=list)
    vocabulary: int = 0


def register_mass(registers: np.ndarray) -> np.ndarray:
    """Weights giving the smaller register a share of the mass proportional to
    the square root of its size; see the module notes.

    150 releases against 5,500 posts get about 15% (equal mass gave them 50%,
    and with it most of the topics); a gap week's 13 releases about 5%, so a
    dozen documents cannot take over a fit. Never less than the register's raw
    share: the correction only ever raises a minority's say. Other registers
    keep weight 1. Linear weights: k-means weights enter the objective linearly.
    """
    weights = np.ones(len(registers), dtype=np.float64)
    counts = {r: int((registers == r).sum()) for r in ("state", "grassroots")}
    if min(counts.values()) == 0:
        return weights
    minority, majority = sorted(counts, key=counts.get)
    total = counts[minority] + counts[majority]
    root_minority, root_majority = np.sqrt(counts[minority]), np.sqrt(counts[majority])
    share = max(root_minority / (root_minority + root_majority), counts[minority] / total)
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


class ClusterSpace:
    """Erased embeddings, centred, reduced by PCA and put on the unit sphere.

    Fitted on one window. Anything mapped into it — documents, last window's
    centroids — goes through the same erasure first, then this.
    """

    def __init__(self, x_erased: np.ndarray, dims: int = CLUSTER_DIMS, random_state: int = 0) -> None:
        self.mean = x_erased.mean(0)
        dims = int(min(dims, x_erased.shape[0] - 1, x_erased.shape[1]))
        self.components = None
        if dims >= 2:
            from sklearn.decomposition import PCA

            self.components = PCA(n_components=dims, random_state=random_state).fit(x_erased - self.mean).components_

    def __call__(self, x_erased: np.ndarray) -> np.ndarray:
        z = np.atleast_2d(x_erased) - self.mean
        if self.components is not None:
            z = z @ self.components.T
        return z / np.maximum(np.linalg.norm(z, axis=1, keepdims=True), 1e-12)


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


def _lloyd(z, w, centroids, prior, prior_mass):
    """Weighted Lloyd iterations in the cluster space, with a per-row prior.

    Returns centroids, labels, iterations and the objective: weighted
    within-topic squares plus the prior penalty.
    """
    n, k = len(z), len(centroids)
    centroids = centroids.copy()
    # Assignment only needs the argmin, so float32 and precomputed norms.
    z32 = z.astype(np.float32)
    z_sq = (z32 * z32).sum(1)
    labels = np.full(n, -1)
    n_iter = 0
    for n_iter in range(1, MAX_ITER + 1):
        c32 = centroids.astype(np.float32)
        new_labels = (-2 * z32 @ c32.T + (c32 * c32).sum(1)[None, :] + z_sq[:, None]).argmin(1)
        changed = int((new_labels != labels).sum())
        labels = new_labels
        one_hot = np.zeros((n, k))
        one_hot[np.arange(n), labels] = w
        denom = one_hot.sum(0) + prior_mass
        update = denom > 0
        centroids[update] = (
            ((one_hot.T @ z)[update] + prior_mass[update, None] * prior[update]) / denom[update, None]
        )
        # An unanchored row that lost every document keeps its last position;
        # it carries no documents and the worker will not make it a topic.
        #
        # Stop when almost nothing moves: exact convergence spends its last
        # dozens of iterations trading a few boundary documents back and forth.
        if changed <= CONVERGED_SHARE * n:
            break
    within = float((w * ((z - centroids[labels]) ** 2).sum(1)).sum())
    anchored = prior_mass > 0
    penalty = 0.0
    if anchored.any():
        penalty = float((prior_mass[anchored] * ((centroids[anchored] - prior[anchored]) ** 2).sum(1)).sum())
    return centroids, labels, n_iter, within + penalty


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
    alternative_out = np.full(len(embeddings), -1, dtype=np.int64)
    if k <= 0:
        return TopicFit(np.zeros((0, d)), labels_out, confidence_out, alternative_out, [], 0.0, 0)

    erase = RegisterEraser(x_raw, reg)
    x_erased = erase(x_raw)
    space = ClusterSpace(x_erased, random_state=random_state)
    z = space(x_erased)
    w = register_mass(reg)
    rng = np.random.default_rng(random_state)

    anchor = np.zeros(k, dtype=bool)
    prior_raw = np.zeros((k, d))
    if prior is not None and anchored is not None and evolution_rate > 0:
        rows = min(k, len(prior), len(anchored))
        anchor[:rows] = np.asarray(anchored[:rows], dtype=bool) & ~np.isnan(prior[:rows]).any(1)
        prior_raw[anchor] = prior[:rows][anchor[:rows]]
    # Last window's centroids, seen through this window's eraser and space.
    prior_z = np.zeros((k, z.shape[1]))
    if anchor.any():
        prior_z[anchor] = space(erase(prior_raw[anchor]))

    lam = np.where(anchor, float(evolution_rate), 0.0)
    prior_mass = lam * (w.sum() / k)
    free = np.flatnonzero(~anchor)

    # Restarts vary only the free rows' seeds; anchored rows always start at
    # their prior. k-means++ from one seed lands in a poor local optimum about
    # half the time on the synthetic test (two subjects merged, a stray topic
    # of twenty state documents), and the objective tells the good fits apart.
    best = None
    for _ in range(N_INIT if len(free) else 1):
        start = prior_z.copy()
        if len(free):
            start[free] = z[_seed_free_rows(z, w, prior_z[anchor], len(free), rng)]
        result = _lloyd(z, w, start, prior_z, prior_mass)
        if best is None or result[3] < best[3]:
            best = result
    centroids_z, labels, n_iter, _ = best

    # The stored centroid is the same posterior mean taken in the raw space, so
    # the next window can map it through its own eraser and space. A free row
    # left empty is never stored; it gets zeros rather than NaN, which would
    # not survive the JSON response.
    one_hot = np.zeros((n, k))
    one_hot[np.arange(n), labels] = w
    denom = one_hot.sum(0) + prior_mass
    centroids_raw = np.zeros((k, d))
    filled = denom > 0
    centroids_raw[filled] = (
        (one_hot.T @ x_raw)[filled] + prior_mass[filled, None] * prior_raw[filled]
    ) / denom[filled, None]

    distances = _squared_distances(z, centroids_z)
    ranked = np.argsort(distances, axis=1)
    order = np.sqrt(np.take_along_axis(distances, ranked, axis=1))
    nearest = order[:, 0]
    second = order[:, 1] if k > 1 else nearest
    confidence = np.where(second > 0, 1 - nearest / np.maximum(second, 1e-12), 0.0)
    inertia = float((w * distances[np.arange(n), labels]).sum())

    labels_out[present] = labels
    confidence_out[present] = np.clip(confidence, 0.0, 1.0)
    if k > 1:
        # The nearest row other than its own: its own row is the argmin after
        # the last update, which is almost always ranked[:, 0].
        own_first = ranked[:, 0] == labels
        alternative_out[present] = np.where(own_first, ranked[:, 1], ranked[:, 0])
    return TopicFit(
        centroids=centroids_raw,
        labels=labels_out,
        confidence=confidence_out,
        alternative=alternative_out,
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
            stop_words=sorted(set(stop_words) | CONTRACTION_FRAGMENTS), min_df=min(MIN_LABEL_DF, len(documents)),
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
        topic_size = sum(n_all_topics[topic] for _, n_all_topics, _, _ in strata)
        for df_all_topics, n_all_topics, df_total, n_total in strata:
            df_in, n_in = df_all_topics[topic], n_all_topics[topic]
            df_out, n_out = df_total - df_in, n_total - n_in
            if n_in < MIN_STRATUM_DOCS or n_out < MIN_STRATUM_DOCS:
                continue
            # A register holding a small part of the topic does not name it;
            # see the module notes.
            if n_in < MIN_LABEL_SHARE * topic_size:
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
