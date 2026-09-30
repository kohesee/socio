"""Usage types: how each shared word is used, induced from its occurrences.

For one word, every occurrence in the corpus is encoded in context
(encoder.py) and the occurrences are clustered. A cluster is a *usage type* — a
recurring way the word is used. Some usage types are senses in the dictionary
sense ("reservation": a seat booking, a caste quota); many are narrower,
contextual regularities (quota-in-education, quota-in-legislatures), which is
the resolution the research question needs. The term follows Giulianelli, Del
Tredici & Fernández (2020), who also note that such clusters are not senses and
should not be called that.

── Three decisions that shape every result ─────────────────────────────────────

**One inventory per word, induced over everything.** Clustering each register
or each week separately would give each its own coordinates, and "the state
uses sense 2" would not mean the same as "the public uses sense 2". Pooling all
occurrences — both registers, every week — gives one set of usage types that
p(register, week) is then measured over.

**Register-balanced clustering.** A pooled clustering is decided by whoever has
most occurrences, and the public has far more on every word. Unweighted, a
usage type only PIB has — the procedural sense of a word — would be absorbed
into a public cluster, and the gap it constitutes would vanish from the
measurement. Each register's occurrences are weighted to equal total mass.

**Centred vectors.** Transformer embeddings occupy a narrow cone (Ethayarajh
2019), so raw cosine similarities are all high and clustering finds the cone's
irrelevant structure. Each word's occurrence vectors are centred on that
word's own mean before clustering.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime

import numpy as np

WORD = re.compile(r"[^\W\d_][\w'’-]*", re.UNICODE)
SENTENCE = re.compile(r"(?<=[.!?।])\s+|\n+")

#: Words either side of an occurrence kept as its context. Enough to disambiguate;
#: short enough that a PIB sentence of ninety words does not dominate the batch.
CONTEXT_WORDS = 32

#: Occurrences sampled per (word, register, week). Caps cost and keeps one
#: prolific week or register from deciding a word's usage types.
CAP_PER_CELL = 60

#: At most this many occurrences of a word from one document. Repeats within a
#: document are one author's usage, not independent evidence of it.
CAP_PER_DOCUMENT = 2


@dataclass
class Document:
    text: str
    register: str
    date: datetime
    language: str
    source: str = ""


@dataclass
class Occurrence:
    term: str
    register: str
    week: int
    document: int
    language: str
    context: str
    start: int
    end: int


def week_index(date: datetime, origin: datetime) -> int:
    return (date - origin).days // 7


# ── Choosing the words ──────────────────────────────────────────────────────


def candidate_terms(
    documents: list[Document],
    stopwords: set[str],
    min_per_register: int = 40,
) -> dict[str, dict[str, int]]:
    """Words used often enough by both registers to compare.

    Counted in documents rather than tokens, so a word repeated through one long
    release does not qualify on that release alone.
    """
    counts: dict[str, Counter] = {"state": Counter(), "grassroots": Counter()}
    for doc in documents:
        if doc.register not in counts:
            continue
        words = {w.lower() for w in WORD.findall(doc.text)}
        counts[doc.register].update(w for w in words if len(w) >= 3 and w not in stopwords)

    return {
        term: {"state": counts["state"][term], "grassroots": counts["grassroots"][term]}
        for term in set(counts["state"]) & set(counts["grassroots"])
        if counts["state"][term] >= min_per_register and counts["grassroots"][term] >= min_per_register
    }


def noun_terms(terms: list[str], documents: list[Document], per_term: int = 12) -> set[str]:
    """Terms that behave as nouns in the sentences they occur in.

    The same restriction the drift detector applies, for the same reason: an
    adjective's "usage" moves with whatever it modifies that week, which is not
    a change in how the word is used. Tagged by the resident POS model.
    """
    from .drift import noun_vocabulary

    wanted = set(terms)
    samples: dict[str, list[list[str]]] = defaultdict(list)
    for doc in documents:
        for sentence in SENTENCE.split(doc.text):
            tokens = [w.lower() for w in WORD.findall(sentence)]
            for token in set(tokens) & wanted:
                if len(samples[token]) < per_term:
                    samples[token].append(tokens[:60])
        if all(len(samples[t]) >= per_term for t in wanted):
            break
    sentences = [s for group in samples.values() for s in group]
    nouns = noun_vocabulary(sentences, sample=len(sentences))
    return {t for t in terms if t in nouns}


# ── Occurrences ─────────────────────────────────────────────────────────────


def collect_occurrences(
    documents: list[Document],
    terms: list[str],
    origin: datetime,
    rng: np.random.Generator,
    cap_per_cell: int = CAP_PER_CELL,
) -> list[Occurrence]:
    """Every occurrence of the terms, sampled down to a cap per cell."""
    if not terms:
        return []
    # One alternation, longest first, so "gst council" would win over "gst".
    pattern = re.compile(
        r"(?<![\w'-])(" + "|".join(re.escape(t) for t in sorted(terms, key=len, reverse=True)) + r")(?![\w'-])",
        re.IGNORECASE,
    )

    cells: dict[tuple[str, str, int], list[Occurrence]] = defaultdict(list)
    for index, doc in enumerate(documents):
        if doc.register not in ("state", "grassroots"):
            continue
        week = week_index(doc.date, origin)
        per_doc: Counter = Counter()
        for sentence in SENTENCE.split(doc.text):
            for match in pattern.finditer(sentence):
                term = match.group(1).lower()
                if per_doc[term] >= CAP_PER_DOCUMENT:
                    continue
                per_doc[term] += 1
                context, start, end = _window(sentence, match.start(1), match.end(1))
                cells[(term, doc.register, week)].append(
                    Occurrence(term, doc.register, week, index, doc.language, context, start, end)
                )

    out: list[Occurrence] = []
    for cell in cells.values():
        if len(cell) > cap_per_cell:
            keep = rng.choice(len(cell), size=cap_per_cell, replace=False)
            cell = [cell[i] for i in sorted(keep)]
        out.extend(cell)
    return out


def _window(sentence: str, start: int, end: int) -> tuple[str, int, int]:
    """Cut a sentence to CONTEXT_WORDS either side of a span; return new offsets."""
    words = list(re.finditer(r"\S+", sentence))
    if len(words) <= 2 * CONTEXT_WORDS + 1:
        return sentence, start, end
    position = next((i for i, w in enumerate(words) if w.end() > start), 0)
    lo = max(0, position - CONTEXT_WORDS)
    hi = min(len(words), position + CONTEXT_WORDS + 1)
    offset = words[lo].start()
    return sentence[offset : words[hi - 1].end()], start - offset, end - offset


# ── Separating style from use ───────────────────────────────────────────────
#
# The first run on real text found the confound this section exists for. A
# word's contextual vector encodes the *style* of its surroundings as well as
# its use, and a PIB release and a Reddit post differ in style on every word.
# Clustered as they came, 56% of usage types were more than 85% one register —
# "platform", "development", "security" each split into a PIB type and a
# Reddit type — and 280 of 300 words showed a "significant" gap between the
# registers. That was a measurement of prose style, and it would have been
# reported as a finding about meaning.
#
# The repair is concept erasure (LEACE; Belrose et al. 2023): the closed-form
# affine map that removes all *linear* information about a concept — here,
# register — while moving the vectors as little as possible. For a binary
# concept it is an oblique projection,
#
#     x' = x − σ · wᵀ(x − μ) / (wᵀσ),   σ = Cov(x, z),  w = Σ⁻¹σ,
#
# after which no linear probe predicts register better than chance.
#
# Erasing register using a word's *own* occurrences would be circular: if the
# state really does use the word differently, that difference predicts register
# too, and would be erased along with the style. So each word's eraser is fitted
# on every *other* word's occurrences. Register style is what is common across
# words; a difference in how one particular word is used is specific to it and
# survives. Leave-one-out statistics come from subtracting each word's
# contribution from corpus-wide sums, so this costs one covariance, not three
# hundred.


@dataclass
class _Moments:
    n: float
    sum_x: np.ndarray
    sum_xx: np.ndarray
    n_state: float
    sum_x_state: np.ndarray

    def __sub__(self, other: "_Moments") -> "_Moments":
        return _Moments(self.n - other.n, self.sum_x - other.sum_x, self.sum_xx - other.sum_xx,
                        self.n_state - other.n_state, self.sum_x_state - other.sum_x_state)


def _moments(x: np.ndarray, is_state: np.ndarray) -> _Moments:
    x64 = x.astype(np.float64)
    return _Moments(float(len(x)), x64.sum(0), x64.T @ x64, float(is_state.sum()), x64[is_state].sum(0))


def centre_per_word(vectors: np.ndarray, term_of: np.ndarray) -> np.ndarray:
    """Subtract each word's own mean, so the eraser sees within-word variation."""
    out = vectors.astype(np.float32).copy()
    for term in np.unique(term_of):
        mask = term_of == term
        out[mask] -= out[mask].mean(axis=0, keepdims=True)
    return out


