/**
 * Dynamic topic modelling by windowed NMF with cross-window topic matching.
 *
 * Non-negative matrix factorisation decomposes the TF-IDF document-term matrix
 * V (docs × terms) into W (docs × k) and H (k × terms), so that V ≈ W·H. Row j
 * of H is topic j as a distribution over vocabulary; row i of W is document i as
 * a mixture of topics. Non-negativity is what makes the output readable: topics
 * come out as things words are *added to*, never subtracted from, so a topic is
 * always a list of words that genuinely belong together.
 *
 * NMF rather than LDA. LDA is the more common choice and is generative, which
 * is a real advantage, but its Gibbs sampler is slow to converge on the short,
 * noisy documents that dominate this corpus, and it is stochastic between runs
 * in a way that makes topic identity unstable. NMF on TF-IDF is deterministic
 * given a seed, converges in a few hundred multiplicative updates, and handles
 * short text better.
 *
 * "Dynamic" comes from the second half: the corpus is cut into time windows,
 * each window is factorised independently, and topics are then matched between
 * consecutive windows by the similarity of their term distributions. A topic
 * that matches carries its identity forward and accumulates a history; one that
 * matches nothing is newly born; one that nothing in the next window matches has
 * died. Blei & Lafferty's Dynamic Topic Model chains the priors instead, which
 * is more principled and assumes topics evolve smoothly — an assumption that is
 * wrong for this corpus, where the interesting events are precisely the abrupt
 * appearances of vocabulary that did not exist the week before.
 */

import type { SparseVector } from "./tfidf";
import { createRandom } from "./linalg";

/**
 * Composite-key separator.
 *
 * U+0000 cannot occur in extracted text, so a key built by joining parts with
 * it can never collide with a key whose parts happen to contain the separator.
 * Written as an escape rather than a literal byte, which would be invisible in
 * review.
 */
const KEY_SEPARATOR = "\u0000";

export interface TopicModel {
  /** Number of latent topics. */
  k: number;
  /** Vocabulary, index-aligned to the columns of H. */
  terms: string[];
  /** Topic-term weights, k × |terms|, row-major. */
  h: Float64Array;
  /** Document-topic weights, |docs| × k, row-major. */
  w: Float64Array;
  documentCount: number;
  /** Frobenius reconstruction error at the final iteration. */
  error: number;
  /**
   * The quantity the updates actually minimise: reconstruction error plus the
   * temporal penalty. Equal to `error` when the fit is static, and the value
   * convergence is tested against, because testing convergence on only half of
   * a two-term objective can stop while the other half is still falling.
   */
  objective: number;
  iterations: number;
  /**
   * Which topic rows continue a topic from the previous window.
   *
   * With a temporal prior, row i of `h` IS the successor of row i of the prior:
   * identity is a property of the model rather than something reconstructed
   * afterwards by comparing outputs. A false entry marks a row that was
   * initialised fresh and is therefore a candidate new topic.
   */
  continued: boolean[];
}

export interface NmfOptions {
  /** Latent topic count. Default 12. */
  k?: number;
  /** Maximum multiplicative updates. Default 200. */
  maxIterations?: number;
  /** Stop when relative error improvement falls below this. Default 1e-4. */
  tolerance?: number;
  /** PRNG seed for initialisation. Default 42. */
  seed?: number;

  /**
   * The previous window's topic-term matrix. Supplying it makes the fit
   * dynamic — this becomes one time slice of a dynamic topic model rather than
   * an independent snapshot that happens to be near it in time.
   */
  previousH?: Float64Array;
  /** Vocabulary `previousH` is indexed by. Required alongside it. */
  previousTerms?: string[];
  /**
   * Lambda: how strongly a topic is held to its own past.
   *
   * The counterpart of 1/sigma^2 in Blei & Lafferty's state-space DTM. 0
   * recovers an independent Lee & Seung fit exactly; large values pin topics
   * nearly still. This being a parameter is the answer to the objection that a
   * smooth-evolution prior cannot represent abrupt vocabulary shifts — the
   * prior's strength is chosen, not assumed.
   */
  evolutionRate?: number;
  /**
   * Rows that must not be anchored to the previous window.
   *
   * Topic birth needs this. If every row is tied to a predecessor then the
   * model can only ever deform the topics it started with, and a genuinely new
   * subject has nowhere to form. Freeing the rows left behind by retired topics
   * is what lets the topic set turn over.
   */
  freeRows?: boolean[];
}

