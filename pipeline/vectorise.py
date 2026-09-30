"""TF-IDF vectorisation.

Replaces a hand-written implementation with scikit-learn's. The previous one was
correct — smoothed IDF, sublinear TF, L2 normalisation — and being correct was
never the point. `TfidfVectorizer` has had fifteen years of edge cases found in
it by people who were not us, it returns a sparse matrix the rest of the stack
can use without conversion, and nobody has to review it.

The one piece kept from before is the register-restricted vocabulary, because it
is not a general-purpose idea: it is specific to this project's central problem
and scikit-learn has no reason to offer it.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.feature_extraction.text import TfidfVectorizer

#: A term must appear in at least this many documents of BOTH registers before
#: it counts as shared vocabulary.
SHARED_VOCABULARY_MIN_DOCS = 3

#: Below this many shared terms the restriction leaves too little to model, and
#: the full vocabulary is used instead.
MIN_SHARED_VOCABULARY = 40

#: A shared term's document rate in one register may be at most this many times
#: its rate in the other.
#:
#: "Used by both" was first defined as "in at least three documents of each",
#: which is a real bar at three hundred synthetic documents and no bar at all at
#: fifteen hundred real ones: "shri" is in 70% of PIB releases and 0.3% of
#: Reddit posts, cleared it easily, and anchored a topic that swallowed 168 of
#: the week's 198 official documents. Presence is not sharing. A term both
#: registers use *at comparable rates* is subject vocabulary; one that only
#: shows up on the other side by quotation is a register marker.
MAX_RATE_RATIO = 8.0

#: Two or more word characters, not purely digits. The default pattern admits
#: "2026", which PIB prints on every release.
TOKEN_PATTERN = r"(?u)\b(?!\d+\b)\w\w+\b"


@dataclass
class Vectorised:
    """A window's documents as a TF-IDF matrix."""

    matrix: csr_matrix
    terms: list[str]
    #: True when the fit was restricted to vocabulary both registers use.
    register_restricted: bool
    shared_vocabulary: int


def shared_vocabulary(
    documents: list[str],
    registers: list[str],
    stop_words: list[str] | None = None,
    min_docs: int = SHARED_VOCABULARY_MIN_DOCS,
) -> set[str]:
    """Terms that both registers actually use.

    This is the fix for the deepest modelling bug this project had. Fitted on
    the full vocabulary, the topic model separated documents by *register*
    rather than by subject — officials and the public differ in nearly every
    non-subject word, so the strongest signal in the matrix is who is speaking,
    and the factorisation finds that first. The result was topics that were
    really just "official writing" and "public writing", which made every
    downstream comparison meaningless.

    Restricting the factorisation to words both sides use removes that axis, so
    the model has nothing to group by except what a document is about. The
    comparison between registers is then made on what they do *not* share, which
    is where it belongs.
    """
    counter = TfidfVectorizer(
        lowercase=True,
        token_pattern=TOKEN_PATTERN,
        use_idf=False,
        # Without this the shared set is dominated by the closed class, which
        # both registers trivially share, and the restricted vocabulary the
        # model then fits on is mostly "the" and "is". That is what produced
        # topics named "Is the" and "Was are" on the first Python run.
        stop_words=stop_words,
    )
    counter.fit(documents)
    vocabulary = counter.get_feature_names_out()
    index = {term: i for i, term in enumerate(vocabulary)}

    presence = counter.transform(documents)
    presence.data[:] = 1.0  # document frequency, not term frequency

    registers_array = np.asarray(registers)
    shared: set[str] = set()

    state_rows = np.flatnonzero(registers_array == "state")
    public_rows = np.flatnonzero(registers_array == "grassroots")
    if len(state_rows) == 0 or len(public_rows) == 0:
        return shared

    state_df = np.asarray(presence[state_rows].sum(axis=0)).ravel()
    public_df = np.asarray(presence[public_rows].sum(axis=0)).ravel()

    state_rate = state_df / len(state_rows)
    public_rate = public_df / len(public_rows)

    for term, i in index.items():
        if state_df[i] < min_docs or public_df[i] < min_docs:
            continue
        high, low = max(state_rate[i], public_rate[i]), min(state_rate[i], public_rate[i])
        if high <= MAX_RATE_RATIO * low:
            shared.add(term)

    return shared


def register_weights(registers: list[str]) -> np.ndarray:
    """Row weights that give each register equal say in the factorisation.

    NMF minimises squared error summed over documents, so the register with more
    documents decides what the topics are. A real week is ~1,250 public posts to
    ~200 official releases, and unweighted, the official side could only form
    topics out of whatever the public side left unexplained.

    Scaling a row by c scales its share of the objective by c², so each
    register's rows are scaled by sqrt(N / (k · N_register)) and the two sides
    carry equal total weight. Other registers keep weight 1. Callers divide W by
    the same weights afterwards, so document-topic memberships are unaffected.
    """
    registers_array = np.asarray(registers)
    weights = np.ones(len(registers), dtype=np.float64)
    counts = {r: int((registers_array == r).sum()) for r in ("state", "grassroots")}
    present = [r for r, n in counts.items() if n > 0]
    if len(present) < 2:
        return weights
    total = sum(counts.values())
    for register in present:
        weights[registers_array == register] = np.sqrt(total / (len(present) * counts[register]))
    return weights


def vectorise(
    documents: list[str],
    registers: list[str],
    *,
    stop_words: list[str] | None = None,
    max_features: int = 8000,
    min_df: int = 2,
    max_df: float = 0.6,
) -> Vectorised:
    """Vectorise a window, restricted to shared vocabulary where possible.

    `stop_words` is supplied by the caller rather than taken from
    scikit-learn's built-in English list. The project maintains its own, tuned
    for this corpus — administrative filler that carries no subject matter
    ("hereby", "aforesaid", "pursuant") alongside the ordinary closed class —
    and duplicating it here would guarantee the two drift apart. The first run
    without it produced topics named "Is the", "Was are" and "With will", with
    coherence around -0.9: the factorisation had found the closed class,
    because at that point it was the strongest shared signal in the matrix.
    """
    shared = shared_vocabulary(documents, registers, stop_words=stop_words)
    restricted = len(shared) >= MIN_SHARED_VOCABULARY

    vectoriser = TfidfVectorizer(
        # Unigrams and bigrams: the coinages this platform exists to find are
        # frequently two words ("queue fatigue", "water tanker").
        ngram_range=(1, 2),
        min_df=min_df,
        max_df=max_df,
        max_features=max_features,
        sublinear_tf=True,
        norm="l2",
        # Smoothed IDF. Without it a term appearing in every document so far
        # gets idf 0 and vanishes, only to reappear the moment one document
        # omits it — a discontinuity in what the model can see.
        smooth_idf=True,
        vocabulary=sorted(shared) if restricted else None,
        # Only applied when the vocabulary is not pinned: scikit-learn rejects
        # both together, and a pinned vocabulary has already had them removed.
        stop_words=None if restricted else stop_words,
        lowercase=True,
        token_pattern=TOKEN_PATTERN,
    )

    matrix = vectoriser.fit_transform(documents)
    return Vectorised(
        matrix=csr_matrix(matrix),
        terms=list(vectoriser.get_feature_names_out()),
        register_restricted=restricted,
        shared_vocabulary=len(shared),
    )
