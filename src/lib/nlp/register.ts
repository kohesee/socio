/**
 * Register characterisation.
 *
 * Two ranked word lists are evidence, not a finding. A reader shown
 * "monitoring, targets achieved" beside "line dry, stays empty, tanker" can see
 * that the two differ and still have no idea *how* they differ or what to do
 * about it — which is a failure of the platform, not of the reader.
 *
 * This module measures the properties that make the difference statable. Every
 * measure here is a count over the text, so the sentence the UI prints is
 * derived rather than asserted: nothing is inferred about anyone's intent, and
 * a reader who disagrees can check the number.
 *
 * ── Nominalisation ─────────────────────────────────────────────────────────
 *
 * The central measure. Nominalisation is turning a process into a noun —
 * implement → implementation, monitor → monitoring, allocate → allocation. It
 * is the best-documented single marker separating institutional writing from
 * everyday speech (Halliday's "grammatical metaphor"; heavily used in register
 * analysis since Biber 1988), and it is exactly the difference in the example
 * above: officials name processes, the public names things that happened to
 * them.
 *
 * Detected by suffix, which is crude and knowingly so. It over-counts genuine
 * nouns that happen to end in -tion (`nation`, `station`) and under-counts
 * irregular forms (`loss`, `use`). The guard against that is comparative: both
 * registers are scored by the identical rule over the same subject, so a shared
 * bias cancels and only the *difference* is reported. An absolute nominalisation
 * rate from this function would not be worth much; the ratio between two
 * registers is.
 */

/** Suffixes that mark a noun derived from a verb or adjective. */
const NOMINALISING_SUFFIXES = [
  "tion", "sion", "ment", "ance", "ence", "ity", "ness",
  "ism", "ency", "ancy", "ure", "al", "age",
];

/**
 * Words that end in a nominalising suffix without being nominalisations.
 *
 * Short, because the measure is comparative and a handful of false positives
 * shared by both registers cancels out. These are here because they are common
 * enough in this domain to skew a single topic.
 */
const NOT_NOMINALISATIONS = new Set([
  "nation", "station", "ration", "region", "session", "mission",
  "city", "quality", "quantity", "utility", "community", "facility",
  "water", "later", "matter", "letter", "better", "meter", "metre",
  "village", "coverage", "message", "package", "manage", "damage",
  "local", "total", "final", "general", "central", "social", "official",
  "capital", "hospital", "signal", "canal", "metal", "normal",
  "witness", "business", "address",
  "future", "nature", "picture", "structure", "measure", "pressure",
]);

/** Minimum length before a suffix match is trusted. */
const MIN_NOMINALISATION_LENGTH = 6;