/** Guards against division by zero in the multiplicative updates. */
const EPSILON = 1e-10;

/**
 * Factorise a sparse TF-IDF matrix by Lee & Seung multiplicative updates.
 *
 * The update rules are
 *   H ← H ⊙ (Wᵀ·V) ⊘ (Wᵀ·W·H + ε)
 *   W ← W ⊙ (V·Hᵀ) ⊘ (W·H·Hᵀ + ε)
 * which are guaranteed non-increasing in the Frobenius objective and preserve
 * non-negativity without needing a projection step.
 *
 * Every product is ordered to avoid materialising the dense docs × terms
 * reconstruction: Wᵀ·W and H·Hᵀ are both k × k, so the large dimension is only
 * ever touched through the sparse rows of V.
 */
export function factorize(
  rows: SparseVector[],
  terms: string[],
  options: NmfOptions = {},
): TopicModel {
  const {
    k = 12,
    maxIterations = 200,
    tolerance = 1e-4,
    seed = 42,
    previousH,
    previousTerms,
    evolutionRate = 0,
    freeRows,
  } = options;

  const nDocs = rows.length;
  const nTerms = terms.length;

  if (nDocs === 0 || nTerms === 0) {
    return {
      k, terms, h: new Float64Array(0), w: new Float64Array(0),
      documentCount: 0, error: 0, objective: 0, iterations: 0,
      continued: new Array(k).fill(false),
    };
  }

  // A corpus smaller than the requested topic count cannot support it.
  const rank = Math.min(k, nDocs, nTerms);

  const rand = createRandom(seed);

  // Initialise uniformly in (0, 1], scaled so W·H starts near the magnitude of
  // V. Starting far from the data wastes the first several dozen iterations.
  let totalMass = 0;
  let nnz = 0;
  for (const row of rows) {
    for (const v of row.values) {
      totalMass += v;
      nnz++;
    }
  }
  const scale = nnz > 0 ? Math.sqrt(totalMass / nnz / rank) : 1;

  const w = new Float64Array(nDocs * rank);
  for (let i = 0; i < w.length; i++) w[i] = (rand() + 0.1) * scale;

  const h = new Float64Array(rank * nTerms);
  for (let i = 0; i < h.length; i++) h[i] = (rand() + 0.1) * scale;

  // ---- Temporal prior -------------------------------------------------------
  //
  // This is what makes the factorisation dynamic. The previous window's topics
  // are projected onto this window's vocabulary and become both the starting
  // point and a pull in the objective:
  //
  //     min ‖V − W·H‖²_F + λ‖H − H_prev‖²_F
  //
  // Two consequences, and the second is the one that matters. The obvious one
  // is that topics evolve smoothly rather than being refitted from scratch.
  // The deeper one is that topic identity stops being a guess: row i of H
  // continues row i of H_prev by construction, so nothing downstream has to
  // reconstruct which new topic corresponds to which old one by comparing
  // outputs after the fact.
  //
  // Vocabulary differs between windows, so the projection is explicit: a term
  // both windows share keeps its weight, a term new to this window starts at
  // zero because there is no prior evidence about it, and a term that has
  // dropped out is discarded with the column it lived in.
  const prior = new Float64Array(rank * nTerms);
  const continued = new Array<boolean>(rank).fill(false);
  const rowLambda = new Float64Array(rank);

  if (previousH && previousTerms && evolutionRate > 0 && previousTerms.length > 0) {
    const previousIndex = new Map(previousTerms.map((t, i) => [t, i]));
    const previousRank = previousH.length / previousTerms.length;

    for (let topic = 0; topic < rank; topic++) {
      // A row explicitly freed, or beyond what the previous model had, is left
      // unanchored so a new topic can form in it.
      if (topic >= previousRank || freeRows?.[topic]) continue;

      const priorOffset = topic * nTerms;
      const sourceOffset = topic * previousTerms.length;
      let carried = 0;

      for (let j = 0; j < nTerms; j++) {
        const sourceColumn = previousIndex.get(terms[j]);
        if (sourceColumn === undefined) continue;
        const value = previousH[sourceOffset + sourceColumn];
        prior[priorOffset + j] = value;
        carried += value;
      }

      // A topic whose vocabulary has vanished entirely cannot be continued —
      // anchoring to an all-zero prior would drag the row to zero and waste the
      // slot rather than preserving anything.
      if (carried <= 0) continue;

      continued[topic] = true;
      rowLambda[topic] = evolutionRate;

      // Start from the prior rather than from noise. Random initialisation
      // would make the first iterations undo the continuity the penalty is
      // there to maintain.
      for (let j = 0; j < nTerms; j++) {
        h[priorOffset + j] = prior[priorOffset + j] + (rand() * 0.05 + 0.01) * scale;
      }
    }
  }

  let previousObjective = Number.POSITIVE_INFINITY;
  let error = Number.POSITIVE_INFINITY;
  let objective = Number.POSITIVE_INFINITY;
  let iteration = 0;

  // Scratch buffers, reused across iterations.
  const wtv = new Float64Array(rank * nTerms);
  const gram = new Float64Array(rank * rank);
  const denomH = new Float64Array(rank * nTerms);
  const vht = new Float64Array(nDocs * rank);
  const hht = new Float64Array(rank * rank);
  const denomW = new Float64Array(nDocs * rank);

  for (; iteration < maxIterations; iteration++) {
    // ---- H update -----------------------------------------------------------
    // numerator = Wᵀ·V, walked through V's sparse entries.
    wtv.fill(0);
    for (let d = 0; d < nDocs; d++) {
      const row = rows[d];
      const wOff = d * rank;
      for (let e = 0; e < row.indices.length; e++) {
        const col = row.indices[e];
        const val = row.values[e];
        for (let t = 0; t < rank; t++) {
          wtv[t * nTerms + col] += w[wOff + t] * val;
        }
      }
    }

    // gram = Wᵀ·W  (rank × rank)
    gram.fill(0);
    for (let d = 0; d < nDocs; d++) {
      const off = d * rank;
      for (let a = 0; a < rank; a++) {
        const wa = w[off + a];
        if (wa === 0) continue;
        for (let b = a; b < rank; b++) {
          gram[a * rank + b] += wa * w[off + b];
        }
      }
    }
    // Mirror the upper triangle.
    for (let a = 0; a < rank; a++) {
      for (let b = a + 1; b < rank; b++) gram[b * rank + a] = gram[a * rank + b];
    }

    // denominator = (Wᵀ·W)·H
    denomH.fill(0);
    for (let a = 0; a < rank; a++) {
      for (let b = 0; b < rank; b++) {
        const g = gram[a * rank + b];
        if (g === 0) continue;
        const hOff = b * nTerms;
        const dOff = a * nTerms;
        for (let j = 0; j < nTerms; j++) denomH[dOff + j] += g * h[hOff + j];
      }
    }

    // Multiplicative update with the temporal penalty folded in.
    //
    // The gradient of ‖V − WH‖² + λ‖H − H_prev‖² with respect to H is
    //   2(WᵀWH − WᵀV) + 2λ(H − H_prev)
    // and the standard majorisation splits it into the negative part, which
    // becomes the numerator, and the positive part, which becomes the
    // denominator:
    //   H ← H ⊙ (WᵀV + λ·H_prev) ⊘ (WᵀWH + λ·H)
    //
    // Both added terms are non-negative, so non-negativity still holds without
    // a projection step, and at λ = 0 this is exactly Lee & Seung — which the
    // tests assert rather than assume.
    for (let topic = 0; topic < rank; topic++) {
      const lambda = rowLambda[topic];
      const offset = topic * nTerms;

      if (lambda === 0) {
        for (let j = offset; j < offset + nTerms; j++) {
          h[j] *= wtv[j] / (denomH[j] + EPSILON);
        }
      } else {
        for (let j = offset; j < offset + nTerms; j++) {
          h[j] *= (wtv[j] + lambda * prior[j]) / (denomH[j] + lambda * h[j] + EPSILON);
        }
      }
    }

    // ---- W update -----------------------------------------------------------
    // numerator = V·Hᵀ
    vht.fill(0);
    for (let d = 0; d < nDocs; d++) {
      const row = rows[d];
      const outOff = d * rank;
      for (let e = 0; e < row.indices.length; e++) {
        const col = row.indices[e];
        const val = row.values[e];
        for (let t = 0; t < rank; t++) {
          vht[outOff + t] += val * h[t * nTerms + col];
        }
      }
    }

    // hht = H·Hᵀ  (rank × rank)
    hht.fill(0);
    for (let a = 0; a < rank; a++) {
      const aOff = a * nTerms;
      for (let b = a; b < rank; b++) {
        const bOff = b * nTerms;
        let sum = 0;
        for (let j = 0; j < nTerms; j++) sum += h[aOff + j] * h[bOff + j];
        hht[a * rank + b] = sum;
        hht[b * rank + a] = sum;
      }
    }

    // denominator = W·(H·Hᵀ)
    denomW.fill(0);
    for (let d = 0; d < nDocs; d++) {
      const wOff = d * rank;
      for (let a = 0; a < rank; a++) {
        let sum = 0;
        for (let b = 0; b < rank; b++) sum += w[wOff + b] * hht[b * rank + a];
        denomW[wOff + a] = sum;
      }
    }

    for (let i = 0; i < w.length; i++) {
      w[i] *= vht[i] / (denomW[i] + EPSILON);
    }

    // ---- Convergence --------------------------------------------------------
    // ‖V − W·H‖²_F expanded as ‖V‖² − 2·tr(Hᵀ·Wᵀ·V) + tr(Hᵀ·Wᵀ·W·H), so the
    // dense reconstruction is never formed.
    if (iteration % 10 === 0 || iteration === maxIterations - 1) {
      let vNormSq = 0;
      for (const row of rows) for (const v of row.values) vNormSq += v * v;

      let crossTerm = 0;
      for (let i = 0; i < h.length; i++) crossTerm += h[i] * wtv[i];

      let quadTerm = 0;
      for (let i = 0; i < h.length; i++) quadTerm += h[i] * denomH[i];

      error = Math.sqrt(Math.max(0, vNormSq - 2 * crossTerm + quadTerm));

      // The penalty, λ‖H − H_prev‖², summed only over anchored rows.
      let penalty = 0;
      for (let topic = 0; topic < rank; topic++) {
        const lambda = rowLambda[topic];
        if (lambda === 0) continue;
        const offset = topic * nTerms;
        for (let j = offset; j < offset + nTerms; j++) {
          const delta = h[j] - prior[j];
          penalty += lambda * delta * delta;
        }
      }

      // Convergence is tested on the full objective, not the reconstruction
      // alone. Watching only half of a two-term objective can call it converged
      // while the other half is still moving.
      objective = Math.sqrt(error * error + penalty);

      const improvement = (previousObjective - objective) / (previousObjective || 1);
      if (Number.isFinite(improvement) && improvement >= 0 && improvement < tolerance) {
        iteration++;
        break;
      }
      previousObjective = objective;
    }
  }

  return {
    k: rank,
    terms,
    h,
    w,
    documentCount: nDocs,
    error,
    objective,
    iterations: iteration,
    continued: continued.slice(0, rank),
  };
}

