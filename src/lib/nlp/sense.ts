/**
 * Naming the senses either side of a semantic shift.
 *
 * The reference mockup for this project shows drift like this:
 *
 *     Term      Old Meaning     New Meaning            Score
 *     Movement  Public action   Online mobilization    0.82
 *
 * Two readable glosses. What the platform actually produces is two lists of
 * collocates — `checkpoint, freight, bypass, toll` on one side and `portal,
 * tokens, login, database` on the other. That is the evidence the score was
 * computed from, and it is strictly more honest than a gloss, but a reader has
 * to do the interpretation themselves and most will not.
 *
 * Those mockup glosses were written by a person. This cannot write one, and
 * inventing one would be the exact failure the platform is built to avoid — a
 * fluent sentence with nothing measured behind it.
 *
 * What it can do is *locate* each sense. The topic model already partitions the
 * corpus into named subjects, so asking which subject a set of collocates
 * belongs to is a lookup, not a judgement:
 *
 *     gateway   Used in "Road junction"  →  Used in "Portal login"   0.91
 *
 * Weaker than the mockup's gloss, and true. It tells a reader what changed in
 * terms they have already seen elsewhere in the platform, and the collocates
 * stay on screen underneath so the naming can be checked.
 */

export interface NamedTopic {
  topicId: string;
  name: string;
  topTerms: Array<{ term: string; weight: number }>;
}

export interface SenseLocation {
  /** The subject these collocates sit in, or null when none matches well. */
  topicName: string | null;
  topicId: string | null;
  /** Share of collocates accounted for by that subject, in [0, 1]. */
  coverage: number;
}

/**
 * Below this share of collocates, the match is not worth naming.
 *
 * A subject that explains two of eight collocates is not where the word lives;
 * reporting it would attach a confident-looking label to a coincidence.
 */
const MIN_COVERAGE = 0.25;

/**
 * Locate a set of collocates among the known subjects.
 *
 * Scored by weighted overlap rather than raw count, so a collocate matching a
 * subject's leading term counts for more than one matching its twelfth. Returns
 * a null name rather than the least-bad subject when nothing clears the
 * threshold — "we cannot say" is a legitimate output and is rendered as such.
 */
export function locateSense(collocates: string[], topics: NamedTopic[]): SenseLocation {
  if (collocates.length === 0 || topics.length === 0) {
    return { topicName: null, topicId: null, coverage: 0 };
  }

  const collocateSet = new Set(collocates.map((c) => c.toLowerCase()));

  let best: { topic: NamedTopic; score: number; matched: number } | null = null;

  for (const topic of topics) {
    if (topic.topTerms.length === 0) continue;

    // Normalise weights within the topic so a topic with large raw weights does
    // not win purely on scale.
    const maxWeight = Math.max(...topic.topTerms.map((t) => t.weight), 1e-9);

    let score = 0;
    let matched = 0;

    for (const { term, weight } of topic.topTerms) {
      const lower = term.toLowerCase();

      // Match a collocate against a topic term either exactly, or where one
      // contains the other — "water supply" should match the collocate "water".
      const hit =
        collocateSet.has(lower) ||
        [...collocateSet].some((c) => lower.includes(c) || c.includes(lower));

      if (!hit) continue;
      matched++;
      score += weight / maxWeight;
    }

    if (matched === 0) continue;
    if (!best || score > best.score) best = { topic, score, matched };
  }

  if (!best) return { topicName: null, topicId: null, coverage: 0 };

  const coverage = best.matched / collocates.length;
  if (coverage < MIN_COVERAGE) return { topicName: null, topicId: null, coverage };

  return { topicName: best.topic.name, topicId: best.topic.topicId, coverage };
}

export interface SenseShift {
  before: SenseLocation;
  after: SenseLocation;
  /** One readable line describing the move, for the UI's meaning columns. */
  description: string;
  /** True when both senses land in the same subject. */
  sameSubject: boolean;
}

/**
 * Describe a drift as a move between subjects.
 *
 * Four outcomes, each phrased for what it actually establishes:
 *
 *   both located, different  the strong case — the word moved between subjects
 *   both located, same       the word stayed in its subject and changed how it
 *                            is talked about; a real and different finding
 *   one located              partial; says what it can and no more
 *   neither located          says nothing, rather than inventing something
 */
export function describeSenseShift(
  beforeCollocates: string[],
  afterCollocates: string[],
  topics: NamedTopic[],
): SenseShift {
  const before = locateSense(beforeCollocates, topics);
  const after = locateSense(afterCollocates, topics);

  const sameSubject =
    before.topicId !== null && before.topicId === after.topicId;

  let description: string;

  if (before.topicName && after.topicName && !sameSubject) {
    description = `Moved from “${before.topicName}” to “${after.topicName}”.`;
  } else if (sameSubject) {
    description =
      `Still about “${before.topicName}”, but described in different words — ` +
      `the subject held and the vocabulary around it changed.`;
  } else if (after.topicName) {
    description = `Now sits in “${after.topicName}”; its earlier use does not match any current subject.`;
  } else if (before.topicName) {
    description = `Was used in “${before.topicName}”; its current use does not match any current subject.`;
  } else {
    description = "Neither use matches a tracked subject closely enough to name.";
  }

  return { before, after, description, sameSubject };
}
