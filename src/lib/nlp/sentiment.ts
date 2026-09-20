/**
 * Lexicon-based sentiment scoring.
 *
 * A VADER-style rule scorer rather than a neural classifier, for three reasons
 * that matter for this specific project:
 *
 *  1. It is explainable. Every score decomposes into the words that produced it,
 *     which the audit view surfaces. A researcher can contest a number by
 *     pointing at the term that caused it.
 *  2. It has no training distribution to be out of. A classifier trained on
 *     product reviews reads political speech badly, and reads it badly in a
 *     direction nobody can characterise.
 *  3. It runs on the corpus as fast as the corpus arrives, with no model server.
 *
 * The cost is real and worth stating: it has no idea what sarcasm is, and it
 * scores the *affective colouring of the wording*, not the speaker's stance.
 * Official communication is written to sound positive, so state text reliably
 * scores higher than grassroots text about the identical event. That gap is an
 * artefact of register, not of sentiment, which is exactly why the platform
 * reports state and grassroots sentiment as two separate series and never
 * subtracts one from the other.
 */

export interface SentimentResult {
  /** Compound valence in [-1, 1]. */
  score: number;
  /** Sum of positive term valences. */
  positive: number;
  /** Sum of negative term valences. */
  negative: number;
  /** Terms that contributed, with their post-modifier valence. */
  contributors: Array<{ term: string; valence: number }>;
}

/**
 * Valence lexicon, roughly AFINN-scaled to [-4, 4].
 *
 * Deliberately excludes political identity terms. Scoring `protest` or
 * `activist` as inherently negative — as several off-the-shelf lexicons do —
 * would bake a political judgement into what the spec insists must be a
 * descriptive instrument.
 */
const LEXICON: Record<string, number> = {
  // strong positive
  excellent: 3, outstanding: 3, wonderful: 3, fantastic: 3, brilliant: 3,
  thrilled: 3, delighted: 3, triumph: 3, breakthrough: 3, praised: 3,
  // positive
  good: 2, great: 2, positive: 2, benefit: 2, benefits: 2, improve: 2,
  improved: 2, improvement: 2, success: 2, successful: 2, progress: 2,
  achieve: 2, achieved: 2, achievement: 2, support: 2, supported: 2,
  welcome: 2, welcomed: 2, effective: 2, efficient: 2, strong: 2,
  growth: 2, opportunity: 2, prosperity: 2, empower: 2, empowered: 2,
  relief: 2, safe: 2, safety: 2, secure: 2, hope: 2, hopeful: 2,
  // mild positive
  help: 1, helpful: 1, fair: 1, clear: 1, stable: 1, useful: 1,
  agree: 1, agreed: 1, approve: 1, approved: 1, gain: 1, gains: 1,
  better: 1, launch: 1, launched: 1, expand: 1, boost: 1, ease: 1,
  // mild negative
  concern: -1, concerned: -1, concerns: -1, unclear: -1, delay: -1,
  delayed: -1, decline: -1, slow: -1, difficult: -1, doubt: -1,
  question: -1, questioned: -1, lack: -1, limited: -1, weak: -1,
  // negative
  bad: -2, poor: -2, fail: -2, failed: -2, failure: -2, problem: -2,
  problems: -2, negative: -2, loss: -2, losses: -2, damage: -2,
  harm: -2, harmful: -2, unfair: -2, ignore: -2, ignored: -2,
  neglect: -2, neglected: -2, oppose: -2, opposed: -2, reject: -2,
  rejected: -2, worse: -2, worsen: -2, crisis: -2, shortage: -2,
  unemployment: -2, corruption: -2, corrupt: -2, broken: -2,
  struggle: -2, struggling: -2, burden: -2, suffer: -2, suffering: -2,
  // strong negative
  disaster: -3, disastrous: -3, catastrophe: -3, terrible: -3,
  outrage: -3, outraged: -3, betrayal: -3, betrayed: -3, scandal: -3,
  collapse: -3, devastating: -3, appalling: -3, atrocious: -3,
};

