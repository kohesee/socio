"""HTTP service for the AI pipeline.

Replaces a subprocess-per-window with one long-lived process, for a reason that
is now a measurement rather than a preference:

    POS model load          5.66s   once
    warm inference          9.2 ms/document
    full corpus (3,462)     32s

Spawning a process per window paid that 5.66s every time. Across a 35-window
backfill that is about 200 seconds of loading a model in order to use it for
under a second, before any work happens at all. Held in memory it is paid once,
at startup, while the container is still coming up.

The trade the subprocess design was making — no port, no supervisor, nothing to
start before a demonstration — is settled by Compose instead. `docker compose
up` starts this with a healthcheck, and the worker waits for it rather than
racing it.

Endpoints
---------
GET  /health            readiness, including whether the models are resident
POST /fit_topics        dynamic topic model for one window
POST /extract_phrases   noun-phrase concepts by POS tagging
POST /detect_drift      diachronic semantic shift between two windows
"""

from __future__ import annotations

import logging
import os
import time
from contextlib import asynccontextmanager

import numpy as np
from fastapi import FastAPI
from scipy.sparse import csr_matrix
from pydantic import BaseModel, Field

from . import drift, dtm
from .entities import extract_phrases
from .vectorise import register_weights, vectorise

os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")

logger = logging.getLogger("pipeline")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