export interface TopicDescriptor {
  /** Index of this topic within the model. */
  index: number;
  /** Highest-weighted terms, descending. */
  topTerms: Array<{ term: string; weight: number }>;
  /** Short label built from the leading terms. Advisory, not authoritative. */
  label: string;
  /** Share of total document-topic mass this topic holds. */
  mass: number;
  /** NPMI coherence, when co-occurrence statistics were supplied. */
  coherence?: number;
}

/** Extract human-readable descriptors from a fitted model. */
export function describeTopics(
  model: TopicModel,
  topN = 12,
): TopicDescriptor[] {
  const { k, terms, h, w, documentCount } = model;
  const nTerms = terms.length;

  // Total document mass per topic, for ranking topics by prominence.
  const masses = new Float64Array(k);
  let totalMass = 0;
  for (let d = 0; d < documentCount; d++) {
    for (let t = 0; t < k; t++) {
      masses[t] += w[d * k + t];
      totalMass += w[d * k + t];
    }
  }

  const descriptors: TopicDescriptor[] = [];

  for (let t = 0; t < k; t++) {
    const offset = t * nTerms;

    // Partial selection of the top N rather than a full sort of the vocabulary.
    const candidates: Array<{ term: string; weight: number }> = [];
    for (let j = 0; j < nTerms; j++) {
      const weight = h[offset + j];
      if (weight <= 0) continue;
      candidates.push({ term: terms[j], weight });
    }
    candidates.sort((a, b) => b.weight - a.weight);
    const topTerms = candidates.slice(0, topN);

    descriptors.push({
      index: t,
      topTerms,
      label: buildLabel(topTerms),
      mass: totalMass > 0 ? masses[t] / totalMass : 0,
    });
  }

  return disambiguateLabels(descriptors);
}

