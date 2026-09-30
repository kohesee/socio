"""AI pipeline for Live Digital Ethnography.

The modelling layer in Python: the contextual encoder, the dynamic topic model
on document embeddings, semantic drift, phrase extraction, and the research
study (usage types, calibrated convergence, direction). The web application
and the pipeline orchestration are TypeScript; the worker calls this package
through the HTTP service in service.py.
"""

__all__ = ["encoder", "topics", "drift", "senses", "convergence"]