#: Set once the tagger is resident, so /health can distinguish "process is up"
#: from "process can answer". Compose's healthcheck uses the second: a worker
#: that starts while the model is still loading would time out on its first
#: window and mark the stage failed.
_models_ready = False


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Load models at startup rather than on first request.

    Deliberately eager. Lazy loading moves the five-second cost onto whichever
    request arrives first, which is indistinguishable from that request being
    slow, and makes the healthcheck lie — the service would report ready while
    still unable to answer.
    """
    global _models_ready
    started = time.perf_counter()
    logger.info("loading models")
    try:
        from .entities import _tagger

        _tagger()
        _models_ready = True
        logger.info("models ready in %.2fs", time.perf_counter() - started)
    except Exception:  # noqa: BLE001
        # A missing model must not prevent the service starting: topic
        # modelling does not need it, and failing everything because one
        # component is unavailable is worse than degrading the one component.
        logger.exception("could not load the POS model; phrase extraction will be unavailable")
    yield


app = FastAPI(title="Live Digital Ethnography · AI pipeline", lifespan=lifespan)


@app.get("/health")
def health() -> dict:
    return {"ok": True, "modelsReady": _models_ready}


class TopicRequest(BaseModel):
    documents: list[str]
    registers: list[str]
    stopWords: list[str] = Field(default_factory=list)
    nTopics: int = 12
    previousH: list[list[float]] | None = None
    previousTerms: list[str] | None = None
    evolutionRate: float = 0.0
    freeRows: list[bool] | None = None
    randomState: int = 42


@app.post("/fit_topics")
def fit_topics(request: TopicRequest) -> dict:
    """Vectorise a window and fit one slice of the dynamic topic model."""
    if not request.documents:
        return {"ok": False, "error": "no documents supplied"}
    if len(request.registers) != len(request.documents):
        return {"ok": False, "error": "registers and documents differ in length"}

    started = time.perf_counter()
    vectorised = vectorise(
        request.documents,
        request.registers,
        stop_words=request.stopWords or None,
    )

    if vectorised.matrix.shape[1] == 0:
        return {"ok": False, "error": "no terms survived vectorisation"}

    weights = register_weights(request.registers)
    model = dtm.fit(
        csr_matrix(vectorised.matrix.multiply(weights[:, None])),
        vectorised.terms,
        request.nTopics,
        previous_h=np.asarray(request.previousH, dtype=np.float64) if request.previousH else None,
        previous_terms=request.previousTerms,
        evolution_rate=request.evolutionRate,
        free_rows=request.freeRows,
        random_state=request.randomState,
    )

    # Undo the weighting on W, so memberships and topic mass describe documents
    # rather than the weights. See vectorise.register_weights.
    model.w = model.w / weights[:, None]

    return {
        "ok": True,
        "topics": dtm.describe(model),
        "assignments": dtm.assign(model),
        # The topic-term matrix goes back so the worker can store it and hand it
        # to the next window as the prior. This is what carries the model
        # through time; without it every window would start blind.
        "h": model.h.tolist(),
        "terms": model.terms,
        "continued": model.continued,
        "error": model.error,
        "objective": model.objective,
        "iterations": model.n_iter,
        "sharedVocabulary": vectorised.shared_vocabulary,
        "registerRestricted": vectorised.register_restricted,
        "documents": len(request.documents),
        "elapsedSeconds": round(time.perf_counter() - started, 4),
    }


class PhraseRequest(BaseModel):
    documents: list[str]
    stopWords: list[str] = Field(default_factory=list)
    minOccurrences: int = 3


@app.post("/extract_phrases")
def extract(request: PhraseRequest) -> dict:
    """Extract noun-phrase concepts by part-of-speech tagging."""
    if not _models_ready:
        return {"ok": False, "error": "the POS model is not loaded"}
    if not request.documents:
        return {"ok": False, "error": "no documents supplied"}

    started = time.perf_counter()
    phrases = extract_phrases(
        request.documents,
        stop_words=set(request.stopWords),
        min_occurrences=request.minOccurrences,
    )

    return {
        "ok": True,
        "phrases": [
            {"text": p.text, "occurrences": p.occurrences, "documents": list(p.documents)}
            for p in phrases
        ],
        "documents": len(request.documents),
        "elapsedSeconds": round(time.perf_counter() - started, 4),
    }


class NounRequest(BaseModel):
    """Candidate terms, each with sentences in which it occurs."""

    contexts: dict[str, list[str]]


@app.post("/noun_terms")
def noun_terms(request: NounRequest) -> dict:
    """Which candidate single-word terms behave as nouns in their own sentences.

    The lexicon stage's candidates are chosen statistically, and on real text a
    rise in usage says nothing about part of speech: "especially", "personally"
    and "crowded" all rose in some week, entered the lexicon, and were then
    reported as adopted by the state. Emerging vocabulary worth tracking is
    names and coinages — nouns — which is the same restriction drift applies.
    """
    if not _models_ready:
        return {"ok": False, "error": "the POS model is not loaded"}
    sentences = [s.lower().split() for texts in request.contexts.values() for s in texts]
    nouns = drift.noun_vocabulary(sentences, sample=len(sentences))
    return {"ok": True, "nouns": sorted(t for t in request.contexts if t in nouns)}


class DriftRequest(BaseModel):
    """Two windows of tokenised sentences, baseline first."""

    baseline: list[list[str]]
    current: list[list[str]]
    #: Which document each sentence came from, so the noise control can split a
    #: window by document. Optional: without it the split is by sentence, which
    #: underestimates the noise floor.
    baselineGroups: list[int] | None = None
    currentGroups: list[int] | None = None
    #: Run the split-half noise control. See drift.noise_controls.
    control: bool = True
    minOccurrences: int = 10
    #: Embedding vocabulary is deliberately wider than the reporting threshold:
    #: Procrustes is fitted on shared terms, so a narrow vocabulary means a
    #: rotation estimated from too few anchors — which manufactures drift rather
    #: than measuring it.
    minFrequency: int = 5
    dimensions: int = 256
    randomState: int = 42
    #: Vectors are returned for this many top-scoring terms, so the caller can
    #: persist them to embedding_store. All of them would be a few hundred
    #: kilobytes of JSON per window for rows nothing reads.
    vectorsFor: int = 60
    #: Restrict candidates to words that behave as nouns in this window.
    #: See drift.noun_vocabulary for why.
    nounsOnly: bool = True


@app.post("/detect_drift")
def detect_drift(request: DriftRequest) -> dict:
    """Embed both windows, align them, and score how far each word moved."""
    if not request.baseline or not request.current:
        return {"ok": False, "error": "both windows need sentences"}

    started = time.perf_counter()

    base = drift.embed_window(
        request.baseline,
        dimensions=request.dimensions,
        min_frequency=request.minFrequency,
        random_state=request.randomState,
    )
    current = drift.embed_window(
        request.current,
        dimensions=request.dimensions,
        min_frequency=request.minFrequency,
        random_state=request.randomState,
    )

    if not base.terms or not current.terms:
        return {"ok": False, "error": "no terms met the minimum occurrence threshold in one window"}

    shared = sum(1 for t in current.terms if t in base.index)
    if shared < 10:
        # A refusal, not a failure. Unaligned scores would measure the SVD's
        # arbitrary basis rather than the language.
        return {
            "ok": False,
            "error": f"the windows share only {shared} terms — too few to fit a rotation",
        }

    aligned = drift.align(base, current)
    measurements = drift.measure(base, aligned, min_occurrences=request.minOccurrences)

    nouns_kept = None
    if request.nounsOnly:
        nouns = drift.noun_vocabulary(request.baseline + request.current)
        if nouns:
            nouns_kept = len(nouns)
            measurements = [m for m in measurements if m.term in nouns]

    controls: dict[str, drift.Control] = {}
    if request.control:
        controls = drift.noise_controls(
            request.baseline,
            request.current,
            request.baselineGroups,
            request.currentGroups,
            dimensions=request.dimensions,
            min_frequency=request.minFrequency,
            min_occurrences=request.minOccurrences,
            random_state=request.randomState,
        )
        # Ranked by how far a word moved beyond its own noise, not by the raw
        # score — which ranks words by how noisy they are.
        measurements.sort(
            key=lambda m: controls[m.term].excess if m.term in controls else -1.0,
            reverse=True,
        )

    def control_fields(term: str) -> dict:
        c = controls.get(term)
        if c is None:
            return {"between": None, "noiseFloor": None, "excess": None, "consistent": False}
        return {"between": c.between, "noiseFloor": c.within, "excess": c.excess, "consistent": c.consistent}

    return {
        "ok": True,
        "measurements": [
            {
                "term": m.term,
                "score": m.score,
                "globalScore": m.global_score,
                "baselineCount": m.baseline_count,
                "currentCount": m.current_count,
                "baselineNeighbours": m.baseline_neighbours,
                "currentNeighbours": m.current_neighbours,
                **control_fields(m.term),
            }
            for m in measurements
        ],
        "vectors": {
            "baseline": {
                m.term: base.vectors[base.index[m.term]].tolist()
                for m in measurements[: request.vectorsFor]
                if m.term in base.index
            },
            "current": {
                m.term: aligned.vectors[aligned.index[m.term]].tolist()
                for m in measurements[: request.vectorsFor]
                if m.term in aligned.index
            },
        },
        "nounsKept": nouns_kept,
        "controlled": len(controls),
        "baselineTerms": len(base.terms),
        "currentTerms": len(current.terms),
        "sharedTerms": shared,
        "elapsedSeconds": round(time.perf_counter() - started, 4),
    }
