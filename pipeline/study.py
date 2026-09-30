"""The study: who moves whose meaning, on a corpus snapshot.

    npm run study                         # data/corpus-real → paper/results/<date>
    python -m pipeline.study DIR --stopwords FILE --out OUT

Runs the whole method end to end and writes what a paper needs: per-word
tables, the corpus-level direction test, ablations, figures, and a summary of
the headline numbers. Everything is seeded; the same snapshot gives the same
results, apart from Gemma's labels, which are cached after the first run.

Research questions
------------------
RQ1  When PIB and the public use the same word, do they use it the same way?
     → calibrated usage-type gap per word and week.
RQ2  When usage converges, which side moves first?
     → time-reversal asymmetry of cross-covariance of changes, per word, and
       a corpus-level sign-flip test.
RQ3  When the state takes up a word the public has been using, does it take
     up the public's usage, or its own?
     → the state's usage-type distribution in the weeks it first uses the
       word heavily, against the public's in the weeks before.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
import zlib
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

from . import convergence as cv
from .senses import (
    Document,
    Occurrence,
    candidate_terms,
    collect_occurrences,
    describe,
    centre_per_word,
    erase_register,
    induce,
    noun_terms,
    erasure_generalisation,
    register_probe_accuracy,
)

REGISTER_BY_PREFIX = {"pib": "state", "reddit": "grassroots", "the-hindu": "press",
                      "ministry": "state", "department": "state",
                      "citizen": "grassroots", "public": "grassroots", "national-press": "press"}


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def load(directory: Path) -> list[Document]:
    documents = []
    for path in sorted(directory.glob("*.json")):
        register = next((r for p, r in REGISTER_BY_PREFIX.items() if path.stem.startswith(p)), "unknown")
        for record in json.loads(path.read_text(encoding="utf-8")):
            documents.append(Document(
                text=record["text"],
                register=register,
                date=datetime.fromisoformat(record["published_at"].replace("Z", "+00:00")),
                language=record.get("language", "en"),
                source=path.stem,
            ))
    return documents


#: Official documents that must use the word in a week for a rise to count.
MIN_TAKEUP = 10


def summarise_gaps(measures: list[cv.WeekMeasure]) -> dict:
    if not measures:
        return {"weeks": 0}
    excess = [m.value.excess for m in measures]
    return {
        "weeks": len(measures),
        "gap": float(np.mean([m.value.observed for m in measures])),
        "gap_excess": float(np.mean(excess)),
        "p_combined": cv.combine_p([m.value.p_value for m in measures]),
        "weeks_significant": int(sum(m.value.p_value < 0.05 for m in measures)),
    }


def weekly_document_frequency(
    documents: list[Document], terms: list[str], origin: datetime
) -> tuple[dict[tuple[str, str, int], int], dict[tuple[str, int], int]]:
    """Documents containing each term, per register and week, over *all*
    documents — not the capped occurrence sample — and documents per register
    and week, so a take-up can be measured as a rate."""
    import re as _re

    pattern = _re.compile(
        r"(?<![\w'-])(" + "|".join(_re.escape(t) for t in sorted(terms, key=len, reverse=True)) + r")(?![\w'-])",
        _re.IGNORECASE,
    )
    df: Counter = Counter()
    volume: Counter = Counter()
    for doc in documents:
        week = (doc.date - origin).days // 7
        volume[(doc.register, week)] += 1
        for term in {m.group(1).lower() for m in pattern.finditer(doc.text)}:
            df[(term, doc.register, week)] += 1
    return dict(df), dict(volume)


def appropriation(
    word: cv.WordUsage,
    df: dict[tuple[str, str, int], int],
    volume: dict[tuple[str, int], int],
    rng: np.random.Generator,
) -> dict | None:
    """RQ3: as the state takes a word up, does its usage converge on the public's?

    A take-up is a sharp rise in the *share of official documents* using the
    word: at least MIN_TAKEUP documents, and at least three times its mean
    share over earlier weeks. A rate, because the first version counted
    occurrences, and the PIB snapshot's volume triples between its second and
    third weeks (63 → 198 releases) — every common word "was taken up" in week 2.

    The measurement is the change in gap: the calibrated state–public gap in
    the take-up week, minus the same word's mean gap in its other weeks. Asking
    only whether the state's new usage is closer to its own than to the
    public's mostly restates RQ1, since the registers use most words
    differently all the time. A negative change means that, as the state takes
    the word up, its usage moves toward the public's.
    """
    weeks = sorted(int(w) for w in np.unique(word.weeks))
    share = {
        w: df.get((word.term, "state", w), 0) / max(volume.get(("state", w), 0), 1) for w in weeks
    }
    gaps = {m.week: m.value for m in cv.gaps(word, rng)}
    for position, week in enumerate(weeks):
        if position < 2 or week not in gaps:
            continue
        prior = float(np.mean([share[w] for w in weeks[:position]]))
        if df.get((word.term, "state", week), 0) < MIN_TAKEUP or share[week] < 3 * max(prior, 1e-9):
            continue
        others = [g.excess for w, g in gaps.items() if w != week]
        if len(others) < 2:
            return None
        return {
            "week": week,
            "state_documents": df.get((word.term, "state", week), 0),
            "state_share": round(share[week], 4),
            "state_prior_share": round(prior, 4),
            "gap_excess": gaps[week].excess,
            "usual_gap_excess": float(np.mean(others)),
            # Negative: the gap narrowed as the state took the word up.
            "gap_change": gaps[week].excess - float(np.mean(others)),
        }
    return None

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--stopwords", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--max-terms", type=int, default=300)
    parser.add_argument("--min-per-register", type=int, default=40)
    parser.add_argument("--cap", type=int, default=60)
    parser.add_argument("--seed", type=int, default=7,
                        help="analysis seed: usage-type clustering, permutations, bootstraps")
    parser.add_argument("--sample-seed", type=int, default=7,
                        help="occurrence-sampling seed, separate so the encoded vectors stay cached "
                             "while the analysis seed varies")
    parser.add_argument("--no-llm", action="store_true")
    parser.add_argument("--publish", action="store_true",
                        help="write the run to the database for the dashboard's Research page")
    parser.add_argument("--erasure", choices=["global", "loo", "none"], default="global",
                        help="register erasure: fitted on all words, leave-one-word-out, or skipped "
                             "(the ablation that shows why it is needed)")
    parser.add_argument("--style-dims", type=int, default=0,
                        help="dimensions of the shared style subspace removed before LEACE (0: LEACE only)")
    parser.add_argument("--terms", type=Path, default=None,
                        help="reuse a previous run's terms.json. The noun filter's GPU tagger can flip a "
                             "borderline word between runs; replaying the list makes a run exactly repeatable")
    args = parser.parse_args()

    rng = np.random.default_rng(args.seed)
    sample_rng = np.random.default_rng(args.sample_seed)
    out = args.out or Path("paper") / "results" / datetime.now().strftime("%Y-%m-%d")
    out.mkdir(parents=True, exist_ok=True)
    stopwords = set(json.loads(args.stopwords.read_text(encoding="utf-8")))

    # ── Corpus ──────────────────────────────────────────────────────────────
    documents = [d for d in load(args.directory) if d.register in ("state", "grassroots")]
    origin = min(d.date for d in documents).replace(hour=0, minute=0, second=0, microsecond=0)
    last = max(d.date for d in documents)
    # Only complete weeks: a partial final week has fewer documents and would
    # look like a change in usage.
    complete_weeks = (last - origin).days // 7
    documents = [d for d in documents if (d.date - origin).days // 7 < complete_weeks]
    corpus = {
        "documents": len(documents),
        "by_register": dict(Counter(d.register for d in documents)),
        "by_language": dict(Counter(d.language for d in documents)),
        "weeks": complete_weeks,
        "from": origin.date().isoformat(),
        "to": (origin + timedelta(days=7 * complete_weeks - 1)).date().isoformat(),
    }
    log(f"corpus: {corpus}")

    # ── Words ───────────────────────────────────────────────────────────────
    if args.terms:
        terms = json.loads(args.terms.read_text(encoding="utf-8"))
        log(f"studying the {len(terms)} words listed in {args.terms}")
    else:
        candidates = candidate_terms(documents, stopwords, args.min_per_register)
        ranked = sorted(candidates, key=lambda t: (-min(candidates[t].values()), t))[: args.max_terms * 2]
        nouns = noun_terms(ranked, documents)
        terms = [t for t in ranked if t in nouns][: args.max_terms]
        log(f"{len(candidates)} words used by both registers ≥{args.min_per_register} documents; "
            f"{len(nouns)} of the top {len(ranked)} behave as nouns; studying {len(terms)}")
    (out / "terms.json").write_text(json.dumps(terms, indent=0), encoding="utf-8")

    # ── Occurrences → vectors ───────────────────────────────────────────────
    occurrences = collect_occurrences(documents, terms, origin, sample_rng, args.cap)
    log(f"{len(occurrences)} occurrences sampled "
        f"({Counter(o.register for o in occurrences)}, languages {dict(Counter(o.language for o in occurrences))})")

    from .encoder import MODEL, Encoder, Span

    # Encoding is the only slow step. Vectors are cached by a hash of exactly
    # what was encoded, so re-running the analysis (or an ablation) on the same
    # snapshot and sample reuses them, and any change to either re-encodes.
    import hashlib

    digest = hashlib.sha256(MODEL.encode())
    for o in occurrences:
        digest.update(f"{o.context}\x00{o.start}\x00{o.end}\x01".encode())
    cache = Path("data") / "study-cache" / f"{digest.hexdigest()[:16]}.npy"

    started = time.perf_counter()
    encoder_name = MODEL
    if cache.exists():
        vectors = np.load(cache)
        log(f"occurrence vectors loaded from {cache}")
    else:
        encoder = Encoder()
        encoder_name = encoder.name
        log(f"encoder {encoder.name} on {encoder.device}")
        vectors = encoder.occurrence_vectors(
            [o.context for o in occurrences], [Span(o.start, o.end) for o in occurrences]
        )
        cache.parent.mkdir(parents=True, exist_ok=True)
        np.save(cache, vectors)
    keep = ~np.isnan(vectors).any(axis=1)
    occurrences = [o for o, k in zip(occurrences, keep) if k]
    vectors = vectors[keep]
    encode_seconds = time.perf_counter() - started
    log(f"encoded {len(occurrences)} occurrences in {encode_seconds:.0f}s")

    by_term: dict[str, list[int]] = defaultdict(list)
    for index, occurrence in enumerate(occurrences):
        by_term[occurrence.term].append(index)

    # ── Style out, use in ───────────────────────────────────────────────────
    term_of = np.array([o.term for o in occurrences])
    register_of = np.array([o.register for o in occurrences])
    vectors = centre_per_word(vectors, term_of)
    probe_before = register_probe_accuracy(vectors, term_of, register_of, np.random.default_rng(3))
    probe_out_of_sample = erasure_generalisation(vectors, term_of, register_of, np.random.default_rng(4),
                                                 style_dims=args.style_dims)
    if args.erasure != "none":
        vectors = erase_register(vectors, term_of, register_of, mode=args.erasure, style_dims=args.style_dims)
    probe_after = register_probe_accuracy(vectors, term_of, register_of, np.random.default_rng(3))
    log(f"register probe on held-out words: {probe_before:.3f} before erasure; "
        f"{probe_out_of_sample:.3f} on words the eraser never saw; "
        f"{probe_after:.3f} in-sample after {args.erasure} erasure (below 0.5 is the in-sample artefact)")

    # ── Per word ────────────────────────────────────────────────────────────
    df, volume = weekly_document_frequency(documents, terms, origin)
    rows, usages, words = [], {}, {}
    english_only_rows = []
    for term in terms:
        idx = by_term.get(term, [])
        if len(idx) < 40:
            continue
        occ = [occurrences[i] for i in idx]
        registers = np.array([o.register for o in occ])
        # Each word's randomness is its own, derived from (seed, word). Drawn
        # from one shared generator, adding any step that consumed a random
        # number re-seeded every later word's clustering, and the direction
        # p-value moved from 0.94 to 0.21 across runs on identical data.
        rng = np.random.default_rng([args.seed, zlib.crc32(term.encode())])
        usage = describe(induce(term, vectors[idx], registers, rng), occ, stopwords)
        usages[term] = usage
        word = cv.WordUsage(term, usage.k, registers, np.array([o.week for o in occ]), usage.labels)
        words[term] = word

        gaps = summarise_gaps(cv.gaps(word, rng))
        drift_public = cv.drifts(word, "grassroots", rng)
        drift_state = cv.drifts(word, "state", rng)
        direction = cv.direction(word, rng) if usage.k > 1 else None
        adopt = appropriation(word, df, volume, rng) if usage.k > 1 else None

        english = np.array([o.language == "en" for o in occ])
        if english.sum() >= 40 and (~english).any():
            word_en = cv.WordUsage(term, usage.k, registers[english], word.weeks[english], usage.labels[english])
            english_only_rows.append({"term": term, **summarise_gaps(cv.gaps(word_en, rng))})

        rows.append({
            "term": term,
            "k": usage.k,
            "silhouette": round(usage.silhouette, 4),
            "state_occurrences": int((registers == "state").sum()),
            "public_occurrences": int((registers == "grassroots").sum()),
            "code_mixed_share": round(float(np.mean([o.language != "en" for o in occ])), 4),
            **gaps,
            "drift_public_excess": float(np.mean([m.value.excess for m in drift_public])) if drift_public else None,
            "drift_state_excess": float(np.mean([m.value.excess for m in drift_state])) if drift_state else None,
            "direction": direction.asymmetry if direction else None,
            "direction_weeks": direction.weeks if direction else 0,
            "direction_ci_low": direction.ci_low if direction else None,
            "direction_ci_high": direction.ci_high if direction else None,
            "appropriation": adopt,
            "_direction": direction,
        })

    measured = [r for r in rows if r.get("weeks", 0) > 0]
    qs = cv.benjamini_hochberg([r["p_combined"] for r in measured])
    for row, q in zip(measured, qs):
        row["q_gap"] = q
    log(f"{len(rows)} words analysed; {sum(r['k'] > 1 for r in rows)} with more than one usage type; "
        f"{sum(r.get('q_gap', 1) < 0.05 for r in measured)} with a significant register gap (FDR 5%)")

    # ── RQ2: corpus-level direction ─────────────────────────────────────────
    directional = [r["_direction"] for r in rows if r["_direction"] is not None and r["_direction"].weeks >= 1]
    test = cv.direction_test(directional, np.random.default_rng([args.seed, 0])) if directional else None
    if test:
        log(f"direction: mean T = {test.mean_asymmetry:+.5f} over {test.n_terms} words, "
            f"public leads on {test.public_leads}, p = {test.p_value:.4f}")

    # ── RQ3: take-ups ───────────────────────────────────────────────────────
    takeups = [r["appropriation"] | {"term": r["term"]} for r in rows if r.get("appropriation")]
    rq3: dict = {"events": len(takeups)}
    if takeups:
        values = np.array([t["gap_change"] for t in takeups])
        flips = np.random.default_rng(11).choice([-1.0, 1.0], size=(10_000, len(values)))
        null = (flips * values).mean(axis=1)
        rq3.update({
            "gap_narrowed": int(np.sum(values < 0)),
            "gap_widened": int(np.sum(values > 0)),
            "mean_gap_change": float(values.mean()),
            "p_value": float((1 + np.sum(np.abs(null) >= abs(values.mean()))) / (len(null) + 1)),
        })
    log(f"take-ups (RQ3): {rq3}")

    # ── Ablations ───────────────────────────────────────────────────────────
    week_measures = [m for w in words.values() for m in cv.gaps(w, np.random.default_rng(1))]
    # A usage type more than 85% one register (after the registers are weighted
    # equally) is a register, not a use. The share of these is the direct
    # measure of how much style the clustering found.
    purity = []
    for term, usage in usages.items():
        regs = np.array([occurrences[i].register for i in by_term[term]])
        for k in range(usage.k):
            s_share = float(np.mean(usage.labels[regs == "state"] == k)) if (regs == "state").any() else 0.0
            p_share = float(np.mean(usage.labels[regs == "grassroots"] == k)) if (regs == "grassroots").any() else 0.0
            purity.append(s_share / (s_share + p_share) if s_share + p_share > 0 else 0.5)
    purity_arr = np.array(purity)
    ablation = {
        "erasure": args.erasure,
        "style_dims": args.style_dims,
        "register_probe_before": probe_before,
        "register_probe_after_in_sample": probe_after,
        "register_probe_after_unseen_words": probe_out_of_sample,
        "usage_types": len(purity),
        "register_pure_usage_types": float(np.mean((purity_arr > 0.85) | (purity_arr < 0.15))) if len(purity) else None,
        "term_weeks": len(week_measures),
        "raw_jsd_over_0.1": int(sum(m.value.observed > 0.1 for m in week_measures)),
        "calibrated_p_under_0.05": int(sum(m.value.p_value < 0.05 for m in week_measures)),
        "mean_null_jsd": float(np.mean([m.value.null_mean for m in week_measures])) if week_measures else None,
        "english_only_words": len(english_only_rows),
        "english_only_significant_weeks": int(sum(r.get("weeks_significant", 0) for r in english_only_rows)),
        "multilingual_significant_weeks_same_words": int(sum(
            next((r["weeks_significant"] for r in rows if r["term"] == e["term"]), 0) for e in english_only_rows
        )),
    }
    log(f"ablation: {ablation}")

    # ── Gemma, for the reported words only ──────────────────────────────────
    llm_calls = 0
    if not args.no_llm:
        from .llm import Budget, FileCache, Gemma, label_usage_types

        gemma = Gemma(cache=FileCache(Path("data") / "llm-cache.json"), budget=Budget())
        reported = sorted(measured, key=lambda r: r.get("q_gap", 1))[:20]
        reported += sorted([r for r in rows if r["direction"] is not None],
                           key=lambda r: -abs(r["direction"]))[:10]
        for row in {r["term"]: r for r in reported}.values():
            if label_usage_types(gemma, usages[row["term"]]):
                llm_calls += 1
        log(f"Gemma: {'no key — keyword labels kept' if not gemma.available else f'{llm_calls} words labelled, {gemma.budget.used} API calls'}")

    # ── Write ───────────────────────────────────────────────────────────────
    for row in rows:
        row.pop("_direction", None)
        usage = usages[row["term"]]
        row["usage_types"] = [
            {"label": usage.labels_text[k], "source": usage.label_source[k], "keywords": usage.keywords[k],
             "ambiguous": usage.ambiguous[k], "examples": usage.examples[k],
             "example_registers": usage.example_registers[k],
             "state_share": float(np.mean(usage.labels[np.array([occurrences[i].register == "state" for i in by_term[row["term"]]])] == k))
             if row["state_occurrences"] else None,
             "public_share": float(np.mean(usage.labels[np.array([occurrences[i].register == "grassroots" for i in by_term[row["term"]]])] == k))
             if row["public_occurrences"] else None}
            for k in range(usage.k)
        ]

    results = {
        "corpus": corpus,
        "method": {
            "encoder": encoder_name, "cap_per_cell": args.cap, "min_per_register": args.min_per_register,
            "min_sample": cv.MIN_SAMPLE, "seed": args.seed, "sample_seed": args.sample_seed, "encode_seconds": round(encode_seconds, 1),
        },
        "words": rows,
        "direction_test": None if test is None else {
            "mean_asymmetry": test.mean_asymmetry, "p_value": test.p_value,
            "n_terms": test.n_terms, "public_leads": test.public_leads,
        },
        "ablation": ablation,
        "takeups": rq3,
        "english_only": english_only_rows,
        "llm_labelled_words": llm_calls,
    }
    (out / "results.json").write_text(json.dumps(results, indent=1, default=float), encoding="utf-8")
    if args.publish:
        from .publish import publish

        # Re-read, so what is published is exactly the JSON on disk (numpy
        # scalars already converted).
        label = f"{args.erasure} erasure · seed {args.seed}" + (f" · style {args.style_dims}" if args.style_dims else "")
        run_id = publish(json.loads((out / "results.json").read_text(encoding="utf-8")), label)
        log(f"published to the database as run {run_id}")

    with (out / "words.csv").open("w", newline="", encoding="utf-8") as handle:
        fields = ["term", "k", "silhouette", "state_occurrences", "public_occurrences", "code_mixed_share",
                  "weeks", "gap", "gap_excess", "p_combined", "q_gap", "weeks_significant",
                  "drift_public_excess", "drift_state_excess", "direction", "direction_weeks",
                  "direction_ci_low", "direction_ci_high"]
        writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)

    figures(results, test, out)
    log(f"wrote {out}")
    return 0


def figures(results: dict, test: cv.DirectionTest | None, out: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    words = [w for w in results["words"] if w.get("weeks", 0) > 0]

    fig, ax = plt.subplots(figsize=(6, 4))
    ax.hist([w["gap_excess"] for w in words], bins=30, color="#4a6fa5")
    ax.axvline(0, color="black", lw=0.8)
    ax.set_xlabel("register gap beyond sampling noise (JSD, bits)")
    ax.set_ylabel("words")
    ax.set_title("RQ1 · How differently state and public use shared words")
    fig.tight_layout()
    fig.savefig(out / "fig_gap_distribution.png", dpi=160)
    plt.close(fig)

    top = sorted(words, key=lambda w: -w["gap_excess"])[:20][::-1]
    fig, ax = plt.subplots(figsize=(6, 6))
    ax.barh([w["term"] for w in top], [w["gap_excess"] for w in top],
            color=["#b5523b" if w.get("q_gap", 1) < 0.05 else "#aaaaaa" for w in top])
    ax.set_xlabel("register gap beyond noise (JSD, bits); red = FDR q < 0.05")
    ax.set_title("Words the state and the public use most differently")
    fig.tight_layout()
    fig.savefig(out / "fig_top_gaps.png", dpi=160)
    plt.close(fig)

    if test is not None:
        fig, ax = plt.subplots(figsize=(6, 4))
        ax.hist(test.null, bins=50, color="#bbbbbb", label="sign-flip null")
        ax.axvline(test.mean_asymmetry, color="#b5523b", lw=2, label=f"observed (p = {test.p_value:.3f})")
        ax.set_xlabel("mean time-reversal asymmetry T  (> 0: public leads)")
        ax.set_ylabel("draws")
        ax.set_title("RQ2 · Who moves first")
        ax.legend()
        fig.tight_layout()
        fig.savefig(out / "fig_direction_test.png", dpi=160)
        plt.close(fig)


if __name__ == "__main__":
    sys.exit(main())
