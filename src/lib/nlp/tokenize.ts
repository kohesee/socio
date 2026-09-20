/**
 * Tokenisation and normalisation.
 *
 * Everything downstream — TF-IDF, topic modelling, the co-occurrence matrices
 * behind semantic drift — reads the token stream this module produces, so the
 * decisions here are load-bearing. Two in particular:
 *
 *  1. Hashtags and @-handles survive tokenisation. In grassroots discourse a
 *     hashtag frequently *is* the coinage being tracked; stripping the `#` would
 *     merge `#farmerprotest` into the ordinary word and lose the fact that it
 *     was minted as a tag.
 *
 *  2. Stemming is deliberately not applied. Semantic drift is measured on
 *     surface forms, and a stemmer would collapse `movement`/`movements` into a
 *     single vector whose drift is the average of two possibly divergent senses.
 */

import { STOPWORDS } from "./stopwords";

export interface Token {
  /** Normalised surface form, as used for every count and vector. */
  text: string;
  /** Character offset into the original string, kept for provenance. */
  offset: number;
  /** True when the token was written as a hashtag. */
  isHashtag: boolean;
  /** True when the token was written as an @-mention. */
  isMention: boolean;
}

export interface TokenizeOptions {
  /** Drop stopwords. Default true. */
  removeStopwords?: boolean;
  /** Minimum surface length to keep. Default 3. */
  minLength?: number;
  /** Additional terms to treat as stopwords for this call. */
  extraStopwords?: Iterable<string>;
}

/**
 * Matches a word, a #hashtag, or an @handle.
 *
 * `\p{L}` rather than `[a-z]` because the spec calls for regional language
 * analysis: Devanagari, Tamil and Telugu text has to tokenise, not vanish.
 * Internal apostrophes and hyphens are kept so `can't` and `self-reliance`
 * survive as single tokens.
 */
const TOKEN_RE = /[#@]?[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;

/** URLs carry no lexical signal and would otherwise fragment into junk tokens. */
const URL_RE = /https?:\/\/\S+|www\.\S+/gi;

/**
 * Normalise a surface form: casefold, strip surrounding punctuation, and fold
 * the curly apostrophe onto the straight one so `don’t` and `don't` are one term.
 */
export function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’]/g, "'")
    .normalize("NFKC");
}

export function tokenize(text: string, options: TokenizeOptions = {}): Token[] {
  const {
    removeStopwords = true,
    minLength = 3,
    extraStopwords,
  } = options;

  const extra = extraStopwords ? new Set(extraStopwords) : null;

  // Blank URLs out rather than deleting them, so offsets into the original
  // string stay accurate for provenance.
  const cleaned = text.replace(URL_RE, (m) => " ".repeat(m.length));

  const tokens: Token[] = [];
  for (const match of cleaned.matchAll(TOKEN_RE)) {
    const raw = match[0];
    const offset = match.index ?? 0;

    const isHashtag = raw.startsWith("#");
    const isMention = raw.startsWith("@");

    // @-handles are dropped entirely. They identify individuals, and the spec's
    // ethical controls rule out building a picture of any private person.
    if (isMention) continue;

    const surface = normalize(isHashtag ? raw.slice(1) : raw);

    if (surface.length < minLength) continue;
    // Pure numbers are noise for this corpus — years and counts, no lexical content.
    if (/^\p{N}+$/u.test(surface)) continue;
    if (removeStopwords && STOPWORDS.has(surface)) continue;
    if (extra?.has(surface)) continue;

    tokens.push({ text: surface, offset, isHashtag, isMention: false });
  }

  return tokens;
}

/** Convenience: just the normalised strings. */
export function tokenStrings(text: string, options?: TokenizeOptions): string[] {
  return tokenize(text, options).map((t) => t.text);
}

/**
 * Contiguous n-grams over an already-tokenised stream.
 *
 * Grassroots coinages are frequently multi-word (`atmanirbhar bharat`,
 * `digital arrest`), so the lexicon layer indexes bigrams alongside unigrams.
 */
export function ngrams(tokens: string[], n: number): string[] {
  if (n <= 1) return tokens;
  const out: string[] = [];
  for (let i = 0; i + n <= tokens.length; i++) {
    out.push(tokens.slice(i, i + n).join(" "));
  }
  return out;
}

/** Term frequency map over a token stream. */
export function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  return tf;
}

/**
 * Split text into sentences.
 *
 * Used to bound the co-occurrence windows in the embedding layer: two words in
 * different sentences are far weaker evidence of a semantic relationship than
 * two words three tokens apart in the same clause.
 */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。।])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Type-token ratio, bounded to a fixed sample.
 *
 * Raw TTR falls as text length rises, which would make it useless for comparing
 * a 40-word post against a 4,000-word speech. Sampling a fixed window makes the
 * numbers comparable across registers — this is the standardised-TTR approach.
 */
export function lexicalDiversity(tokens: string[], sampleSize = 200): number {
  if (tokens.length === 0) return 0;
  if (tokens.length <= sampleSize) {
    return new Set(tokens).size / tokens.length;
  }

  // Average TTR across consecutive non-overlapping windows.
  let sum = 0;
  let windows = 0;
  for (let i = 0; i + sampleSize <= tokens.length; i += sampleSize) {
    sum += new Set(tokens.slice(i, i + sampleSize)).size / sampleSize;
    windows++;
  }
  return windows > 0 ? sum / windows : 0;
}