def _eraser(m: _Moments, d: int, ridge: float) -> tuple[np.ndarray, np.ndarray, np.ndarray, float] | None:
    mu = m.sum_x / m.n
    cov = m.sum_xx / m.n - np.outer(mu, mu)
    # Cov(x, z) for z = 1[state]: E[x z] − E[x] E[z].
    sigma = m.sum_x_state / m.n - mu * (m.n_state / m.n)
    cov += ridge * (np.trace(cov) / d) * np.eye(d)
    w = np.linalg.solve(cov, sigma)
    scale = float(w @ sigma)
    return None if scale <= 1e-12 else (mu, sigma, w, scale)


def erase_register(
    vectors: np.ndarray,
    term_of: np.ndarray,
    registers: np.ndarray,
    ridge: float = 1e-3,
    mode: str = "loo",
    style_dims: int = 0,
) -> np.ndarray:
    """LEACE register erasure, fitted leave-one-word-out ("loo") or on every
    word at once ("global").

    Leave-one-out is the principled form: a word's own difference in use never
    enters its eraser. Global is the practical one once there are hundreds of
    words: each word is then a fraction of a percent of the eraser's statistics,
    so the circularity is negligible, and one shared eraser leaves no
    word-to-word inconsistency for a probe to exploit. study.py measures both.

    `vectors` should already be centred per word (centre_per_word).
    """
    if style_dims > 0:
        # The shared style subspace first, then LEACE for whatever linear
        # register information is left in the remaining dimensions.
        vectors = remove_subspace(vectors, style_subspace(vectors, term_of, registers, style_dims))

    is_state = registers == "state"
    total = _moments(vectors, is_state)
    out = vectors.astype(np.float32).copy()
    d = vectors.shape[1]

    if mode == "global":
        fitted = _eraser(total, d, ridge)
        if fitted:
            mu, sigma, w, scale = fitted
            x = out.astype(np.float64)
            out = (x - np.outer((x - mu) @ w, sigma) / scale).astype(np.float32)
        return out

    for term in np.unique(term_of):
        mask = term_of == term
        fitted = _eraser(total - _moments(vectors[mask], is_state[mask]), d, ridge)
        if fitted is None:
            continue
        mu, sigma, w, scale = fitted
        x = out[mask].astype(np.float64)
        out[mask] = (x - np.outer((x - mu) @ w, sigma) / scale).astype(np.float32)
    return out


