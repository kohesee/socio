/**
 * Diachronic word embeddings.
 *
 * Implements the PPMI–SVD construction from Levy & Goldberg (2014) together
 * with the across-time alignment from Hamilton, Leskovec & Jurafsky (2016),
 * "Diachronic Word Embeddings Reveal Statistical Laws of Semantic Change".
 *
 * The method, end to end:
 *
 *   1. Slice the corpus into time windows.
 *   2. In each window, count how often each word appears near each other word.
 *   3. Reweight those counts as positive pointwise mutual information, so that
 *      "appears near" means "appears near more than chance would predict".
 *   4. Reduce each window's PPMI matrix to a low-dimensional space by truncated
 *      SVD. This is that window's embedding.
 *   5. Rotate each window's space onto the previous one by orthogonal
 *      Procrustes, using the words common to both as anchors.
 *   6. A word's semantic drift is then the cosine distance between its vector
 *      in one window and its vector in the next.
 *
 * Step 5 is what makes the whole thing work. Each SVD picks its axes freely, so
 * un-aligned windows would report enormous "drift" for every word, caused
 * entirely by the decomposition rather than by anything anyone said.
 *
 * Why this and not a transformer: it needs no pretrained model, no GPU and no
 * network; it is deterministic given a seed; and every number it produces can
 * be traced back to specific co-occurrence counts a researcher can go and read.
 * For a corpus of this size that traceability is worth more than the accuracy a
 * contextual model would add.
 */

import {
  type Matrix,
  createMatrix,
  cosineDistance,
  getRow,
  multiply,
  orthogonalProcrustes,
  randomizedSvd,
} from "./linalg";

/** Width of the embedding space. Must match `embedding_store.vector_data`. */
export const EMBEDDING_DIM = 256;

export const EMBEDDING_MODEL_NAME = "ppmi-svd-procrustes-256";

export interface WindowEmbedding {
  /** Inclusive start of the window this space was built from. */
  windowStart: Date;
  /** Exclusive end. */
  windowEnd: Date;
  /** Vocabulary, index-aligned with the rows of `vectors`. */
  terms: string[];
  /** term → row index */
  index: Map<string, number>;
  /** |terms| × EMBEDDING_DIM */
  vectors: Matrix;
  /** Raw occurrence count per term, kept so callers can weigh small samples. */
  counts: Map<string, number>;
}

export interface CooccurrenceOptions {
  /** Tokens either side of the focus word that count as "near". Default 5. */
  windowSize?: number;
  /** Ignore terms occurring fewer times than this in the window. Default 5. */
  minCount?: number;
  /** Cap the per-window vocabulary. Default 4000. */
  maxVocabulary?: number;
}

/**
 * Count co-occurrences within a symmetric context window.
 *
 * Contexts are weighted by 1/distance: an adjacent word is stronger evidence of
 * a semantic relationship than one four tokens away. This is the harmonic
 * weighting GloVe uses, and it sharpens the resulting space noticeably on short
 * social-media text where windows frequently run past sentence boundaries.
 *
 * `sentenceBounded` documents are passed as an array of token arrays — one per
 * sentence — so a window never reaches across a full stop.
 */
export function buildCooccurrence(
  sentenceTokens: string[][],
  options: CooccurrenceOptions = {},
): { matrix: Matrix; terms: string[]; index: Map<string, number>; counts: Map<string, number> } {
  const { windowSize = 5, minCount = 5, maxVocabulary = 4000 } = options;

  // Pass 1 · vocabulary.
  const counts = new Map<string, number>();
  for (const sentence of sentenceTokens) {
    for (const token of sentence) counts.set(token, (counts.get(token) ?? 0) + 1);
  }

  const terms = [...counts.entries()]
    .filter(([, c]) => c >= minCount)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, maxVocabulary)
    .map(([t]) => t)
    .sort(); // alphabetical for a stable row order across runs

  const index = new Map(terms.map((t, i) => [t, i]));
  const n = terms.length;
  const matrix = createMatrix(n, n);

  if (n === 0) return { matrix, terms, index, counts };

  // Pass 2 · weighted co-occurrence.
  for (const sentence of sentenceTokens) {
    // Resolve to indices once; -1 marks an out-of-vocabulary token, which still
    // occupies a position so distances stay faithful to the original text.
    const ids = sentence.map((t) => index.get(t) ?? -1);

    for (let i = 0; i < ids.length; i++) {
      const focus = ids[i];
      if (focus < 0) continue;

      const from = Math.max(0, i - windowSize);
      const to = Math.min(ids.length - 1, i + windowSize);

      for (let j = from; j <= to; j++) {
        if (j === i) continue;
        const context = ids[j];
        if (context < 0) continue;

        matrix.data[focus * n + context] += 1 / Math.abs(i - j);
      }
    }
  }

  const keptCounts = new Map<string, number>();
  for (const term of terms) keptCounts.set(term, counts.get(term)!);

  return { matrix, terms, index, counts: keptCounts };
}

