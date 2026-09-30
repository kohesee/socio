"""Dynamic topic modelling.

The specification names Dynamic Topic Modelling twice, as a technique and as an
expected outcome, and names Python as the language for this layer. This is that.

── What scikit-learn does, and what it does not ────────────────────────────────

scikit-learn's NMF is used for everything it covers, because it is better than
anything worth hand-writing:

  · NNDSVD initialisation (Boutsidis & Gallopoulos 2008), derived from the
    data's own singular vectors rather than from noise. This matters more than
    it sounds. NMF is non-convex, so where a fit lands depends on where it
    starts, and random initialisation means the same documents under different
    seeds produce near-unrelated topics. A fixed seed does not fix that — it
    makes one arbitrary answer reproducible, and any change to the corpus
    reshuffles everything silently.

  · A coordinate-descent solver, which converges faster and more reliably than
    the multiplicative updates that are the easy thing to hand-write.

  · Fifteen years of edge cases found by people who were not us.

What scikit-learn has no notion of is *time*. `NMF` fits one matrix. It cannot
express that this window's topics should continue last window's, which is the
entire content of the word "dynamic". So that piece — and only that piece — is
implemented here:

    min ‖V − W·H‖²_F  +  λ‖H − H_prev‖²_F

In NumPy this is a handful of vectorised lines rather than the several hundred
of hand-rolled loops the same thing costs in a language without an array type,
and `test_dtm.py` checks it against scikit-learn directly: at λ = 0 this must
agree with `sklearn.decomposition.NMF`, which is a correctness check that simply
was not available before.

── Why not gensim's LdaSeqModel ────────────────────────────────────────────────

gensim ships Blei & Lafferty's LDA-DTM, which chains multinomial natural
parameters through a Gaussian state space. It is the canonical DTM and it is the
wrong fit here for a concrete reason: this pipeline is TF-IDF throughout, and
LDA wants counts. Feeding TF-IDF weights to a multinomial model is a category
error that produces plausible output. The NMF formulation of dynamic topic
modelling (Saha & Sindhwani 2012; Greene & Cross 2016, on political text)
operates on exactly the representation this project already has.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy.sparse import csr_matrix, issparse
from sklearn.decomposition import NMF
from sklearn.decomposition._nmf import _initialize_nmf

#: Guards the multiplicative updates against division by zero.
EPS = 1e-10

#: W-only updates run before the joint loop when a prior is supplied, to align
#: the document-topic matrix with the prior's topic ordering. See fit().
W_REALIGNMENT_STEPS = 15


@dataclass
class TopicModel:
    """A fitted window."""

    #: Topic-term weights, (k, n_terms).
    h: np.ndarray
    #: Document-topic weights, (n_docs, k).
    w: np.ndarray
    terms: list[str]
    #: Frobenius reconstruction error.
    error: float
    #: Reconstruction error plus the temporal penalty — what is minimised.
    objective: float
    n_iter: int
    #: Which topic rows continue a topic from the previous window.
    continued: list[bool] = field(default_factory=list)


def project_prior(
    previous_h: np.ndarray,
    previous_terms: list[str],
    terms: list[str],
    rank: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Re-express the previous window's topics over this window's vocabulary.

    Windows do not share a term list, so the prior has to be projected before it
    can be compared to anything. A term both windows carry keeps its weight; a
    term new to this window starts at zero, because there is no prior evidence
    about it and inventing a weight is the one thing a prior must not do; a term
    that has dropped out goes with its column.

    Returns the projected prior and a mask of which rows carry anything, since a
    topic whose vocabulary vanished entirely cannot be continued — anchoring to
    an all-zero row would drag it to zero rather than preserve it.
    """
    lookup = {term: i for i, term in enumerate(previous_terms)}
    prior = np.zeros((rank, len(terms)), dtype=np.float64)

    columns = np.array([lookup.get(term, -1) for term in terms])
    present = columns >= 0
    source_columns = columns[present]

    usable_rows = min(rank, previous_h.shape[0])
    if usable_rows > 0 and source_columns.size > 0:
        prior[:usable_rows, present] = previous_h[:usable_rows][:, source_columns]

    anchored = prior.sum(axis=1) > 0
    return prior, anchored


