/**
 * Presentation and identity helpers for the topic model.
 *
 * The model itself — contextual document embeddings, register erasure, and a
 * k-means whose rows carry topic identity across windows — is in
 * pipeline/topics.py. What stays in TypeScript is what the worker does with
 * its output: turning keywords into readable, distinct labels, scoring a
 * topic's coherence against the window's documents, and recognising a topic
 * that retired and came back.
 */

/**
 * Composite-key separator.
 *
 * U+0000 cannot occur in extracted text, so a key built by joining parts with
 * it can never collide with a key whose parts happen to contain the separator.
 * Written as an escape rather than a literal byte, which would be invisible in
 * review.
 */
const KEY_SEPARATOR = "\u0000";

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

/**
 * Make every label in a model distinct.
 *
 * Two topics can genuinely share their leading terms while differing further
 * down — near-duplicate topics are a normal outcome when `k` is set higher than
 * the corpus supports. Since the label carries topic
 * identity across time windows, colliding labels would merge two distinct
 * topics into one row and make both timelines wrong.
 *
 * Collisions are resolved by extending the label with the highest-weighted term
 * not already in it, which keeps the label descriptive rather than appending a
 * meaningless counter.
 */
/**
 * Turn the Python model's per-topic keywords into labelled descriptors.
 *
 * The model runs in Python, but naming a topic does not.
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
  // A topic with documents but no word distinctive of them: a real outcome
  // for a diffuse group, and saying so is better than inventing a name.
  if (topTerms.length === 0) return "(no clear subject)";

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

/**
 * Match freshly fitted topics against topics already stored in the database.
 *
 * Used only for rows no live topic owns, so that a topic which retired and came
 * back is recognised rather than duplicated. Row ownership carries identity
 * otherwise; see the topics stage.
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
