"""JSON entry point for the TypeScript worker.

Reads one request on stdin, writes one response on stdout, exits. No server, no
port, nothing to start before a demonstration — the worker spawns this the way
it would call a function, and a crash here surfaces as a failed pipeline stage
rather than as a silently unreachable service.

The alternative was a long-running FastAPI process. It buys throughput this
pipeline does not need: a window is a few hundred documents fitted in well under
a second, and the process start-up is a fraction of the stage's own runtime.

Protocol
--------
Request, on stdin::

    {
      "command": "fit_topics",
      "documents": ["...", ...],
      "registers": ["state" | "grassroots", ...],
      "stopWords": ["the", ...],
      "nTopics": 12,
      "previousH": [[...], ...] | null,
      "previousTerms": ["...", ...] | null,
      "evolutionRate": 0.35,
      "freeRows": [false, ...] | null
    }

Response, on stdout::

    {"ok": true, "topics": [...], "assignments": [...], ...}
    {"ok": false, "error": "..."}

Errors are returned as data rather than raised as a stack trace on stderr, so
the worker can log something useful and mark the stage failed instead of
guessing from a non-zero exit code.
"""

from __future__ import annotations

import json
import sys
import time
import traceback
from typing import Any

import numpy as np

from . import dtm
from .vectorise import vectorise


def fit_topics(request: dict[str, Any]) -> dict[str, Any]:
    """Vectorise a window and fit one slice of the dynamic topic model."""
    documents: list[str] = request.get("documents") or []
    registers: list[str] = request.get("registers") or []

    if not documents:
        return {"ok": False, "error": "no documents supplied"}
    if len(registers) != len(documents):
        return {"ok": False, "error": "registers and documents differ in length"}

    started = time.perf_counter()
    vectorised = vectorise(documents, registers, stop_words=request.get("stopWords") or None)

    if vectorised.matrix.shape[1] == 0:
        return {"ok": False, "error": "no terms survived vectorisation"}

    previous_h = request.get("previousH")
    previous_terms = request.get("previousTerms")

    model = dtm.fit(
        vectorised.matrix,
        vectorised.terms,
        int(request.get("nTopics") or 12),
        previous_h=np.asarray(previous_h, dtype=np.float64) if previous_h else None,
        previous_terms=previous_terms,
        evolution_rate=float(request.get("evolutionRate") or 0.0),
        free_rows=request.get("freeRows"),
        random_state=int(request.get("randomState") or 42),
    )

    return {
        "ok": True,
        "topics": dtm.describe(model),
        "assignments": dtm.assign(model),
        # The full topic-term matrix goes back so the worker can store it and
        # hand it to the next window as the prior. This is what carries the
        # model through time; without it every window would start blind.
        "h": model.h.tolist(),
        "terms": model.terms,
        "continued": model.continued,
        "error": model.error,
        "objective": model.objective,
        "iterations": model.n_iter,
        "sharedVocabulary": vectorised.shared_vocabulary,
        "registerRestricted": vectorised.register_restricted,
        "documents": len(documents),
        "elapsedSeconds": round(time.perf_counter() - started, 4),
    }


COMMANDS = {"fit_topics": fit_topics}


def main() -> int:
    try:
        request = json.load(sys.stdin)
    except json.JSONDecodeError as error:
        json.dump({"ok": False, "error": f"malformed request: {error}"}, sys.stdout)
        return 1

    handler = COMMANDS.get(request.get("command", ""))
    if handler is None:
        json.dump(
            {"ok": False, "error": f"unknown command {request.get('command')!r}"},
            sys.stdout,
        )
        return 1

    try:
        json.dump(handler(request), sys.stdout)
    except Exception as error:  # noqa: BLE001 — the boundary must not leak a traceback
        json.dump(
            {"ok": False, "error": f"{type(error).__name__}: {error}",
             "traceback": traceback.format_exc()},
            sys.stdout,
        )
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