/**
 * Convert raw co-occurrence counts to positive PMI, in place.
 *
 *   PMI(w, c) = log( P(w, c) / (P(w) · P(c)) )
 *   PPMI(w, c) = max(0, PMI(w, c) - log k)
 *
 * The `shift` argument is the log-k term from Levy & Goldberg: subtracting it
 * before clipping is algebraically equivalent to negative sampling with k
 * samples, and it suppresses the long tail of weakly-associated pairs that
 * otherwise dominates the SVD. The clip at zero is what makes the matrix sparse
 * enough for the randomised solver to be fast.
 *
 * Context distributional smoothing (`alpha = 0.75`) flattens the context
 * marginal, which stops very rare context words from receiving implausibly high
 * PMI purely because their denominators are small.
 */
export function applyPpmi(matrix: Matrix, shift = 1, alpha = 0.75): Matrix {
  const n = matrix.rows;
  if (n === 0) return matrix;

  const rowSums = new Float64Array(n);
  const colSumsSmoothed = new Float64Array(n);
  let total = 0;

  for (let i = 0; i < n; i++) {
    let rowSum = 0;
    for (let j = 0; j < n; j++) rowSum += matrix.data[i * n + j];
    rowSums[i] = rowSum;
    total += rowSum;
  }

  for (let j = 0; j < n; j++) {
    let colSum = 0;
    for (let i = 0; i < n; i++) colSum += matrix.data[i * n + j];
    colSumsSmoothed[j] = Math.pow(colSum, alpha);
  }

  let smoothedTotal = 0;
  for (let j = 0; j < n; j++) smoothedTotal += colSumsSmoothed[j];

  if (total === 0 || smoothedTotal === 0) return matrix;

  const logShift = Math.log(shift);

  for (let i = 0; i < n; i++) {
    const pw = rowSums[i] / total;
    if (pw === 0) {
      matrix.data.fill(0, i * n, (i + 1) * n);
      continue;
    }
    for (let j = 0; j < n; j++) {
      const count = matrix.data[i * n + j];
      if (count === 0) continue;

      const pwc = count / total;
      const pc = colSumsSmoothed[j] / smoothedTotal;
      const pmi = Math.log(pwc / (pw * pc)) - logShift;

      matrix.data[i * n + j] = pmi > 0 ? pmi : 0;
    }
  }

  return matrix;
}

/**
 * Build the embedding space for one time window.
 *
 * Rows are scaled by Σ^0.5 rather than Σ. Levy & Goldberg found the symmetric
 * square-root scaling gives markedly better similarity behaviour than using U
 * alone or U·Σ, because it stops the leading, largely frequency-driven
 * components from dominating every cosine.
 */
export function embedWindow(
  sentenceTokens: string[][],
  windowStart: Date,
  windowEnd: Date,
  options: CooccurrenceOptions & { dimensions?: number; seed?: number } = {},
): WindowEmbedding {
  const { dimensions = EMBEDDING_DIM, seed = 42, ...cooccurrenceOptions } = options;

  const { matrix, terms, index, counts } = buildCooccurrence(sentenceTokens, cooccurrenceOptions);

  if (terms.length === 0) {
    return {
      windowStart,
      windowEnd,
      terms,
      index,
      vectors: createMatrix(0, dimensions),
      counts,
    };
  }

  applyPpmi(matrix);

  const rank = Math.min(dimensions, terms.length);
  const { u, s } = randomizedSvd(matrix, rank, { seed });

  // Pad out to the fixed dimensionality when the window's vocabulary is smaller
  // than the target rank, so every vector written to the database is the same
  // width the column expects.
  const vectors = createMatrix(terms.length, dimensions);
  for (let i = 0; i < terms.length; i++) {
    for (let j = 0; j < rank; j++) {
      vectors.data[i * dimensions + j] = u.data[i * u.cols + j] * Math.sqrt(s[j]);
    }
  }

  return { windowStart, windowEnd, terms, index, vectors, counts };
}

