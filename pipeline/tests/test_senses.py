"""Tests for separating register style from word use.

The case that matters: vectors carry a style direction shared by every word
(which register wrote the text) and, for one word, a genuine difference in use
that also correlates with register. Leave-one-word-out erasure must remove the
first and keep the second. Erasing with the word's own occurrences would remove
both — the circularity the leave-one-out design exists to avoid.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from pipeline import senses  # noqa: E402

D = 32


def synthetic(rng: np.random.Generator):
    style = rng.normal(size=D)
    style /= np.linalg.norm(style)
    meaning = rng.normal(size=D)
    meaning -= (meaning @ style) * style  # a different direction from style
    meaning /= np.linalg.norm(meaning)

    vectors, terms, registers = [], [], []
    for w in range(20):
        for _ in range(200):
            register = "state" if rng.random() < 0.4 else "grassroots"
            x = rng.normal(scale=0.5, size=D) + (1.5 if register == "state" else -1.5) * style
            # Word 0 is used differently by the state: a real, word-specific
            # difference in use that happens to line up with register.
            if w == 0 and register == "state":
                x = x + 2.0 * meaning
            vectors.append(x)
            terms.append(f"w{w}")
            registers.append(register)
    return np.array(vectors), np.array(terms), np.array(registers), style, meaning


def separation(x: np.ndarray, registers: np.ndarray, direction: np.ndarray) -> float:
    """Difference between the registers' means along a direction."""
    projected = x @ direction
    return float(projected[registers == "state"].mean() - projected[registers == "grassroots"].mean())


def test_style_is_removed_and_word_specific_use_survives() -> None:
    rng = np.random.default_rng(0)
    x, terms, registers, style, meaning = synthetic(rng)
    centred = senses.centre_per_word(x, terms)
    erased = senses.erase_register(centred, terms, registers)

    other = terms != "w0"
    before_style = separation(centred[other], registers[other], style)
    after_style = separation(erased[other], registers[other], style)
    assert before_style > 2.0, "the fixture has no style signal to remove"
    assert abs(after_style) < 0.3, f"style survived erasure: {after_style:.2f}"

    word = terms == "w0"
    kept = separation(erased[word], registers[word], meaning)
    assert kept > 1.5, f"the word-specific difference in use was erased: {kept:.2f} of 2.0"


def test_erasing_with_the_words_own_occurrences_would_be_circular() -> None:
    """The counterfactual that justifies leave-one-out: a single eraser fitted
    on word 0 alone removes its genuine difference in use along with style."""
    rng = np.random.default_rng(1)
    x, terms, registers, style, meaning = synthetic(rng)
    word = terms == "w0"
    centred = senses.centre_per_word(x, terms)[word]
    # Fit on the word itself: give every occurrence the same "term" so the
    # leave-one-out statistics are the word's own, via a second pseudo-word.
    pseudo_terms = np.where(np.arange(word.sum()) % 2 == 0, "a", "b")
    own = senses.erase_register(centred, pseudo_terms, registers[word])
    assert separation(own, registers[word], meaning) < 1.0, "own-word erasure unexpectedly kept the difference"


def test_register_probe_is_at_chance_after_erasure() -> None:
    rng = np.random.default_rng(2)
    x, terms, registers, _, _ = synthetic(rng)
    centred = senses.centre_per_word(x, terms)
    before = senses.register_probe_accuracy(centred, terms, registers, np.random.default_rng(0))
    after = senses.register_probe_accuracy(senses.erase_register(centred, terms, registers), terms, registers,
                                           np.random.default_rng(0))
    assert before > 0.9, f"probe could not find style before erasure ({before:.2f})"
    assert after < 0.62, f"linear register information survived erasure ({after:.2f})"


if __name__ == "__main__":
    passed = failed = 0
    for name, fn in sorted(globals().items()):
        if not name.startswith("test_") or not callable(fn):
            continue
        try:
            fn()
            print(f"  ok    {name}")
            passed += 1
        except AssertionError as error:
            print(f"  FAIL  {name} — {error}")
            failed += 1

    print(f"\n{'All ' + str(passed) + ' checks passed.' if failed == 0 else f'{failed} of {passed + failed} failed.'}")
    raise SystemExit(0 if failed == 0 else 1)
