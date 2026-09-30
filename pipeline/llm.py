"""Gemma, for the usage types the statistics cannot name on their own.

The models here decide everything that is measured: which occurrences form a
usage type, how far apart two registers are, who leads. What they cannot do
reliably is *say what a usage type is* — a cluster's distinctive context words
are a good label when they are distinct ("seats · lok · sabha" against
"caste · merit · quota") and a useless one when two clusters share most of
them. Those low-confidence cases, and only those, are sent to an LLM.

Calls are kept to a minimum by construction:

  · one call per word, labelling all its usage types at once;
  · only for words that appear in a reported finding, and only when at least
    one of their usage types was flagged ambiguous (senses.describe);
  · cached by a hash of the model and prompt, so a rerun on the same corpus
    costs nothing — in Postgres when the pipeline runs, in a local file for
    offline studies;
  · capped per run (LLM_MAX_CALLS_PER_RUN, default 40), after which the
    keyword label stands and is marked as such.

The LLM never decides a measurement. A label it returns is stored with
label_source = 'llm' so every reader can tell which names a model chose.

Model: Gemma 4 31B instruction-tuned through the Gemini API
(`gemma-4-31b-it`), set by GEMINI_MODEL. The key comes from GEMINI_API_KEY
and is never logged.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

API = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemma-4-31b-it"


class Budget:
    """Calls remaining this run."""

    def __init__(self, limit: int | None = None) -> None:
        self.limit = limit if limit is not None else int(os.environ.get("LLM_MAX_CALLS_PER_RUN", "40"))
        self.used = 0

    def take(self) -> bool:
        if self.used >= self.limit:
            return False
        self.used += 1
        return True


class FileCache:
    """Prompt-hash → response, in a JSON file. For offline study runs."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.data: dict[str, dict] = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}

    def get(self, key: str) -> dict | None:
        return self.data.get(key)

    def put(self, key: str, value: dict) -> None:
        self.data[key] = value
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self.data, indent=1, ensure_ascii=False), encoding="utf-8")


class DatabaseCache:
    """Prompt-hash → response, in the llm_judgement table."""

    def __init__(self, connection) -> None:
        self.connection = connection

    def get(self, key: str) -> dict | None:
        with self.connection.cursor() as cursor:
            cursor.execute("select response from llm_judgement where prompt_hash = %s", (key,))
            row = cursor.fetchone()
        return row[0] if row else None

    def put(self, key: str, value: dict) -> None:
        with self.connection.cursor() as cursor:
            cursor.execute(
                """insert into llm_judgement (prompt_hash, model, purpose, subject, response)
                   values (%s, %s, %s, %s, %s)
                   on conflict (prompt_hash) do nothing""",
                (key, value.get("model"), value.get("purpose"), value.get("subject"), json.dumps(value)),
            )
        self.connection.commit()


@dataclass
class Gemma:
    cache: FileCache | DatabaseCache
    budget: Budget
    model: str = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL)
    api_key: str | None = os.environ.get("GEMINI_API_KEY")

    @property
    def available(self) -> bool:
        return bool(self.api_key)

    def ask(self, prompt: str, purpose: str, subject: str) -> dict | None:
        """The model's reply as {"text": ...}, from cache when possible.

        None when there is no key, the budget is spent, or the call failed —
        every caller treats that as "keep the statistical label".
        """
        key = hashlib.sha256(f"{self.model}\n{prompt}".encode()).hexdigest()
        cached = self.cache.get(key)
        if cached is not None:
            return cached
        if not self.available or not self.budget.take():
            return None

        body = json.dumps({
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            # Deterministic, and short: labels are a few words each.
            "generationConfig": {"temperature": 0, "maxOutputTokens": 1024},
        }).encode()
        request = urllib.request.Request(
            API.format(model=self.model),
            data=body,
            headers={"content-type": "application/json", "x-goog-api-key": self.api_key or ""},
            method="POST",
        )

        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=90) as response:
                    payload = json.loads(response.read())
                break
            except urllib.error.HTTPError as error:
                if error.code in (429, 500, 503) and attempt < 2:
                    time.sleep(4 * (attempt + 1))
                    continue
                return None
            except (urllib.error.URLError, TimeoutError):
                if attempt < 2:
                    time.sleep(4 * (attempt + 1))
                    continue
                return None

        # Reasoning models can return thought parts; only the answer is kept.
        parts = payload.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
        value = {"text": text, "model": self.model, "purpose": purpose, "subject": subject}
        self.cache.put(key, value)
        return value


def label_prompt(term: str, keywords: list[list[str]], examples: list[list[str]]) -> str:
    lines = [
        "You are assisting a computational linguistics study of Indian public discourse.",
        f'The English word "{term}" occurs in two kinds of text: Government of India press releases '
        "(PIB) and Reddit posts by members of the public, some of them in Hinglish.",
        f"Its occurrences were grouped by contextual embeddings into {len(keywords)} usage types.",
        "",
        f'For each usage type, give a short label (at most 5 words) for how "{term}" itself is used — '
        "its meaning or the situation it names, not the topic of the whole sentence.",
        "Then say whether the usage type is genuinely distinct from the others (true), or a variant of "
        "another (false, with that type's id in same_as).",
        "",
        'Reply with JSON only, no prose: {"types": [{"id": 0, "label": "...", "distinct": true, "same_as": null}]}',
        "",
    ]
    for k, (words, contexts) in enumerate(zip(keywords, examples)):
        lines.append(f"Usage type {k}. Distinctive nearby words: {', '.join(words) or 'none'}.")
        for context in contexts[:5]:
            lines.append(f'  - "{context[:300]}"')
        lines.append("")
    return "\n".join(lines)


def parse_labels(text: str, k: int) -> list[dict] | None:
    """Pull {"types": [...]} out of a reply, tolerating fences and prose."""
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        return None
    try:
        types = json.loads(match.group(0)).get("types", [])
    except json.JSONDecodeError:
        return None
    by_id = {int(t.get("id", -1)): t for t in types if isinstance(t, dict)}
    if set(by_id) != set(range(k)):
        return None
    return [by_id[i] for i in range(k)]


def label_usage_types(gemma: Gemma, usage) -> bool:
    """Replace ambiguous keyword labels with Gemma's, in place. True if it did."""
    if usage.k < 2 or not any(usage.ambiguous):
        return False
    reply = gemma.ask(label_prompt(usage.term, usage.keywords, usage.examples), "usage-type-labels", usage.term)
    parsed = parse_labels(reply["text"], usage.k) if reply else None
    if not parsed:
        return False
    for k, item in enumerate(parsed):
        label = str(item.get("label", "")).strip()[:60]
        if not label:
            continue
        suffix = "" if item.get("distinct", True) else f" (≈ type {item.get('same_as')})"
        usage.labels_text[k] = label + suffix
        usage.label_source[k] = "llm"
    return True