/**
 * Make every label in a model distinct.
 *
 * Two NMF topics can genuinely share their three leading terms while differing
 * further down their distributions — near-duplicate topics are a normal outcome
 * when `k` is set higher than the corpus supports. Since the label carries topic
 * identity across time windows, colliding labels would merge two distinct
 * topics into one row and make both timelines wrong.
 *
 * Collisions are resolved by extending the label with the highest-weighted term
 * not already in it, which keeps the label descriptive rather than appending a
 * meaningless counter.
 */
/**
 * Turn the Python model's topic-term distributions into labelled descriptors.
 *
 * The factorisation itself moved to scikit-learn, but naming a topic did not.
 * A label is a presentation decision — which two terms read as a subject, and
 * how to tell two topics apart when their leading terms collide — and it needs
 * the whole set at once to disambiguate, so it stays next to the rest of the
 * presentation logic rather than crossing the process boundary.
 */
export function labelTopics(
  topics: Array<{
    index: number;
    topTerms: Array<{ term: string; weight: number }>;
    mass: number;
  }>,
): TopicDescriptor[] {
  return disambiguateLabels(
    topics.map((topic) => ({
      index: topic.index,
      topTerms: topic.topTerms,
      label: buildLabel(topic.topTerms),
      mass: topic.mass,
    })),
  );
}

