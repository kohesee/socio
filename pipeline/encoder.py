"""The contextual encoder: documents and word occurrences as vectors.

Replaces TF-IDF and the PPMI–SVD co-occurrence embeddings as the platform's
representation of text. Both of those see a word as one thing per window; a
contextual encoder sees each *occurrence* of a word in its sentence, which is
what makes it possible to ask whether the state and the public use the same
word in the same way (senses.py, convergence.py).

── The model ───────────────────────────────────────────────────────────────────

`intfloat/multilingual-e5-large` (Wang et al. 2024): an XLM-RoBERTa-large
encoder, 24 layers, 1024 dimensions, trained on text in about a hundred
languages including Hindi. Multilingual is not a nicety here. About 5% of the
public corpus is romanised Hindi or Devanagari and the previous pipeline, being
English-only, set all of it aside; English political vocabulary ("reservation",
"UPI", "GST") runs through those posts too, and an encoder that reads the
surrounding Hinglish can place those occurrences where an English one cannot.

Chosen over BAAI/bge-m3 and Google's MuRIL (trained on transliterated Indian
text, which would have suited Hinglish better) for a concrete reason: both
publish only pickled PyTorch weights, which this environment's transformers
refuses to load under torch < 2.6 (CVE-2025-32434). e5 ships safetensors, which
cannot execute code on load.

── What a vector is ────────────────────────────────────────────────────────────

Documents: mean of the final layer over tokens, with e5's "passage: " prefix,
L2-normalised — the model's intended use.

Occurrences: the mean of the last four layers over the word's own subword
tokens, in a window of text around it. Last-four-layer averaging is the usual
choice in contextual semantic-change work (Giulianelli, Del Tredici & Fernández
2020; Kutuzov & Giulianelli 2020): the final layer alone is shaped by the
pre-training objective, and averaging several recovers more lexical-semantic
signal.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache

import numpy as np

MODEL = os.environ.get("ENCODER_MODEL", "intfloat/multilingual-e5-large")

#: Tokens per input. Occurrence contexts are cut to a word window well inside
#: this; documents longer than it are truncated, which for a PIB release means
#: its opening paragraphs — the part that says what it is about.
MAX_TOKENS = 256

#: Layers averaged for occurrence vectors.
OCCURRENCE_LAYERS = (-4, -3, -2, -1)


@dataclass(frozen=True)
class Span:
    """Character offsets of a target word within a context string."""

    start: int
    end: int


class Encoder:
    def __init__(self, model_name: str = MODEL, device: str | None = None) -> None:
        import torch
        from transformers import AutoModel, AutoTokenizer

        self.torch = torch
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        self.tokenizer = AutoTokenizer.from_pretrained(model_name)
        dtype = torch.float16 if self.device == "cuda" else torch.float32
        self.model = AutoModel.from_pretrained(model_name, dtype=dtype, use_safetensors=True)
        self.model.to(self.device).eval()
        self.dim = int(self.model.config.hidden_size)
        self.name = model_name

    def _batches(self, order: np.ndarray, batch_size: int):
        for start in range(0, len(order), batch_size):
            yield order[start : start + batch_size]

    def embed_documents(self, texts: list[str], batch_size: int = 32) -> np.ndarray:
        """One L2-normalised vector per document."""
        torch = self.torch
        out = np.zeros((len(texts), self.dim), dtype=np.float32)
        # Longest first, so batches pad little and memory peaks early.
        order = np.argsort([-len(t) for t in texts])
        for batch in self._batches(order, batch_size):
            inputs = self.tokenizer(
                [f"passage: {texts[i]}" for i in batch],
                padding=True, truncation=True, max_length=MAX_TOKENS, return_tensors="pt",
            ).to(self.device)
            with torch.no_grad():
                hidden = self.model(**inputs).last_hidden_state
            mask = inputs["attention_mask"].unsqueeze(-1).to(hidden.dtype)
            pooled = (hidden * mask).sum(1) / mask.sum(1).clamp(min=1)
            pooled = torch.nn.functional.normalize(pooled.float(), dim=-1)
            out[batch] = pooled.cpu().numpy()
        return out

    def occurrence_vectors(
        self,
        contexts: list[str],
        spans: list[Span],
        batch_size: int = 64,
    ) -> np.ndarray:
        """One vector per (context, span): the word as used in that context.

        Returns float16 to halve memory — hundreds of thousands of occurrences
        at 1024 dimensions — with NaN rows where the span fell outside the
        tokenised window, which the caller drops.
        """
        torch = self.torch
        out = np.full((len(contexts), self.dim), np.nan, dtype=np.float16)
        order = np.argsort([-len(c) for c in contexts])

        for batch in self._batches(order, batch_size):
            inputs = self.tokenizer(
                [contexts[i] for i in batch],
                padding=True, truncation=True, max_length=MAX_TOKENS,
                return_offsets_mapping=True, return_tensors="pt",
            )
            offsets = inputs.pop("offset_mapping").numpy()
            inputs = inputs.to(self.device)
            with torch.no_grad():
                hidden_states = self.model(**inputs, output_hidden_states=True).hidden_states
            stacked = torch.stack([hidden_states[layer] for layer in OCCURRENCE_LAYERS]).mean(0)

            for row, index in enumerate(batch):
                span = spans[index]
                starts, ends = offsets[row, :, 0], offsets[row, :, 1]
                # Tokens overlapping the word's characters. Special and padding
                # tokens have (0, 0) offsets and never overlap a non-empty span.
                hit = np.flatnonzero((starts < span.end) & (ends > span.start) & (ends > starts))
                if len(hit) == 0:
                    continue
                out[index] = stacked[row, hit].mean(0).float().cpu().numpy().astype(np.float16)

        return out


@lru_cache(maxsize=1)
def encoder() -> Encoder:
    """One resident encoder per process; loading it takes seconds."""
    return Encoder()
