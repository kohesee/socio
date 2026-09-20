/**
 * Tests for the dynamic topic model.
 *
 * This code is the reason a test file exists at all. A sign error or a wrong
 * denominator in a multiplicative update does not crash and does not look
 * wrong — it produces a confident topic distribution that is simply not the
 * minimiser of anything, and every downstream figure inherits it. The drift
 * scores, the register contrasts and the KPIs would all still render.
 *
 * So the properties asserted here are the ones that would actually catch that:
 * that the objective never rises, that switching the prior off reproduces the
 * original algorithm exactly, and that the model recovers a topic evolution
 * planted on purpose.
 */

import { factorize } from "@/lib/nlp/topics";
import type { SparseVector } from "@/lib/nlp/tfidf";

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) {
    console.log(`  ok    ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
    failures++;
  }
}

/** Deterministic PRNG, so a failure is reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Build a corpus from known topics.
 *
 * `topics` gives, for each latent topic, the term indices it draws from. Each
 * document picks one topic and puts mass on that topic's terms, so a correct
 * factorisation has a recoverable answer to compare against.
 */
function synthesise(
  topics: number[][],
  vocabSize: number,
  docsPerTopic: number,
  seed: number,
): SparseVector[] {
  const rand = rng(seed);
  const rows: SparseVector[] = [];

  for (let t = 0; t < topics.length; t++) {
    for (let d = 0; d < docsPerTopic; d++) {
      const indices: number[] = [];
      const values: number[] = [];
      for (const term of topics[t]) {
        indices.push(term);
        values.push(0.5 + rand() * 0.5);
      }
      // A little off-topic mass, so the problem is not trivially separable.
      const noise = Math.floor(rand() * vocabSize);
      if (!indices.includes(noise)) {
        indices.push(noise);
        values.push(rand() * 0.15);
      }
      const order = indices.map((v, i) => i).sort((a, b) => indices[a] - indices[b]);
      rows.push({
        indices: order.map((i) => indices[i]),
        values: order.map((i) => values[i]),
      });
    }
  }
  return rows;
}

const VOCAB = Array.from({ length: 24 }, (_, i) => `term${i}`);

console.log("\nDynamic topic model\n");

// ---------------------------------------------------------------------------
// 1. Lambda = 0 must reproduce the original algorithm bit for bit.
//
// The temporal prior was added to an existing, working factorisation. If the
// static path changed at all, every historical figure in the database silently
// stopped being comparable with every new one.
// ---------------------------------------------------------------------------
{
  const rows = synthesise([[0, 1, 2, 3], [8, 9, 10], [16, 17, 18, 19]], VOCAB.length, 12, 7);

  const a = factorize(rows, VOCAB, { k: 3, seed: 5 });
  const b = factorize(rows, VOCAB, {
    k: 3,
    seed: 5,
    previousH: a.h,
    previousTerms: VOCAB,
    evolutionRate: 0, // explicitly off
  });

  let identical = a.h.length === b.h.length;
  for (let i = 0; identical && i < a.h.length; i++) {
    if (a.h[i] !== b.h[i]) identical = false;
  }
  check("evolutionRate 0 leaves the static fit byte-identical", identical);
  check(
    "a static fit reports objective === error",
    Math.abs(a.objective - a.error) < 1e-12,
    `error ${a.error.toFixed(4)}`,
  );
  check("a static fit continues nothing", a.continued.every((c) => !c));
}

// ---------------------------------------------------------------------------
// 2. The objective must never increase.
//
// This is the guarantee the multiplicative update is chosen for. If the added
// penalty terms were placed on the wrong side of the quotient the fit would
// still converge to something, and nothing else here would notice.
// ---------------------------------------------------------------------------
{
  const rows = synthesise([[0, 1, 2], [8, 9, 10], [16, 17, 18]], VOCAB.length, 10, 11);
  const base = factorize(rows, VOCAB, { k: 3, seed: 3 });

  const later = synthesise([[0, 1, 2, 4], [8, 9, 11], [16, 17, 20]], VOCAB.length, 10, 13);

  for (const lambda of [0.05, 0.5, 5]) {
    // Step the iteration budget up and confirm the objective is monotone.
    let previous = Number.POSITIVE_INFINITY;
    let monotone = true;
    const trace: number[] = [];

    for (const iterations of [10, 20, 40, 80, 160]) {
      const model = factorize(later, VOCAB, {
        k: 3,
        seed: 3,
        maxIterations: iterations,
        tolerance: 0, // never stop early; we want the whole curve
        previousH: base.h,
        previousTerms: VOCAB,
        evolutionRate: lambda,
      });
      trace.push(model.objective);
      // Allow a hair of floating-point slack.
      if (model.objective > previous + 1e-9) monotone = false;
      previous = model.objective;
    }

    check(
      `objective non-increasing at lambda=${lambda}`,
      monotone,
      trace.map((v) => v.toFixed(4)).join(" -> "),
    );
  }
}

// ---------------------------------------------------------------------------
// 3. A larger lambda must hold topics closer to their past.
//
// This is the knob the whole design rests on: if it does not actually control
// how far topics may travel, then calling the prior "tunable" is false and the
// objection it answers stands.
// ---------------------------------------------------------------------------
{
  const first = synthesise([[0, 1, 2], [8, 9, 10]], VOCAB.length, 12, 21);
  const base = factorize(first, VOCAB, { k: 2, seed: 9 });

  // The second window moves both topics onto partly new vocabulary.
  const second = synthesise([[0, 1, 5, 6], [8, 12, 13]], VOCAB.length, 12, 23);

  function driftFromPrior(lambda: number): number {
    const model = factorize(second, VOCAB, {
      k: 2,
      seed: 9,
      previousH: base.h,
      previousTerms: VOCAB,
      evolutionRate: lambda,
    });
    let sum = 0;
    for (let i = 0; i < model.h.length; i++) {
      const d = model.h[i] - base.h[i];
      sum += d * d;
    }
    return Math.sqrt(sum);
  }

  const loose = driftFromPrior(0.01);
  const tight = driftFromPrior(20);

  check(
    "a stronger prior keeps topics nearer their previous shape",
    tight < loose,
    `lambda 20 moved ${tight.toFixed(4)} vs lambda 0.01 moved ${loose.toFixed(4)}`,
  );
}

// ---------------------------------------------------------------------------
// 4. Topic identity must survive without post-hoc matching.
//
// The point of a dynamic model over independent fits. Row i at time t should be
// the successor of row i at time t-1, so the leading terms of a topic that only
// drifted slightly should still be its own.
// ---------------------------------------------------------------------------
{
  const first = synthesise([[0, 1, 2, 3], [8, 9, 10, 11], [16, 17, 18, 19]], VOCAB.length, 14, 31);
  const base = factorize(first, VOCAB, { k: 3, seed: 17 });

  // Topic 0 gains one term, the others are unchanged.
  const second = synthesise([[0, 1, 2, 3, 4], [8, 9, 10, 11], [16, 17, 18, 19]], VOCAB.length, 14, 33);
  const dynamic = factorize(second, VOCAB, {
    k: 3,
    seed: 17,
    previousH: base.h,
    previousTerms: VOCAB,
    evolutionRate: 0.5,
  });

  const leadingTerm = (h: Float64Array, topic: number, nTerms: number) => {
    let best = 0;
    for (let j = 1; j < nTerms; j++) {
      if (h[topic * nTerms + j] > h[topic * nTerms + best]) best = j;
    }
    return best;
  };

  let stable = 0;
  for (let t = 0; t < 3; t++) {
    const before = leadingTerm(base.h, t, VOCAB.length);
    const after = leadingTerm(dynamic.h, t, VOCAB.length);
    // The leading term should stay inside the same planted topic's term block.
    if (Math.floor(before / 8) === Math.floor(after / 8)) stable++;
  }

  check(
    "topic rows keep their identity across a window",
    stable === 3,
    `${stable}/3 rows stayed in their own vocabulary block`,
  );
  check(
    "continued rows are reported",
    dynamic.continued.filter(Boolean).length === 3,
    `${dynamic.continued.filter(Boolean).length}/3 anchored`,
  );
}

// ---------------------------------------------------------------------------
// 5. A freed row must be able to host a genuinely new topic.
//
// Topic birth. Without this the model can only deform what it started with.
// ---------------------------------------------------------------------------
{
  const first = synthesise([[0, 1, 2], [8, 9, 10]], VOCAB.length, 12, 41);
  const base = factorize(first, VOCAB, { k: 2, seed: 23 });

  const second = synthesise([[0, 1, 2], [8, 9, 10], [20, 21, 22]], VOCAB.length, 12, 43);
  const model = factorize(second, VOCAB, {
    k: 3,
    seed: 23,
    previousH: base.h,
    previousTerms: VOCAB,
    evolutionRate: 0.5,
    freeRows: [false, false, true],
  });

  check(
    "an unanchored row is not reported as continued",
    model.continued[2] === false && model.continued[0] === true,
    `continued = [${model.continued.join(", ")}]`,
  );

  // The free row should have picked up the new vocabulary block.
  let mass = 0;
  for (const term of [20, 21, 22]) mass += model.h[2 * VOCAB.length + term];
  let total = 0;
  for (let j = 0; j < VOCAB.length; j++) total += model.h[2 * VOCAB.length + j];

  check(
    "a freed row forms the new topic",
    total > 0 && mass / total > 0.5,
    `${((mass / total) * 100).toFixed(0)}% of its mass on the new terms`,
  );
}

// ---------------------------------------------------------------------------
// 6. Vocabulary that changes between windows must be handled.
//
// Real windows do not share a term list. A term that only appears later has no
// prior evidence and must start from zero rather than reading a neighbouring
// term's weight, which is what an unprojected prior would do.
// ---------------------------------------------------------------------------
{
  const oldVocab = ["water", "supply", "tanker", "pipeline"];
  const newVocab = ["supply", "water", "gateway", "portal", "tanker"]; // reordered + new

  const rows: SparseVector[] = [
    { indices: [0, 1], values: [0.9, 0.8] },
    { indices: [2, 3], values: [0.7, 0.6] },
  ];
  const base = factorize(rows, oldVocab, { k: 2, seed: 4 });

  const laterRows: SparseVector[] = [
    { indices: [0, 1], values: [0.9, 0.8] },
    { indices: [2, 3], values: [0.7, 0.6] },
  ];
  const model = factorize(laterRows, newVocab, {
    k: 2,
    seed: 4,
    previousH: base.h,
    previousTerms: oldVocab,
    evolutionRate: 1,
  });

  check(
    "a reordered, extended vocabulary does not throw",
    model.h.length === 2 * newVocab.length,
    `H is ${model.k} x ${newVocab.length}`,
  );
  check(
    "the fit stays finite with a projected prior",
    Array.from(model.h).every((v) => Number.isFinite(v) && v >= 0),
  );
}

console.log(
  `\n${failures === 0 ? `All ${checks} checks passed.` : `${failures} of ${checks} checks failed.`}\n`,
);
process.exit(failures === 0 ? 0 : 1);