function disambiguateLabels(descriptors: TopicDescriptor[]): TopicDescriptor[] {
  const seen = new Set<string>();

  return descriptors.map((descriptor) => {
    if (!seen.has(descriptor.label)) {
      seen.add(descriptor.label);
      return descriptor;
    }

    const used = new Set(descriptor.label.toLowerCase().split(/\s+/));
    for (const { term } of descriptor.topTerms) {
      if (used.has(term)) continue;
      const candidate = `${descriptor.label}, ${term}`;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        return { ...descriptor, label: candidate };
      }
      used.add(term);
    }

    // Every top term was already spoken for — the two topics are effectively
    // identical. Fall back to the topic index, which is at least stable within
    // a model even though it does not describe anything.
    const fallback = `${descriptor.label} (${descriptor.index})`;
    seen.add(fallback);
    return { ...descriptor, label: fallback };
  });
}

/**
 * Compose a readable topic name from its leading terms.
 *
 * Previously this joined the top three terms with middots, producing names like
 * "connection · commissioned · storage". That is faithful to the model and
 * unreadable as a name — the reference mockup for this project labels its
 * topics "Economy", "Identity", "Local Slang", and a reader scanning a table
 * needs something of that shape to hold onto.
 *
 * The mockup's labels were written by a human. This cannot invent one, so it
 * takes the most defensible readable thing available: the highest-weight term,
 * plus the next term only when that term adds information rather than repeating
 * the first. Since topics are fitted on vocabulary both registers share, the
 * leading term is reliably a subject noun — "water", "road", "portal" — which
 * is exactly the handle a name needs to be.
 *
 * The remaining terms are not discarded. They stay in `topTerms` and the UI
 * shows them beside the name as context, which keeps the same split the rest of
 * the platform uses: a short readable claim, with the evidence next to it.
 */
