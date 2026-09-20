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
  /**
   * A short readable name for this sense. Always present.
   *
   * The reference mockup shows two-word glosses — "Public action" becoming
   * "Online mobilization" — and this platform was instead printing eight
   * collocates, or the words "No matching subject" when no tracked topic
   * accounted for them. Both are evidence; neither is a label, and a reader
   * cannot do anything with a list of eight words in a table cell.
   *
   * The collocates *are* the sense, so a label can be derived from them rather
   * than invented: the tracked subject when one clearly fits, and otherwise the
   * two strongest collocates. "Toll bypass" is not the gloss a person would
   * write, and it is a fair description of the company the word was keeping.
   */
  label: string;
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
const MIN_COVERAGE = 0.34;

/**
 * Only the leading collocates decide which subject a sense belongs to.
 *
 * Matching against the whole neighbourhood let a topic win on the tail. The
 * clearest case: `gateway` moved to `portal, handles, request, login, work,
 * storage, ...` and was labelled "Pressure pipeline", because a water topic
 * matched `storage` and `pressure` near the bottom of the list while `portal`
 * and `login` at the top counted for no more.
 *
 * A word's sense is carried by the company it keeps *most*, so the match is
 * decided on the words that actually lead.
 */
const LEADING_COLLOCATES = 6;

/**
 * Locate a set of collocates among the known subjects.
 *
 * Scored by weighted overlap rather than raw count, so a collocate matching a
 * subject's leading term counts for more than one matching its twelfth. Returns
 * a null name rather than the least-bad subject when nothing clears the
 * threshold — "we cannot say" is a legitimate output and is rendered as such.
 */
/**
 * A two-word label from the strongest collocates.
 *
 * The second word is skipped when it adds nothing — a prefix or suffix of the
 * first, which produces labels like "Login logins" — so a single strong
 * collocate is better left alone than padded.
 */
/** Function words that must never head a sense label. */
const LABEL_FUNCTION_WORDS = new Set([
  "regarding", "concerning", "following", "including", "during", "within",
  "without", "toward", "towards", "across", "among", "amongst", "despite",
  "genuine", "described", "saying", "question", "questions", "may", "might",
  "shall", "should", "would", "could", "still", "again", "also", "quite",
  "rather", "somewhat", "else", "twice", "once", "several", "various",
]);

function labelFromCollocates(collocates: string[], term: string): string {
  const self = term.toLowerCase();

  // A word never describes itself. "Portal gateway" as the new sense of
  // "gateway" says nothing; "Portal login" does.
  // Words that are grammatical rather than topical. A label built from one
  // reads as noise — "Described differently", "Regarding drainage" — where a
  // subject should be.
  //
  // Only the *label* is filtered, not the collocate list and not the topic
  // match. Narrowing the collocates themselves was tried and made things worse:
  // the topic matcher needs the full neighbourhood to recognise a subject, and
  // starving it turned "Crossing road → Login submission" into "Toll traffic →
  // Pressure household".
  const isTopical = (word: string) =>
    !/ly$/.test(word) && !LABEL_FUNCTION_WORDS.has(word) && !/(?:ing|ed)$/.test(word);

  const usable = collocates.filter((c) => {
    const word = c.toLowerCase();
    if (word.length < 3) return false;
    if (word === self) return false;
    // Morphological relatives — gateway/gateways, login/logins — are the same
    // word for this purpose.
    if (word.startsWith(self) || self.startsWith(word)) return false;
    return isTopical(word);
  });

  if (usable.length === 0) return "Unclear";

  const first = usable[0];
  const second = usable.slice(1).find(
    (c) => !c.includes(first) && !first.includes(c) && !c.includes(" "),
  );

  const name = second ? `${first} ${second}` : first;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function locateSense(
  collocates: string[],
  topics: NamedTopic[],
  term = "",
): SenseLocation {
  if (collocates.length === 0 || topics.length === 0) {
    return { label: labelFromCollocates(collocates, term), topicName: null, topicId: null, coverage: 0 };
  }

  const leading = collocates.slice(0, LEADING_COLLOCATES);
  const collocateSet = new Set(leading.map((c) => c.toLowerCase()));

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

  if (!best) {
    return { label: labelFromCollocates(collocates, term), topicName: null, topicId: null, coverage: 0 };
  }

  const coverage = best.matched / leading.length;
  if (coverage < MIN_COVERAGE) {
    return { label: labelFromCollocates(collocates, term), topicName: null, topicId: null, coverage };
  }

  const topicName = best.topic.name;
  const repeatsTerm =
    term.length > 0 &&
    topicName.toLowerCase().split(/\s+/).some((w) => w === term.toLowerCase());

  return {
    label: repeatsTerm ? labelFromCollocates(collocates, term) : topicName,
    topicName: best.topic.name,
    topicId: best.topic.topicId,
    coverage,
  };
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
  term = "",
): SenseShift {
  const before = locateSense(beforeCollocates, topics, term);
  const after = locateSense(afterCollocates, topics, term);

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