def fit(
    matrix: csr_matrix,
    terms: list[str],
    n_topics: int,
    *,
    previous_h: np.ndarray | None = None,
    previous_terms: list[str] | None = None,
    evolution_rate: float = 0.0,
    free_rows: list[bool] | None = None,
    max_iter: int = 400,
    tol: float = 1e-4,
    random_state: int = 42,
) -> TopicModel:
    """Fit one time slice of the dynamic topic model.

    With no prior this is a plain scikit-learn NMF. With one, the fit is
    regularised toward the previous window's topics and row *i* of the result
    continues row *i* of the prior by construction — which is what makes topic
    identity a property of the model rather than something reconstructed
    afterwards by comparing outputs.
    """
    rank = int(min(n_topics, matrix.shape[0], matrix.shape[1]))
    if rank <= 0 or matrix.shape[0] == 0 or matrix.shape[1] == 0:
        return TopicModel(
            h=np.zeros((0, len(terms))),
            w=np.zeros((matrix.shape[0], 0)),
            terms=terms,
            error=0.0,
            objective=0.0,
            n_iter=0,
            continued=[],
        )

    has_prior = (
        previous_h is not None
        and previous_terms is not None
        and evolution_rate > 0
        and previous_h.size > 0
    )

    if not has_prior:
        model = NMF(
            n_components=rank,
            init="nndsvda",
            solver="cd",
            max_iter=max_iter,
            tol=tol,
            random_state=random_state,
        )
        w = model.fit_transform(matrix)
        h = model.components_
        error = float(model.reconstruction_err_)
        return TopicModel(
            h=h,
            w=w,
            terms=terms,
            error=error,
            objective=error,
            n_iter=int(model.n_iter_),
            continued=[False] * rank,
        )

    prior, anchored = project_prior(previous_h, previous_terms, terms, rank)

    if free_rows is not None:
        for row, free in enumerate(free_rows[:rank]):
            if free:
                anchored[row] = False

    # Per-row lambda: an unanchored row is left free so a genuinely new topic can
    # form in it. Without spare rows a fixed-rank model can only ever deform the
    # topics it started with, and nothing new can appear.
    lam = np.where(anchored, float(evolution_rate), 0.0)[:, None]

    # Start from scikit-learn's NNDSVDa for the unanchored rows, and from the
    # prior for the anchored ones. Random starts would spend the first several
    # dozen iterations undoing the continuity the penalty exists to maintain.
    w, h = _initialize_nmf(matrix, rank, init="nndsvda", random_state=random_state)
    h = np.asarray(h, dtype=np.float64)
    w = np.asarray(w, dtype=np.float64)

    scale = float(np.sqrt(matrix.multiply(matrix).sum() / max(matrix.nnz, 1) / rank))
    rng = np.random.default_rng(random_state)
    for row in np.flatnonzero(anchored):
        h[row] = prior[row] + rng.uniform(0.01, 0.06, size=h.shape[1]) * scale

    v = matrix if issparse(matrix) else csr_matrix(matrix)

    # Realign W to the prior-initialised H before the joint updates begin.
    #
    # NNDSVD returns a W and an H that agree with each other, in NNDSVD's own
    # ordering of the topics. Overwriting H's anchored rows with the prior
    # leaves W pointing at a different ordering, and the first joint updates
    # resolve the contradiction by permuting rows — which destroys exactly the
    # identity the prior exists to preserve. Observed directly: two anchored
    # topics swapped rows between windows while still reporting as continued.
    #
    # A few W-only updates against the prior-initialised H fix the ordering
    # before anything can move. H is held still here, so this cannot pull topics
    # away from their past; it only decides which documents belong to them.
    for _ in range(W_REALIGNMENT_STEPS):
        w *= v.dot(h.T) / (w @ (h @ h.T) + EPS)
    v_norm_sq = float(v.multiply(v).sum())

    previous_objective = np.inf
    objective = np.inf
    error = np.inf
    n_iter = 0

    for n_iter in range(1, max_iter + 1):
        # ---- H update --------------------------------------------------------
        #
        # The gradient of ‖V − WH‖² + λ‖H − H_prev‖² with respect to H is
        #   2(WᵀWH − WᵀV) + 2λ(H − H_prev)
        # and the standard majorisation splits it into the negative part, which
        # becomes the numerator, and the positive part, the denominator:
        #   H ← H ⊙ (WᵀV + λ·H_prev) ⊘ (WᵀWH + λ·H)
        #
        # Both added terms are non-negative, so non-negativity holds without a
        # projection step, and at λ = 0 this is exactly Lee & Seung.
        wtv = v.T.dot(w).T  # (k, n_terms)
        wtw = w.T @ w
        numerator = wtv + lam * prior
        denominator = wtw @ h + lam * h + EPS
        h *= numerator / denominator

        # ---- W update --------------------------------------------------------
        # Unchanged: the penalty does not involve W.
        vht = v.dot(h.T)  # (n_docs, k)
        hht = h @ h.T
        w *= vht / (w @ hht + EPS)

        if n_iter % 10 == 0 or n_iter == max_iter:
            # ‖V − WH‖² expanded, so the dense reconstruction is never formed.
            cross = float(np.sum(h * wtv))
            quad = float(np.sum((wtw @ h) * h))
            error = float(np.sqrt(max(0.0, v_norm_sq - 2 * cross + quad)))

            delta = h - prior
            penalty = float(np.sum(lam * delta * delta))
            objective = float(np.sqrt(error * error + penalty))

            improvement = (previous_objective - objective) / (previous_objective or 1)
            if np.isfinite(improvement) and 0 <= improvement < tol:
                break
            previous_objective = objective

    return TopicModel(
        h=h,
        w=w,
        terms=terms,
        error=error,
        objective=objective,
        n_iter=n_iter,
        continued=[bool(x) for x in anchored],
    )


def describe(model: TopicModel, top_n: int = 12) -> list[dict]:
    """Summarise each topic by its highest-weighted terms."""
    out: list[dict] = []
    if model.h.size == 0:
        return out

    mass = model.w.sum(axis=0)
    total_mass = float(mass.sum()) or 1.0

    for topic in range(model.h.shape[0]):
        row = model.h[topic]
        order = np.argsort(row)[::-1][:top_n]
        out.append(
            {
                "index": topic,
                "topTerms": [
                    {"term": model.terms[j], "weight": float(row[j])}
                    for j in order
                    if row[j] > 0
                ],
                "mass": float(mass[topic]) / total_mass,
                "continued": model.continued[topic] if model.continued else False,
            }
        )
    return out


def assign(model: TopicModel) -> list[dict]:
    """Assign each document to its strongest topic, with a confidence."""
    if model.w.size == 0:
        return []

    totals = model.w.sum(axis=1)
    best = np.argmax(model.w, axis=1)
    confidence = np.where(totals > 0, model.w[np.arange(len(best)), best] / np.maximum(totals, EPS), 0.0)

    # A document with no weight on any topic has no topic. argmax of a zero row
    # is 0, so without this every such document was counted as belonging to
    # the first topic — eighty of them in one real week, all padding topic 0.
    return [
        {"topicIndex": int(best[i]) if totals[i] > 0 else -1, "confidence": float(confidence[i])}
        for i in range(model.w.shape[0])
    ]