function buildLabel(topTerms: Array<{ term: string; weight: number }>): string {
  if (topTerms.length === 0) return "(empty topic)";

  const primary = topTerms[0].term;
  const secondary = topTerms.slice(1).find((t) => addsInformation(primary, t.term));

  const name = secondary ? `${primary} ${secondary.term}` : primary;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Does `candidate` say something `primary` does not?
 *
 * Rejects repetition — a term containing the other, or differing only by a
 * plural — so a name does not come out as "Water water supply".
 */
function addsInformation(primary: string, candidate: string): boolean {
  if (candidate.includes(primary) || primary.includes(candidate)) return false;
  if (candidate.replace(/s$/, "") === primary.replace(/s$/, "")) return false;
  // Bigrams already carry two words; pairing two of them reads badly.
  if (primary.includes(" ") && candidate.includes(" ")) return false;
  return true;
}

/**
 * NPMI topic coherence (Bouma, 2009; Lau et al., 2014).
 *
 * Measures whether a topic's top words actually co-occur in the corpus, which
 * correlates well with whether a human reads the topic as meaningful. Values
 * approach +1 for tightly co-occurring word sets and fall towards 0 (or below)
 * for topics that are statistical artefacts.
 *
 * `documentSets` is one Set of terms per document — presence, not counts, since
 * NPMI here is over document co-occurrence.
 */
export function topicCoherence(
  topTerms: string[],
  documentSets: Array<Set<string>>,
  topM = 10,
): number {
  const words = topTerms.slice(0, topM);
  if (words.length < 2) return 0;

  const n = documentSets.length;
  if (n === 0) return 0;

  const docFreq = new Map<string, number>();
  for (const word of words) docFreq.set(word, 0);

  const pairFreq = new Map<string, number>();

  for (const docSet of documentSets) {
    const present = words.filter((w) => docSet.has(w));
    for (const word of present) docFreq.set(word, docFreq.get(word)! + 1);
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const key = `${present[i]}${KEY_SEPARATOR}${present[j]}`;
        pairFreq.set(key, (pairFreq.get(key) ?? 0) + 1);
      }
    }
  }

  let sum = 0;
  let pairs = 0;

  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      const a = words[i];
      const b = words[j];
      const pa = docFreq.get(a)! / n;
      const pb = docFreq.get(b)! / n;
      const joint = (pairFreq.get(`${a}${KEY_SEPARATOR}${b}`) ?? 0) / n;

      pairs++;

      // A pair that never co-occurs is maximally incoherent, which is -1 in the
      // NPMI normalisation. Treating it as 0 would flatter junk topics.
      if (joint === 0) {
        sum += -1;
        continue;
      }
      if (pa === 0 || pb === 0) continue;

      const pmi = Math.log(joint / (pa * pb));
      const npmi = pmi / -Math.log(joint);
      sum += npmi;
    }
  }

  return pairs > 0 ? sum / pairs : 0;
}

export interface TopicMatch {
  /** Index in the current window's model. */
  currentIndex: number;
  /** Index in the previous window's model, or null when newly born. */
  previousIndex: number | null;
  similarity: number;
}

/**
 * Match this window's topics against the previous window's.
 *
 * Greedy highest-similarity-first assignment on cosine between topic-term
 * vectors. The optimal assignment would be Hungarian, but greedy differs from
 * it only when two topics are near-equally similar to the same predecessor —
 * and in that case the topics have effectively merged, so which one inherits
 * the identity is not a meaningful distinction.
 *
 * Below `threshold` a topic is treated as newly born rather than forced onto
 * the least-bad predecessor. Getting this wrong in the permissive direction is
 * what makes a dynamic topic model claim a long stable history for a topic that
 * actually appeared last Tuesday.
 */