export function isNominalisation(word: string): boolean {
  const lower = word.toLowerCase();
  if (lower.length < MIN_NOMINALISATION_LENGTH) return false;
  if (NOT_NOMINALISATIONS.has(lower)) return false;

  // `-ing` only counts as a nominalisation on a longer stem; "using" and
  // "doing" are verbs, "monitoring" and "processing" are the thing itself.
  if (lower.endsWith("ing") && lower.length >= 8) return true;

  return NOMINALISING_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export interface RegisterProfile {
  /** Share of tokens that are nominalisations, in [0, 1]. */
  nominalisationRate: number;
  /** Mean token length in characters — longer words track formality. */
  meanWordLength: number;
  /** Share of tokens that are first or second person, in [0, 1]. */
  personalRate: number;
  /** Tokens the measures were computed over. */
  tokenCount: number;
}

/**
 * First and second person markers.
 *
 * Institutional writing is almost entirely third-person and agentless; personal
 * testimony is not. Counting these separates "the supply was restored" from
 * "we have had no water", which is the same distinction the nominalisation rate
 * catches from the other side.
 */
const PERSONAL_PRONOUNS = new Set([
  "i", "me", "my", "mine", "myself",
  "we", "us", "our", "ours", "ourselves",
  "you", "your", "yours", "yourself", "yourselves",
]);

/**
 * Profile a body of text.
 *
 * Takes raw text rather than filtered tokens: pronouns are exactly what a
 * stopword list removes, and they are half the signal here.
 */
export function profileRegister(texts: string[]): RegisterProfile {
  let nominalisations = 0;
  let personal = 0;
  let characters = 0;
  let tokens = 0;

  for (const text of texts) {
    for (const raw of text.toLowerCase().split(/[^a-z'-]+/)) {
      if (raw.length < 2) continue;
      tokens++;
      characters += raw.length;
      if (PERSONAL_PRONOUNS.has(raw)) personal++;
      else if (isNominalisation(raw)) nominalisations++;
    }
  }

  if (tokens === 0) {
    return { nominalisationRate: 0, meanWordLength: 0, personalRate: 0, tokenCount: 0 };
  }

  return {
    nominalisationRate: nominalisations / tokens,
    meanWordLength: characters / tokens,
    personalRate: personal / tokens,
    tokenCount: tokens,
  };
}

/**
 * Proportion of vocabulary the two registers share.
 *
 * Jaccard over the terms each uses at least `minCount` times. This is the
 * plainest statement the platform can make about a subject — "they share 2 of
 * their 20 most characteristic words" needs no methodology to understand, and
 * it is the number that tells a reader whether a subject is worth their
 * attention.
 */
export function vocabularyOverlap(
  a: Map<string, number>,
  b: Map<string, number>,
  minCount = 2,
): { shared: number; total: number; ratio: number } {
  const setA = new Set([...a].filter(([, n]) => n >= minCount).map(([t]) => t));
  const setB = new Set([...b].filter(([, n]) => n >= minCount).map(([t]) => t));

  let shared = 0;
  for (const term of setA) if (setB.has(term)) shared++;

  const total = setA.size + setB.size - shared;
  return { shared, total, ratio: total === 0 ? 0 : shared / total };
}

export type RegisterContrast =
  | "process-vs-experience"
  | "formal-vs-personal"
  | "similar"
  | "insufficient";

export interface ContrastFinding {
  kind: RegisterContrast;
  /** One sentence a reader can act on, with the numbers that justify it. */
  summary: string;
  /** How many times more nominalised the official side is. */
  nominalisationRatio: number;
  /** How many times more personal the public side is. */
  personalRatio: number;
}

/**
 * Turn two profiles into a stated finding.
 *
 * The thresholds are deliberately blunt and the wording deliberately hedged.
 * This is the one place the platform speaks in sentences rather than numbers,
 * which makes it the easiest place to overclaim — so it describes only what was
 * counted ("officials use N times more process nouns"), never what anyone
 * intended by it, and returns `similar` rather than inventing a contrast when
 * the measures do not separate.
 */
export function describeContrast(
  official: RegisterProfile,
  grassroots: RegisterProfile,
  overlap: { shared: number; total: number; ratio: number },
): ContrastFinding {
  if (official.tokenCount < 200 || grassroots.tokenCount < 200) {
    return {
      kind: "insufficient",
      summary: "Too little text from one side to characterise the difference.",
      nominalisationRatio: 0,
      personalRatio: 0,
    };
  }

  // Guard the ratios: a zero denominator would otherwise report Infinity.
  const floor = 0.0005;
  const nominalisationRatio = official.nominalisationRate / Math.max(grassroots.nominalisationRate, floor);
  const personalRatio = grassroots.personalRate / Math.max(official.personalRate, floor);

  const sharePercent = Math.round(overlap.ratio * 100);

  if (nominalisationRatio >= 1.8) {
    return {
      kind: "process-vs-experience",
      summary:
        `Officials describe this as a process — they use ${nominalisationRatio.toFixed(1)}× more ` +
        `process nouns (words like "implementation", "monitoring"). The public describes what ` +
        `they encounter. The two share ${sharePercent}% of their vocabulary on this subject.`,
      nominalisationRatio,
      personalRatio,
    };
  }

  if (personalRatio >= 3) {
    return {
      kind: "formal-vs-personal",
      summary:
        `The public speaks in the first person here — ${personalRatio.toFixed(1)}× more "I"/"we" ` +
        `than official communication, which is written without an actor. ` +
        `The two share ${sharePercent}% of their vocabulary on this subject.`,
      nominalisationRatio,
      personalRatio,
    };
  }

  return {
    kind: "similar",
    summary:
      `Both sides describe this in comparable terms — no strong difference in how formal or ` +
      `process-oriented the language is. They share ${sharePercent}% of their vocabulary.`,
    nominalisationRatio,
    personalRatio,
  };
}
