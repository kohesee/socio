"""Publish a study run to the database, where the dashboard's Research page reads it.

    python -m pipeline.publish paper/results/global --label "global erasure"

study.py calls `publish` itself when run with --publish (npm run study does);
this entry point publishes a run already on disk without recomputing it.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import store


def _int(value) -> int:
    return int(value) if value is not None else 0


def publish(results: dict, label: str) -> str:
    """Insert one run and its words; returns the run id."""
    from psycopg.types.json import Jsonb

    words = results["words"]
    significant = sum(1 for w in words if w.get("q_gap") is not None and w["q_gap"] < 0.05)
    with store._pool().connection() as conn:
        run_id = conn.execute(
            """insert into convergence_study_run
                 (label, corpus, method, direction_test, takeups, ablation, word_count, significant_count)
               values (%s, %s, %s, %s, %s, %s, %s, %s)
               returning run_id::text""",
            (
                label,
                Jsonb(results["corpus"]),
                Jsonb(results["method"]),
                Jsonb(results["direction_test"]),
                Jsonb(results["takeups"]) if results.get("takeups") is not None else None,
                Jsonb(results["ablation"]),
                len(words),
                significant,
            ),
        ).fetchone()[0]
        with conn.cursor() as cursor:
            cursor.executemany(
                """insert into convergence_study_word
                     (run_id, term, usage_type_count, gap, gap_excess, q_gap, weeks, weeks_significant,
                      state_occurrences, public_occurrences, code_mixed_share, direction,
                      appropriation, usage_types)
                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                [
                    (
                        run_id, w["term"], _int(w.get("k")), w.get("gap"), w.get("gap_excess"),
                        w.get("q_gap"), _int(w.get("weeks")), _int(w.get("weeks_significant")),
                        _int(w.get("state_occurrences")), _int(w.get("public_occurrences")),
                        w.get("code_mixed_share"), w.get("direction"),
                        Jsonb(w["appropriation"]) if w.get("appropriation") else None,
                        Jsonb(w.get("usage_types") or []),
                    )
                    for w in words
                ],
            )
    return run_id


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("run", type=Path, help="a study output directory containing results.json")
    parser.add_argument("--label", help="shown on the Research page (default: from the run's method)")
    args = parser.parse_args()
    results = json.loads((args.run / "results.json").read_text(encoding="utf-8"))
    ablation = results.get("ablation", {})
    label = args.label or f"{ablation.get('erasure', '?')} erasure · seed {results['method'].get('seed', '?')}"
    run_id = publish(results, label)
    print(f"published {len(results['words'])} words as run {run_id} ({label})")


if __name__ == "__main__":
    main()