/**
 * Rotate `target` onto `base`'s axes.
 *
 * Anchored on the words present in both windows. Returns a new embedding whose
 * vectors are directly comparable to `base`'s.
 *
 * Alignment quality depends entirely on having enough shared vocabulary; below
 * `minAnchors` the rotation is fitted to too little and would manufacture drift
 * rather than measure it, so the function refuses instead of returning a
 * plausible-looking wrong answer.
 */
export function alignEmbeddings(
  base: WindowEmbedding,
  target: WindowEmbedding,
  minAnchors = 50,
): WindowEmbedding {
  const anchors = target.terms.filter((t) => base.index.has(t));

  if (anchors.length < minAnchors) {
    throw new Error(
      `alignEmbeddings: only ${anchors.length} shared terms between windows ` +
        `(need ${minAnchors}). The windows are too far apart or too sparse to align.`,
    );
  }

  const dim = base.vectors.cols;
  const a = createMatrix(anchors.length, dim);
  const b = createMatrix(anchors.length, dim);

  for (let i = 0; i < anchors.length; i++) {
    const term = anchors[i];
    const targetRow = target.index.get(term)!;
    const baseRow = base.index.get(term)!;
    for (let j = 0; j < dim; j++) {
      a.data[i * dim + j] = target.vectors.data[targetRow * dim + j];
      b.data[i * dim + j] = base.vectors.data[baseRow * dim + j];
    }
  }

  const rotation = orthogonalProcrustes(a, b);

  return {
    ...target,
    vectors: multiply(target.vectors, rotation),
  };
}

export interface DriftMeasurement {
  term: string;
  /** The reported drift score in [0, 2] — the local neighbourhood measure. */
  score: number;
  /** Global cosine distance between the aligned vectors, for comparison. */
  globalScore: number;
  baselineCount: number;
  currentCount: number;
  /** Neighbours used as the comparison basis, for display and audit. */
  baselineNeighbours: string[];
  currentNeighbours: string[];
}

/**
 * Per-term drift between two windows.
 *
 * Reports the **local neighbourhood measure** (Hamilton, Leskovec & Jurafsky
 * 2016, §4) rather than the global cosine distance between vectors, because the
 * global measure fails badly on exactly the corpus this platform collects.
 *
 * Why the global measure misleads here. A truncated SVD's leading components
 * encode frequency and broad topical position, not fine-grained sense. A term
 * used sixty times a window sits in the dense, high-frequency region of the
 * space in both windows, so even a complete change of sense moves it only a
 * little in global cosine terms — while a term used eleven times has a vector
 * determined by eleven contexts, and re-drawing eleven more contexts moves it a
 * long way for reasons that are pure sampling noise. Ranking by global distance
 * therefore puts sampling noise at the top and genuine sense changes in the
 * middle, which is the opposite of useful.
 *
 * The local measure asks a better question: *has this word changed the company
 * it keeps?* Take the union of its nearest neighbours in both windows, build a
 * vector of its similarity to each of them within each window, and compare
 * those two similarity vectors. A word whose neighbours went from
 * {toll, freight, bypass} to {portal, login, token} scores near the maximum
 * however frequent it is, because the question is about relative position among
 * known words rather than absolute position in an arbitrary space.
 *
 * It has a second useful property: because it only ever compares similarities
 * *within* a single window, it does not depend on the two spaces being aligned.
 * Alignment is still performed — the global score and the stored vectors need
 * it — but the reported number does not inherit alignment error.
 *
 * `minOccurrences` still applies. Below it, both measures are noise.
 */