def style_subspace(
    vectors: np.ndarray,
    term_of: np.ndarray,
    registers: np.ndarray,
    dims: int,
    min_each: int = 15,
) -> np.ndarray:
    """An orthonormal basis (d × dims) for the register-style subspace.

    One LEACE direction removes all linear register information *in sample*,
    but on the real corpus a probe on words the eraser never saw still reached
    0.64: style is not one direction for every word. Each word has its own
    state-minus-public mean difference; what those differences share across
    many words is style, and the top principal components of the stack of
    them are its basis. A single word's idiosyncratic difference in use loads
    on its own direction and does not make the top components.
    """
    rows, weights = [], []
    for term in np.unique(term_of):
        mask = term_of == term
        state = mask & (registers == "state")
        public = mask & (registers == "grassroots")
        if state.sum() < min_each or public.sum() < min_each:
            continue
        rows.append(vectors[state].mean(0) - vectors[public].mean(0))
        # Harmonic-mean sample size: a difference measured on more occurrences
        # of both registers is less noisy and counts for more.
        weights.append(np.sqrt(1.0 / (1.0 / state.sum() + 1.0 / public.sum())))
    stack = np.array(rows, dtype=np.float64) * np.array(weights)[:, None]
    _, _, vt = np.linalg.svd(stack, full_matrices=False)
    return vt[:dims].T


