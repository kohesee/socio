"""Concept extraction by part-of-speech tagging.

This replaces the thing in this project I have had to apologise for most.

The knowledge graph's entities were bigrams filtered by hand-maintained word
lists: a blocklist of verbs at phrase edges, an allowlist of `-ly` words that
are nouns rather than adverbs, a list of numerals, a list of politeness
formulae. Each rule was added after seeing a specific piece of nonsense reach
the dashboard — `gateway differently`, `detour adds`, `contact please`, `plaza
underwent` — and each new corpus would have produced new nonsense needing new
rules. The code said as much: "the real fix is a POS tagger and this is not
one."

This is one. A tagger settles the same questions grammatically instead of
lexically:

    "the gateway connects differently"   connects VERB, differently ADV
    "the detour adds forty minutes"      adds VERB, forty NUM
    "water supply pipeline pressure"     one NOUN phrase

So `gateway differently` cannot form, not because "differently" is on a list but
because an adverb is not part of a noun phrase. The `-ly` allowlist that existed
so `water supply` would survive a naive adverb rule is gone too — the tagger
knows "supply" is a noun here from its position, not from a lookup.

── On the model ────────────────────────────────────────────────────────────────

`vblagoje/bert-english-uncased-finetuned-pos` predicts Universal Dependencies
tags. It is small enough to hold in memory beside everything else and accurate
enough that the failures it produces are arguable rather than absurd, which is
the standard the word lists could never reach.

It is English-only and uncased, which is a real limitation for a corpus that
will eventually carry Indian-language material. The register analysis is already
English-only, so this does not narrow the platform further, but it is the thing
to revisit first when it stops being.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from functools import lru_cache

os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")

#: Tags that may appear inside a noun phrase.
#:
#: Adjectives and nouns only. Determiners are excluded because "the water
#: supply" and "water supply" are the same concept and keeping the article would
#: split them into two nodes. Verbs, adverbs, numerals, adpositions and
#: conjunctions are excluded because a phrase hinging on one is a clause
#: fragment, which is exactly the class of rubbish this exists to stop.
PHRASE_TAGS = {"NOUN", "PROPN", "ADJ"}

#: A phrase must END on one of these — its head has to be a noun.
#:
#: Without it "municipal" and "urban" become concepts on their own, which is how
#: an adjective ends up as a node in a concept graph.
HEAD_TAGS = {"NOUN", "PROPN"}

#: Longer than this and it is a sentence fragment, not a concept name.
MAX_PHRASE_WORDS = 4

#: Model. Pinned by name rather than revision so a rebuild picks up fixes; the
#: task is stable enough that a silent upgrade is lower risk than a stale pin.
POS_MODEL = "vblagoje/bert-english-uncased-finetuned-pos"

#: Transformers is slower per document on short text than on long, so documents
#: are tagged in batches rather than one at a time.
BATCH_SIZE = 64

#: BERT's limit. Documents here average 250 characters, so this truncates
#: essentially nothing, and the alternative — a sliding window per document —
#: would cost far more than the tail is worth.
MAX_TOKENS = 512

_WORD = re.compile(r"^[a-z][a-z\-']*$")


@dataclass(frozen=True)
class Phrase:
    """A candidate concept, and where it came from."""

    text: str
    #: Document indices it appeared in, for co-occurrence edges.
    documents: tuple[int, ...]
    occurrences: int


@lru_cache(maxsize=1)
def _tagger():
    """Load the tagger once per process.

    Cached because loading costs seconds and the service answers many requests.
    This is the reason the pipeline runs as a service rather than a subprocess
    per window: paying it per call would dominate everything else.
    """
    import torch
    from transformers import pipeline as hf_pipeline

    return hf_pipeline(
        "token-classification",
        model=POS_MODEL,
        aggregation_strategy="none",
        device=0 if torch.cuda.is_available() else -1,
    )


def _is_wordlike(token: str) -> bool:
    return bool(_WORD.match(token)) and len(token) >= 3


def extract_phrases(
    documents: list[str],
    stop_words: set[str] | None = None,
    min_occurrences: int = 3,
) -> list[Phrase]:
    """Find noun phrases across a set of documents.

    Returns phrases seen at least `min_occurrences` times, with the documents
    they appeared in so the caller can build co-occurrence edges.
    """
    stop_words = stop_words or set()
    tagger = _tagger()

    # Track occurrences and the documents each phrase came from.
    counts: dict[str, int] = {}
    seen_in: dict[str, set[int]] = {}

    truncated = [doc[: MAX_TOKENS * 6] for doc in documents]

    for start in range(0, len(truncated), BATCH_SIZE):
        batch = truncated[start : start + BATCH_SIZE]
        if not batch:
            continue

        tagged_batch = tagger(batch)
        # A single-item batch comes back unwrapped.
        if batch and isinstance(tagged_batch, list) and tagged_batch and isinstance(tagged_batch[0], dict):
            tagged_batch = [tagged_batch]

        for offset, tagged in enumerate(tagged_batch):
            document_index = start + offset
            for phrase in _phrases_from_tags(tagged, stop_words):
                counts[phrase] = counts.get(phrase, 0) + 1
                seen_in.setdefault(phrase, set()).add(document_index)

    return [
        Phrase(text=text, documents=tuple(sorted(seen_in[text])), occurrences=count)
        for text, count in sorted(counts.items(), key=lambda kv: -kv[1])
        if count >= min_occurrences
    ]


def _phrases_from_tags(tagged: list[dict], stop_words: set[str]) -> list[str]:
    """Walk a tagged document and pull out maximal noun phrases.

    Maximal rather than every sub-span: "water supply pipeline" yields itself,
    not also "water supply" and "supply pipeline". Emitting sub-spans was how
    the previous implementation ended up listing a coinage and both its halves
    as three separate findings, which triples the apparent result and pushes
    real terms off the end of the table.
    """
    phrases: list[str] = []
    current: list[str] = []
    current_tags: list[str] = []

    def flush() -> None:
        if not current:
            return
        # Trim leading adjectives back to the noun core only if the phrase would
        # otherwise end on an adjective; a phrase must have a noun head.
        while current_tags and current_tags[-1] not in HEAD_TAGS:
            current.pop()
            current_tags.pop()

        if not current or len(current) > MAX_PHRASE_WORDS:
            current.clear()
            current_tags.clear()
            return

        text = " ".join(current)
        # A phrase made only of stopwords carries no subject matter, however
        # well-formed it is grammatically.
        if not all(word in stop_words for word in current):
            phrases.append(text)

        current.clear()
        current_tags.clear()

    for token in tagged:
        word = token.get("word", "")
        tag = token.get("entity") or token.get("entity_group") or ""

        # Word-piece continuation: glue it to the token before.
        if word.startswith("##") and current:
            current[-1] += word[2:]
            continue

        if tag in PHRASE_TAGS and _is_wordlike(word):
            current.append(word)
            current_tags.append(tag)
        else:
            flush()

    flush()
    return phrases
