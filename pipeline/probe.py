"""Run the analytical core on a corpus snapshot, without the database.

    python -m pipeline.probe data/corpus-real --stopwords stopwords.json

Loads a replay directory (the format `npm run corpus:real` writes), splits it
into the pipeline's windows, and runs the same modelling code the service
runs: topics, drift, register vocabulary. It prints what a researcher would
see on the dashboard, plus the measurements that say whether to believe it.

Exists because the project's only regression test was a synthetic corpus built
to contain three findings, and a method evaluated only on text designed to
satisfy it cannot fail. This is how it is checked against text that was not.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from . import drift, dtm
from scipy.sparse import csr_matrix

from .vectorise import register_weights, vectorise

REGISTER_BY_PREFIX = {
    "pib": "state", "reddit": "grassroots", "the-hindu": "press",
    # The synthetic fixture's sources, so the same probe runs on both corpora.
    "ministry": "state", "department": "state",
    "citizen": "grassroots", "public": "grassroots", "national-press": "press",
}

# Mirrors src/lib/nlp/tokenize.ts. `[^\W_]` is Python's spelling of [\p{L}\p{N}].
TOKEN_RE = re.compile(r"[#@]?[^\W_]+(?:['’\-][^\W_]+)*")
URL_RE = re.compile(r"https?://\S+|www\.\S+", re.I)
SENTENCE_RE = re.compile(r"(?<=[.!?。।])\s+|\n+")


def tokens(text: str, stop: set[str]) -> list[str]:
    out = []
    for raw in TOKEN_RE.findall(URL_RE.sub(" ", text)):
        if raw.startswith("@"):
            continue
        word = raw.lstrip("#").lower().replace("’", "'")
        if len(word) < 3 or word.isdigit() or word in stop:
            continue
        out.append(word)
    return out


def load(directory: Path) -> list[dict]:
    docs = []
    for path in sorted(directory.glob("*.json")):
        register = next((r for p, r in REGISTER_BY_PREFIX.items() if path.stem.startswith(p)), "unknown")
        for record in json.loads(path.read_text(encoding="utf-8")):
            docs.append({
                "text": record["text"],
                "date": datetime.fromisoformat(record["published_at"].replace("Z", "+00:00")),
                "register": register,
                "language": record.get("language", "en"),
                "source": path.stem,
            })
    return docs


def window(docs, start, days):
    end = start + timedelta(days=days)
    return [d for d in docs if start <= d["date"] < end]


def log_odds(a: Counter, b: Counter, prior_strength=0.5):
    """src/lib/nlp/metrics.ts logOddsRatio, ported."""
    total_a, total_b = sum(a.values()), sum(b.values())
    total = total_a + total_b
    out = []
    for term in set(a) | set(b):
        ca, cb = a.get(term, 0), b.get(term, 0)
        prior = prior_strength * (ca + cb)
        na, nb = ca + prior, cb + prior
        da = total_a + prior_strength * total - na
        db = total_b + prior_strength * total - nb
        if da <= 0 or db <= 0:
            continue
        delta = np.log(na / da) - np.log(nb / db)
        out.append((term, float(delta / np.sqrt(1 / na + 1 / nb)), ca, cb))
    return sorted(out, key=lambda r: -r[1])


def doc_log_odds(df_a: int, n_a: int, df_b: int, n_b: int, alpha: float = 0.5) -> float:
    """z of the log odds ratio of two document proportions (Haldane-smoothed)."""
    if n_a == 0 or n_b == 0:
        return 0.0
    a, b = df_a + alpha, n_a - df_a + alpha
    c, d = df_b + alpha, n_b - df_b + alpha
    return float(np.log((a / b) / (c / d)) / np.sqrt(1 / a + 1 / b + 1 / c + 1 / d))


def section(title):
    print(f"\n{'═' * 78}\n{title}\n{'═' * 78}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--stopwords", type=Path, required=True)
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--topics", type=int, default=12)
    parser.add_argument("--drift-register", default="all", choices=["all", "state", "grassroots"])
    parser.add_argument("--excess", type=float, default=0.2)
    parser.add_argument("--current", help="start of the current window, YYYY-MM-DD (default: the last full week)")
    parser.add_argument("--skip", default="", help="comma list of sections to skip: topics,drift,lexicon")
    args = parser.parse_args()
    skip = set(filter(None, args.skip.split(",")))

    stop = set(json.loads(args.stopwords.read_text(encoding="utf-8")))
    docs = load(args.directory)

    section("Corpus")
    languages = Counter((d["register"], d["language"]) for d in docs)
    for (register, language), n in sorted(languages.items()):
        print(f"  {register:<11} {language:<8} {n:>6}")
    docs = [d for d in docs if d["language"] == "en" and d["register"] in ("state", "grassroots")]
    for register in ("state", "grassroots"):
        lengths = [len(tokens(d["text"], stop)) for d in docs if d["register"] == register]
        if lengths:
            print(f"  {register}: {len(lengths)} English docs, median {statistics.median(lengths):.0f} "
                  f"content tokens, total {sum(lengths)}")

    latest = max(d["date"] for d in docs)
    current_start = (
        datetime.fromisoformat(args.current).replace(tzinfo=timezone.utc)
        if args.current
        else (latest - timedelta(days=args.days)).replace(hour=0, minute=0, second=0, microsecond=0)
    )
    baseline_start = current_start - timedelta(days=args.days)
    current = window(docs, current_start, args.days)
    baseline = window(docs, baseline_start, args.days)
    print(f"  current window {current_start:%Y-%m-%d}: {Counter(d['register'] for d in current)}")
    print(f"  baseline window {baseline_start:%Y-%m-%d}: {Counter(d['register'] for d in baseline)}")

    if "topics" not in skip:
        section(f"Topics · window {current_start:%Y-%m-%d}")
        v = vectorise([d["text"] for d in current], [d["register"] for d in current], stop_words=sorted(stop))
        print(f"  shared vocabulary {v.shared_vocabulary} · restricted {v.register_restricted} · "
              f"matrix {v.matrix.shape}")
        weights = register_weights([d["register"] for d in current])
        model = dtm.fit(csr_matrix(v.matrix.multiply(weights[:, None])), v.terms, args.topics)
        model.w = model.w / weights[:, None]
        described = dtm.describe(model)
        assigned = dtm.assign(model)
        per_topic = [Counter() for _ in described]
        for d, a in zip(current, assigned):
            if a["topicIndex"] >= 0:
                per_topic[a["topicIndex"]][d["register"]] += 1
        for topic, counts in zip(described, per_topic):
            terms = ", ".join(t["term"] for t in topic["topTerms"][:8])
            print(f"  [{counts['state']:>4} state {counts['grassroots']:>5} public]  {terms}")
        empty = sum(1 for d, a in zip(current, assigned) if a["confidence"] == 0)
        print(f"  documents with no topic weight at all: {empty}/{len(current)}")

    if "drift" not in skip:
        section(f"Drift · {baseline_start:%Y-%m-%d} → {current_start:%Y-%m-%d}")

        def sentences(ds):
            out, groups = [], []
            for index, d in enumerate(ds):
                for s in SENTENCE_RE.split(d["text"]):
                    t = tokens(s, stop)
                    if len(t) >= 3:
                        out.append(t)
                        groups.append(index)
            return out, groups

        register = args.drift_register
        pick = (lambda ds: ds) if register == "all" else (lambda ds: [d for d in ds if d["register"] == register])
        (base_s, base_g), (cur_s, cur_g) = sentences(pick(baseline)), sentences(pick(current))
        print(f"  register {register} · sentences: baseline {len(base_s)}, current {len(cur_s)}")

        ea = drift.embed_window(base_s, min_frequency=5)
        eb = drift.embed_window(cur_s, min_frequency=5)
        measured = drift.measure(ea, drift.align(ea, eb), min_occurrences=10)
        nouns = drift.noun_vocabulary(base_s + cur_s)
        measured = [m for m in measured if m.term in nouns] if nouns else measured
        scores = [m.score for m in measured]
        print(f"  {len(measured)} nouns compared · median raw score {np.median(scores):.3f} · "
              f"{sum(s >= 0.35 for s in scores)} above the 0.35 threshold the stage used")
        print("  RAW top 12 (what the dashboard showed):")
        for m in measured[:12]:
            print(f"    {m.score:.3f} {m.term:<16} ({m.baseline_count}→{m.current_count})  "
                  f"{', '.join(m.baseline_neighbours[:4])}  ⟶  {', '.join(m.current_neighbours[:4])}")

        controls = drift.noise_controls(base_s, cur_s, base_g, cur_g, dimensions=256,
                                        min_frequency=5, min_occurrences=10)
        within = [c.within for c in controls.values()]
        between = [c.between for c in controls.values()]
        print(f"  CONTROL: {len(controls)} terms · median within-period {np.median(within):.3f} · "
              f"median between-period {np.median(between):.3f}")
        ranked = sorted((m for m in measured if m.term in controls), key=lambda m: -controls[m.term].excess)
        flagged = [m for m in ranked if controls[m.term].consistent and controls[m.term].excess >= args.excess]
        print(f"  {len(flagged)} nouns exceed their own noise by ≥ {args.excess} consistently:")
        for m in ranked[:15]:
            c = controls[m.term]
            mark = "*" if m in flagged else " "
            print(f"   {mark}excess {c.excess:+.3f} (between {c.between:.3f} / within {c.within:.3f}) "
                  f"{m.term:<16} ({m.baseline_count}→{m.current_count})  "
                  f"{', '.join(m.baseline_neighbours[:4])}  ⟶  {', '.join(m.current_neighbours[:4])}")

    if "lexicon" not in skip:
        section(f"Lexicon · window {current_start:%Y-%m-%d}")
        counts = {"state": Counter(), "grassroots": Counter()}
        for d in current:
            counts[d["register"]].update(tokens(d["text"], stop))
        ranked = log_odds(counts["grassroots"], counts["state"])
        admitted = [r for r in ranked if r[1] >= 1.96 and r[2] >= 5]
        print(f"  OLD RULE: {len(admitted)} terms admitted (token log-odds vs state only)")
        print("    top 20:", ", ".join(f"{t}({ca})" for t, _, ca, _ in admitted[:20]))

        def df(ds, register):
            c = Counter()
            n = 0
            for d in ds:
                if d["register"] == register:
                    n += 1
                    c.update(set(tokens(d["text"], stop)))
            return c, n

        def emerging_in(start):
            lookback = [d for d in docs if start - timedelta(days=21) <= d["date"] < start]
            win = window(docs, start, args.days)
            pub, n_pub = df(win, "grassroots")
            sta, n_sta = df(win, "state")
            past, n_past = df(lookback, "grassroots")
            out = []
            for term, a in pub.items():
                if a < 5:
                    continue
                z_reg = doc_log_odds(a, n_pub, sta.get(term, 0), n_sta)
                z_time = doc_log_odds(a, n_pub, past.get(term, 0), n_past)
                if z_reg > 0 and z_time >= 3.0:
                    out.append((term, z_time, z_reg, a, past.get(term, 0), n_past))
            return sorted(out, key=lambda r: -r[1]), n_pub, n_past

        emerging, n_pub, n_past = emerging_in(current_start)
        print(f"  NEW RULE: {len(emerging)} emerging terms (z_state > 0 AND z_time ≥ 3 vs the "
              f"public's previous 21 days; {n_pub} vs {n_past} public docs)")
        for term, zt, zr, a, p, _ in emerging[:25]:
            print(f"    {term:<18} {a:>4} docs now vs {p:>4} in prior 3 weeks · z_time {zt:5.1f} · z_state {zr:5.1f}")

        base_emerging, _, _ = emerging_in(baseline_start)
        state_before, _ = df([d for d in docs if baseline_start - timedelta(days=21) <= d["date"] < current_start], "state")
        state_now, _ = df(current, "state")
        adopted = [t for t, *_ in base_emerging if state_before.get(t, 0) == 0 and state_now.get(t, 0) >= 2]
        print(f"  NEW adoption rule: {len(adopted)} terms — emerged publicly in the baseline while absent "
              f"from 4 weeks of official text, now in ≥2 releases: {', '.join(adopted) or '—'}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