export function matchTopics(
  current: TopicModel,
  previous: TopicModel,
  threshold = 0.25,
): TopicMatch[] {
  // Topic vectors live in different vocabularies between windows, so compare
  // over the union, treating an absent term as weight zero.
  const previousIndex = new Map(previous.terms.map((t, i) => [t, i]));

  const candidates: Array<{ current: number; previous: number; similarity: number }> = [];

  for (let c = 0; c < current.k; c++) {
    const cOff = c * current.terms.length;

    let cNorm = 0;
    for (let j = 0; j < current.terms.length; j++) cNorm += current.h[cOff + j] ** 2;
    cNorm = Math.sqrt(cNorm);
    if (cNorm === 0) continue;

    for (let p = 0; p < previous.k; p++) {
      const pOff = p * previous.terms.length;

      let dot = 0;
      for (let j = 0; j < current.terms.length; j++) {
        const pj = previousIndex.get(current.terms[j]);
        if (pj === undefined) continue;
        dot += current.h[cOff + j] * previous.h[pOff + pj];
      }

      let pNorm = 0;
      for (let j = 0; j < previous.terms.length; j++) pNorm += previous.h[pOff + j] ** 2;
      pNorm = Math.sqrt(pNorm);
      if (pNorm === 0) continue;

      candidates.push({ current: c, previous: p, similarity: dot / (cNorm * pNorm) });
    }
  }

  candidates.sort((a, b) => b.similarity - a.similarity);

  const usedCurrent = new Set<number>();
  const usedPrevious = new Set<number>();
  const matches: TopicMatch[] = [];

  for (const candidate of candidates) {
    if (candidate.similarity < threshold) break;
    if (usedCurrent.has(candidate.current) || usedPrevious.has(candidate.previous)) continue;

    usedCurrent.add(candidate.current);
    usedPrevious.add(candidate.previous);
    matches.push({
      currentIndex: candidate.current,
      previousIndex: candidate.previous,
      similarity: candidate.similarity,
    });
  }

  // Everything left over in the current window is a new topic.
  for (let c = 0; c < current.k; c++) {
    if (!usedCurrent.has(c)) {
      matches.push({ currentIndex: c, previousIndex: null, similarity: 0 });
    }
  }

  return matches.sort((a, b) => a.currentIndex - b.currentIndex);
}

/**
 * Match freshly fitted topics against topics already stored in the database.
 *
 * `matchTopics` above compares two in-memory models, which requires refitting
 * the previous window. This compares against the persisted topic-term
 * distributions instead, which is both cheaper and more correct for carrying
 * identity forward: a topic's stored distribution is the one every historical
 * timeline row was written against, so matching to it keeps a topic's history
 * attached to the thing that history describes.
 *
 * Similarity is cosine over the union of the two term lists, treating an absent
 * term as weight zero. Stored distributions are truncated to their top terms,
 * so this is a comparison of the parts of each topic that actually characterise
 * it — which is what a human comparing two topics would do as well.
 */
export function matchToStoredTopics(
  current: TopicDescriptor[],
  stored: Array<{ id: string; topTerms: Array<{ term: string; weight: number }> }>,
  threshold = 0.3,
): Map<number, string> {
  const candidates: Array<{ currentIndex: number; storedId: string; similarity: number }> = [];

  for (const descriptor of current) {
    const currentWeights = new Map(descriptor.topTerms.map((t) => [t.term, t.weight]));
    const currentNorm = Math.sqrt(
      descriptor.topTerms.reduce((sum, t) => sum + t.weight * t.weight, 0),
    );
    if (currentNorm === 0) continue;

    for (const candidate of stored) {
      const storedNorm = Math.sqrt(
        candidate.topTerms.reduce((sum, t) => sum + t.weight * t.weight, 0),
      );
      if (storedNorm === 0) continue;

      let dot = 0;
      for (const { term, weight } of candidate.topTerms) {
        const currentWeight = currentWeights.get(term);
        if (currentWeight !== undefined) dot += currentWeight * weight;
      }

      candidates.push({
        currentIndex: descriptor.index,
        storedId: candidate.id,
        similarity: dot / (currentNorm * storedNorm),
      });
    }
  }

  candidates.sort((a, b) => b.similarity - a.similarity);

  const assignments = new Map<number, string>();
  const usedStored = new Set<string>();

  for (const candidate of candidates) {
    if (candidate.similarity < threshold) break;
    if (assignments.has(candidate.currentIndex) || usedStored.has(candidate.storedId)) continue;

    assignments.set(candidate.currentIndex, candidate.storedId);
    usedStored.add(candidate.storedId);
  }

  return assignments;
}

/** The dominant topic of a document, with its share of that document's mass. */
export function assignDocument(
  model: TopicModel,
  documentIndex: number,
): { topicIndex: number; confidence: number } {
  const { k, w } = model;
  const offset = documentIndex * k;

  let best = 0;
  let bestValue = -Infinity;
  let total = 0;

  for (let t = 0; t < k; t++) {
    const value = w[offset + t];
    total += value;
    if (value > bestValue) {
      bestValue = value;
      best = t;
    }
  }

  return {
    topicIndex: best,
    // Share, not probability — W is not normalised — but it is the right shape
    // for "how much of this document is this topic".
    confidence: total > 0 ? bestValue / total : 0,
  };
}
