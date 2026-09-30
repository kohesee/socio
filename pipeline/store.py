"""Document embeddings in PostgreSQL.

A document is embedded once, by whichever comes first — the NLP stage as it
analyses a batch, or the topic stage finding a window with documents that were
analysed before embeddings existed — and read back from
`digital_content_master.embedding` by every later window. Sliding windows
overlap, so without the column each document would be re-encoded by every
window containing it.

The service reads and writes the column directly rather than exchanging
vectors with the worker: a week is ~6,000 documents, and 6,000 × 1,024 floats
is tens of megabytes of JSON per window each way.
"""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

import numpy as np


def _database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if url:
        return url
    from dotenv import dotenv_values

    for name in (".env.local", ".env"):
        path = Path(name)
        if path.exists():
            url = dotenv_values(path).get("DATABASE_URL")
            if url:
                return url
    raise RuntimeError("DATABASE_URL is not set (environment, .env.local or .env)")


@lru_cache(maxsize=1)
def _pool():
    from psycopg_pool import ConnectionPool

    return ConnectionPool(_database_url(), min_size=1, max_size=4, open=True)


def to_literal(vector: np.ndarray) -> str:
    """pgvector's text form."""
    return "[" + ",".join(f"{v:.6g}" for v in vector.tolist()) + "]"


def parse_literal(text: str) -> np.ndarray:
    return np.array(text[1:-1].split(","), dtype=np.float32)


def load(content_ids: list[str], dim: int = 1024) -> np.ndarray:
    """Stored embeddings for these documents, NaN rows where there is none."""
    out = np.full((len(content_ids), dim), np.nan, dtype=np.float32)
    if not content_ids:
        return out
    row_of = {cid: i for i, cid in enumerate(content_ids)}
    with _pool().connection() as conn:
        rows = conn.execute(
            "select content_id::text, embedding::text from digital_content_master "
            "where content_id = any(%s::uuid[]) and embedding is not null",
            (content_ids,),
        ).fetchall()
    for content_id, text in rows:
        out[row_of[content_id]] = parse_literal(text)
    return out


def save(content_ids: list[str], vectors: np.ndarray) -> int:
    if not content_ids:
        return 0
    with _pool().connection() as conn:
        cursor = conn.execute(
            "update digital_content_master d set embedding = v.embedding::extensions.vector "
            "from unnest(%s::uuid[], %s::text[]) as v(content_id, embedding) "
            "where d.content_id = v.content_id",
            (content_ids, [to_literal(v) for v in vectors]),
        )
        return cursor.rowcount


def ensure(content_ids: list[str], texts: list[str], encode) -> tuple[np.ndarray, int]:
    """Embeddings for these documents, encoding and storing any not yet stored.

    `encode` maps a list of texts to an (n, d) array. Returns the embeddings
    and how many were newly computed.
    """
    vectors = load(content_ids)
    missing = np.flatnonzero(np.isnan(vectors).any(1) & np.array([bool(t and t.strip()) for t in texts]))
    if len(missing):
        fresh = encode([texts[i] for i in missing])
        vectors[missing] = fresh
        save([content_ids[i] for i in missing], fresh)
    return vectors, int(len(missing))