def remove_subspace(vectors: np.ndarray, basis: np.ndarray) -> np.ndarray:
    return (vectors - (vectors @ basis) @ basis.T).astype(np.float32)


def erasure_generalisation(
    vectors: np.ndarray,
    term_of: np.ndarray,
    registers: np.ndarray,
    rng: np.random.Generator,
    style_dims: int = 0,
) -> float:
    """Does an eraser fitted on some words remove register from *other* words?

    The in-sample probe cannot answer this. A global eraser makes register
    exactly uncorrelated over all words together, so a probe trained on four
    folds of words learns a direction that must be anti-correlated on the fifth
    — the covariances sum to zero — and scores below chance (0.38 on the real
    corpus), which looks like a failure and is an artefact of the test.

    So: fit the eraser on a random half of the words, apply it to the other
    half, and probe within that half with words held out. Near 0.5 means the
    style direction learned from one set of words removes register from words
    it never saw.
    """
    terms = np.unique(term_of)
    rng.shuffle(terms)
    fit_terms = set(terms[: len(terms) // 2])
    fit = np.array([t in fit_terms for t in term_of])
    is_state = registers == "state"
    fit_vectors, held = vectors[fit], vectors[~fit]
    if style_dims > 0:
        basis = style_subspace(fit_vectors, term_of[fit], registers[fit], style_dims)
        fit_vectors, held = remove_subspace(fit_vectors, basis), remove_subspace(held, basis)
    fitted = _eraser(_moments(fit_vectors, is_state[fit]), vectors.shape[1], 1e-3)
    held = held.astype(np.float64)
    if fitted:
        mu, sigma, w, scale = fitted
        held = held - np.outer((held - mu) @ w, sigma) / scale
    return register_probe_accuracy(held.astype(np.float32), term_of[~fit], registers[~fit], rng)


def register_probe_accuracy(
    vectors: np.ndarray,
    term_of: np.ndarray,
    registers: np.ndarray,
    rng: np.random.Generator,
    folds: int = 5,
) -> float:
    """Balanced accuracy of a linear register probe on held-out *words*.

    Words, not occurrences, are held out, so the probe must have learned
    register as it shows across words — style — rather than memorised which
    words each register favours. 0.5 is chance.
    """
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import balanced_accuracy_score

    terms = np.unique(term_of)
    rng.shuffle(terms)
    fold_of = {t: i % folds for i, t in enumerate(terms)}
    fold = np.array([fold_of[t] for t in term_of])
    y = registers == "state"
    x = vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)

    scores = []
    for k in range(folds):
        train, test = fold != k, fold == k
        # A subsample keeps each fit to seconds; the probe is a diagnostic.
        idx = np.flatnonzero(train)
        idx = rng.choice(idx, size=min(len(idx), 20000), replace=False)
        probe = LogisticRegression(max_iter=300, class_weight="balanced", C=1.0)
        probe.fit(x[idx], y[idx])
        scores.append(balanced_accuracy_score(y[test], probe.predict(x[test])))
    return float(np.mean(scores))


# ── Usage types ─────────────────────────────────────────────────────────────


@dataclass
class UsageTypes:
    term: str
    k: int
    labels: np.ndarray
    silhouette: float
    #: Per usage type: distinctive context words, and whether they overlap with
    #: another usage type's (the low-confidence case the LLM is asked about).
    keywords: list[list[str]] = field(default_factory=list)
    examples: list[list[str]] = field(default_factory=list)
    #: Which register wrote each example, parallel to `examples`.
    example_registers: list[list[str]] = field(default_factory=list)
    ambiguous: list[bool] = field(default_factory=list)
    labels_text: list[str] = field(default_factory=list)
    label_source: list[str] = field(default_factory=list)


def induce(
    term: str,
    vectors: np.ndarray,
    registers: np.ndarray,
    rng: np.random.Generator,
    k_max: int = 4,
    min_share: float = 0.08,
    min_silhouette: float = 0.06,
) -> UsageTypes:
    """Cluster one word's occurrences into usage types.

    k is chosen by silhouette over 2..k_max and accepted only if it clears
    `min_silhouette` with no cluster below `min_share` of the occurrences;
    otherwise the word has one usage type, and every distance on it is zero by
    construction — the honest answer for a word used one way.
    """
    from sklearn.cluster import KMeans
    from sklearn.metrics import silhouette_score

    x = vectors.astype(np.float32)
    x = x - x.mean(axis=0, keepdims=True)
    x /= np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-9)

    # Register-balanced weights: each register sums to the same total.
    weights = np.ones(len(x), dtype=np.float64)
    for register in ("state", "grassroots"):
        mask = registers == register
        if mask.any():
            weights[mask] = 0.5 * len(x) / mask.sum()

    best = UsageTypes(term, 1, np.zeros(len(x), dtype=np.int64), 0.0)
    if len(x) < 30:
        return best

    sample = rng.choice(len(x), size=min(len(x), 1500), replace=False)
    for k in range(2, k_max + 1):
        model = KMeans(n_clusters=k, n_init=4, random_state=int(rng.integers(1 << 30)))
        labels = model.fit_predict(x, sample_weight=weights)
        shares = np.bincount(labels, minlength=k) / len(labels)
        if shares.min() < min_share:
            continue
        score = float(silhouette_score(x[sample], labels[sample], metric="cosine"))
        if score > best.silhouette and score >= min_silhouette:
            # Relabel by size so usage type 0 is always the commonest.
            order = np.argsort(-np.bincount(labels, minlength=k))
            remap = np.empty(k, dtype=np.int64)
            remap[order] = np.arange(k)
            best = UsageTypes(term, k, remap[labels], score)
    return best


