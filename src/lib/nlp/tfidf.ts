/**
 * TF-IDF vectorisation.
 *
 * Feeds two consumers with different needs, so the vocabulary is built once and
 * shared:
 *   - the topic model, which wants an L2-normalised document-term matrix;
 *   - the state-rhetoric profiler, which wants per-term weights it can store
 *     against a single document.
 *
 * Smoothed IDF (`log((1+N)/(1+df)) + 1`) is used throughout — the scikit-learn
 * convention. The smoothing matters because the corpus is streamed: a term seen
 * in every document so far would otherwise get idf 0 and disappear, only to
 * reappear with weight once one more document arrives without it.
 */

export interface SparseVector {
  /** Column indices into the vocabulary, ascending. */
  indices: number[];
  /** Weights, parallel to `indices`. */
  values: number[];
}

export interface TfidfMatrix {
  /** term → column index */
  vocabulary: Map<string, number>;
  /** column index → term */
  terms: string[];
  /** Inverse document frequency per column. */
  idf: Float64Array;
  /** One sparse row per input document, L2-normalised. */
  rows: SparseVector[];
}

export interface TfidfOptions {
  /** Ignore terms appearing in fewer than this many documents. Default 2. */
  minDocumentFrequency?: number;
  /**
   * Ignore terms appearing in more than this fraction of documents. Default 0.5.
   * Above half the corpus a term is doing the job of a stopword regardless of
   * what the stopword list says.
   */
  maxDocumentFrequencyRatio?: number;
  /** Cap the vocabulary at the N highest-df terms. Default 20000. */
  maxFeatures?: number;
  /** Use `1 + log(tf)` instead of raw counts. Default true. */
  sublinearTf?: boolean;
}

/**
 * Build a TF-IDF matrix from pre-tokenised documents.
 *
 * Takes tokens rather than raw strings so the caller controls which stopword
 * policy applied — see `stopwordsFor`.
 */
export function buildTfidf(
  documents: string[][],
  options: TfidfOptions = {},
): TfidfMatrix {
  const {
    minDocumentFrequency = 2,
    maxDocumentFrequencyRatio = 0.5,
    maxFeatures = 20_000,
    sublinearTf = true,
  } = options;

  const n = documents.length;

  // Pass 1 — document frequency.
  const df = new Map<string, number>();
  for (const doc of documents) {
    for (const term of new Set(doc)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  // Prune, then keep the most frequent survivors up to maxFeatures.
  const maxDf = Math.max(1, Math.floor(n * maxDocumentFrequencyRatio));
  const kept = [...df.entries()]
    .filter(([, count]) => count >= minDocumentFrequency && count <= maxDf)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, maxFeatures);

  // A tiny corpus can prune to nothing — every term is either in one document
  // (below minDf) or in most of them (above maxDf). Fall back to the raw
  // vocabulary rather than returning an empty matrix that silently yields zero
  // topics downstream.
  const vocabSource = kept.length > 0
    ? kept
    : [...df.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, maxFeatures);

  // Sort alphabetically for a deterministic column order: the same corpus must
  // produce the same matrix across runs, or topic IDs churn for no reason.
  const terms = vocabSource.map(([t]) => t).sort();
  const vocabulary = new Map(terms.map((t, i) => [t, i]));

  // IDF, smoothed.
  const idf = new Float64Array(terms.length);
  for (let i = 0; i < terms.length; i++) {
    const docFreq = df.get(terms[i]) ?? 0;
    idf[i] = Math.log((1 + n) / (1 + docFreq)) + 1;
  }

  // Pass 2 — weight each document.
  const rows = documents.map((doc) => vectorize(doc, vocabulary, idf, sublinearTf));

  return { vocabulary, terms, idf, rows };
}

/** Project one document into an existing vocabulary. */
export function vectorize(
  tokens: string[],
  vocabulary: Map<string, number>,
  idf: Float64Array,
  sublinearTf = true,
): SparseVector {
  const counts = new Map<number, number>();
  for (const token of tokens) {
    const col = vocabulary.get(token);
    if (col === undefined) continue; // out-of-vocabulary
    counts.set(col, (counts.get(col) ?? 0) + 1);
  }

  const indices = [...counts.keys()].sort((a, b) => a - b);
  const values = indices.map((col) => {
    const tf = counts.get(col)!;
    const weighted = sublinearTf ? 1 + Math.log(tf) : tf;
    return weighted * idf[col];
  });

  // L2 normalisation. Without it, long documents dominate every similarity
  // computation purely by being long.
  let norm = 0;
  for (const v of values) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < values.length; i++) values[i] /= norm;
  }

  return { indices, values };
}

/** Cosine similarity between two sparse vectors. Both must be L2-normalised. */
export function cosineSparse(a: SparseVector, b: SparseVector): number {
  let dot = 0;
  let i = 0;
  let j = 0;
  // Merge-join on the two ascending index lists.
  while (i < a.indices.length && j < b.indices.length) {
    const ai = a.indices[i];
    const bj = b.indices[j];
    if (ai === bj) {
      dot += a.values[i] * b.values[j];
      i++;
      j++;
    } else if (ai < bj) {
      i++;
    } else {
      j++;
    }
  }
  return dot;
}

/**
 * The top-k highest-weighted terms of a document.
 *
 * This is what gets written to `nlp_processing_result.keywords` and, for
 * official communication, to `state_rhetoric_pattern`.
 */
export function topTerms(
  vector: SparseVector,
  terms: string[],
  k = 15,
): Array<{ term: string; weight: number }> {
  return vector.indices
    .map((col, i) => ({ term: terms[col], weight: vector.values[i] }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, k);
}