export function measureDrift(
  base: WindowEmbedding,
  aligned: WindowEmbedding,
  minOccurrences = 10,
  neighbourhoodSize = 25,
): DriftMeasurement[] {
  const out: DriftMeasurement[] = [];

  // Only terms in both windows can be compared at all.
  const comparable = aligned.terms.filter((t) => base.index.has(t));
  const comparableSet = new Set(comparable);

  for (const term of comparable) {
    const baselineCount = base.counts.get(term) ?? 0;
    const currentCount = aligned.counts.get(term) ?? 0;
    if (baselineCount < minOccurrences || currentCount < minOccurrences) continue;

    const baseRow = base.index.get(term)!;
    const currentRow = aligned.index.get(term)!;

    const baseVector = getRow(base.vectors, baseRow);
    const currentVector = getRow(aligned.vectors, currentRow);

    // Neighbours from each window, restricted to shared vocabulary so that
    // similarity to every basis word is computable on both sides.
    const baselineNeighbours = nearestNeighbours(base, term, neighbourhoodSize)
      .filter((n) => comparableSet.has(n.term));
    const currentNeighbours = nearestNeighbours(aligned, term, neighbourhoodSize)
      .filter((n) => comparableSet.has(n.term));

    const basis = [
      ...new Set([
        ...baselineNeighbours.map((n) => n.term),
        ...currentNeighbours.map((n) => n.term),
      ]),
    ];

    // Too small a basis makes the comparison itself unstable; fall back to the
    // global measure rather than reporting a number built on three words.
    if (basis.length < 6) {
      out.push({
        term,
        score: cosineDistance(baseVector, currentVector),
        globalScore: cosineDistance(baseVector, currentVector),
        baselineCount,
        currentCount,
        baselineNeighbours: baselineNeighbours.slice(0, 8).map((n) => n.term),
        currentNeighbours: currentNeighbours.slice(0, 8).map((n) => n.term),
      });
      continue;
    }

    const baselineSimilarities = new Float64Array(basis.length);
    const currentSimilarities = new Float64Array(basis.length);

    for (let i = 0; i < basis.length; i++) {
      const other = basis[i];
      baselineSimilarities[i] = 1 - cosineDistance(
        baseVector,
        getRow(base.vectors, base.index.get(other)!),
      );
      currentSimilarities[i] = 1 - cosineDistance(
        currentVector,
        getRow(aligned.vectors, aligned.index.get(other)!),
      );
    }

    out.push({
      term,
      score: cosineDistance(baselineSimilarities, currentSimilarities),
      globalScore: cosineDistance(baseVector, currentVector),
      baselineCount,
      currentCount,
      baselineNeighbours: baselineNeighbours.slice(0, 8).map((n) => n.term),
      currentNeighbours: currentNeighbours.slice(0, 8).map((n) => n.term),
    });
  }

  return out.sort((a, b) => b.score - a.score);
}

/**
 * The `k` nearest neighbours of a term within one window.
 *
 * This is the evidence behind a drift score: "what did this word sit next to
 * then, and what does it sit next to now". The dashboard shows both lists
 * beside every flagged term, because a bare number asserting that a word
 * changed meaning is not something a reader can check.
 */
export function nearestNeighbours(
  embedding: WindowEmbedding,
  term: string,
  k = 10,
): Array<{ term: string; similarity: number }> {
  const row = embedding.index.get(term);
  if (row === undefined) return [];

  const query = getRow(embedding.vectors, row);
  const scored: Array<{ term: string; similarity: number }> = [];

  for (let i = 0; i < embedding.terms.length; i++) {
    if (i === row) continue;
    scored.push({
      term: embedding.terms[i],
      similarity: 1 - cosineDistance(query, getRow(embedding.vectors, i)),
    });
  }

  return scored.sort((a, b) => b.similarity - a.similarity).slice(0, k);
}

/** Serialise a row for pgvector's text input format. */
export function toVectorLiteral(vector: ArrayLike<number>): string {
  const parts: string[] = [];
  for (let i = 0; i < vector.length; i++) {
    // pgvector rejects NaN and Infinity; a zero is the honest substitute for a
    // dimension the decomposition could not determine.
    const v = vector[i];
    parts.push(Number.isFinite(v) ? v.toFixed(6) : "0");
  }
  return `[${parts.join(",")}]`;
}