def describe(
    usage: UsageTypes,
    occurrences: list[Occurrence],
    stopwords: set[str],
    top: int = 6,
    examples: int = 5,
) -> UsageTypes:
    """Distinctive context words and example contexts for each usage type.

    Distinctiveness is the z of a document-share log odds ratio (cluster vs the
    word's other clusters), the same estimator the lexicon uses — not TF-IDF.
    """
    from .convergence import doc_log_odds

    by_type: list[list[Occurrence]] = [[] for _ in range(usage.k)]
    for occurrence, label in zip(occurrences, usage.labels):
        by_type[int(label)].append(occurrence)

    bags = [
        [
            {w.lower() for w in WORD.findall(o.context)} - stopwords - {usage.term}
            for o in group
        ]
        for group in by_type
    ]
    frequency = [Counter(w for bag in bags_k for w in bag) for bags_k in bags]
    total = sum(frequency, Counter())

    usage.keywords, usage.examples, usage.example_registers = [], [], []
    for k in range(usage.k):
        n_in = len(bags[k])
        n_out = sum(len(b) for b in bags) - n_in
        if usage.k == 1 or n_out == 0:
            ranked = [w for w, _ in frequency[k].most_common(top)]
        else:
            scored = [
                (doc_log_odds(frequency[k][w], n_in, total[w] - frequency[k][w], n_out), w)
                for w in frequency[k]
                if frequency[k][w] >= 3
            ]
            ranked = [w for z, w in sorted(scored, reverse=True)[:top] if z >= 2.0]
        usage.keywords.append(ranked)
        # Examples alternate registers where both exist, so a label is judged
        # against how both sides use the word, not only the majority's.
        group = by_type[k]
        state = [(o.context, "state") for o in group if o.register == "state"]
        public = [(o.context, "grassroots") for o in group if o.register == "grassroots"]
        mixed = [c for pair in zip(state, public) for c in pair] + state[len(public):] + public[len(state):]
        usage.examples.append([context for context, _ in mixed[:examples]])
        usage.example_registers.append([register for _, register in mixed[:examples]])

    # A usage type whose distinctive words are few, or largely shared with a
    # sibling's, cannot be named from its keywords with any confidence.
    usage.ambiguous = []
    for k in range(usage.k):
        mine = set(usage.keywords[k][:4])
        overlap = max(
            (len(mine & set(usage.keywords[j][:4])) / max(len(mine), 1) for j in range(usage.k) if j != k),
            default=0.0,
        )
        usage.ambiguous.append(usage.k > 1 and (len(mine) < 2 or overlap >= 0.5))
    usage.labels_text = [" · ".join(words[:3]) if words else "(no distinctive context)" for words in usage.keywords]
    usage.label_source = ["keywords"] * usage.k
    return usage