/** Multipliers applied to the next sentiment-bearing word. */
const INTENSIFIERS: Record<string, number> = {
  very: 1.4, extremely: 1.7, incredibly: 1.6, really: 1.3, so: 1.2,
  absolutely: 1.6, completely: 1.5, totally: 1.5, deeply: 1.4,
  highly: 1.3, particularly: 1.2, especially: 1.2, utterly: 1.6,
  somewhat: 0.6, slightly: 0.5, marginally: 0.5, fairly: 0.7,
  barely: 0.4, hardly: 0.4, rather: 0.8, quite: 1.1,
};

const NEGATIONS = new Set([
  "not", "no", "never", "none", "nobody", "nothing", "neither", "nor",
  "cannot", "cant", "can't", "wont", "won't", "dont", "don't", "didnt",
  "didn't", "isnt", "isn't", "arent", "aren't", "wasnt", "wasn't",
  "werent", "weren't", "hasnt", "hasn't", "havent", "haven't",
  "doesnt", "doesn't", "without", "lacks", "lacking",
]);

/** How many tokens back a negation or intensifier still reaches. */
const MODIFIER_WINDOW = 3;

/** Flipping a valence weakens it: "not good" is mildly negative, not strongly. */
const NEGATION_DAMPING = -0.74;

/**
 * Score raw text.
 *
 * Takes the original string rather than filtered tokens, because negations and
 * intensifiers are exactly the function words a stopword filter removes — and
 * dropping them inverts the reading of "not a good outcome".
 */
export function analyzeSentiment(text: string): SentimentResult {
  const words = text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(/[^a-z'\-]+/)
    .filter(Boolean);

  const contributors: Array<{ term: string; valence: number }> = [];
  let positive = 0;
  let negative = 0;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const base = LEXICON[word];
    if (base === undefined) continue;

    let valence = base;

    // Walk backwards over the modifier window, nearest first.
    for (let back = 1; back <= MODIFIER_WINDOW && i - back >= 0; back++) {
      const prior = words[i - back];

      if (NEGATIONS.has(prior)) {
        valence *= NEGATION_DAMPING;
        break; // one negation is enough; double negatives are rare and ambiguous
      }

      const intensity = INTENSIFIERS[prior];
      if (intensity !== undefined) {
        // Distant intensifiers act more weakly than adjacent ones.
        const decay = 1 - (back - 1) * 0.15;
        valence *= 1 + (intensity - 1) * decay;
      }
    }

    contributors.push({ term: word, valence });
    if (valence > 0) positive += valence;
    else negative += Math.abs(valence);
  }

  const raw = positive - negative;

  // Normalise to [-1, 1] with VADER's hyperbolic squash. alpha=15 is the
  // standard constant; it makes a handful of strong terms approach saturation
  // without a 400-word document automatically pinning to ±1.
  const alpha = 15;
  const score = raw / Math.sqrt(raw * raw + alpha);

  return {
    score: Number.isFinite(score) ? clamp(score, -1, 1) : 0,
    positive,
    negative,
    contributors,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Mean sentiment with its standard error.
 *
 * Aggregates always carry their uncertainty here: a daily sentiment figure over
 * nine posts should not be plotted as though it were the same kind of number as
 * one over nine hundred, and the dashboard uses `stdError` to say so.
 */
export function aggregateSentiment(
  scores: number[],
): { mean: number; stdError: number; n: number } {
  const n = scores.length;
  if (n === 0) return { mean: 0, stdError: 0, n: 0 };

  const mean = scores.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { mean, stdError: 0, n };

  const variance = scores.reduce((acc, s) => acc + (s - mean) ** 2, 0) / (n - 1);
  return { mean, stdError: Math.sqrt(variance / n), n };
}
