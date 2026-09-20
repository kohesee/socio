/**
 * Phrase admissibility.
 *
 * Bigrams are built by pairing adjacent surviving tokens, which means most of
 * them are not phrases at all — they are two words that happened to sit next to
 * each other across a syntactic boundary. `cut without`, `digging started`,
 * `else dealing`, `announcements will`, `grievances may`: every one of those
 * appeared in the knowledge graph and the vocabulary tables, and none of them is
 * a concept anybody would name.
 *
 * The problem is not the bigram extractor. It is that "occurred together
 * frequently" was being treated as sufficient evidence of "is a thing". It is
 * not. This module supplies the missing test.
 *
 * The rule is deliberately conservative: a bigram is admissible as a *named
 * concept* only if it looks like a noun phrase — no verb or modal at either
 * edge, no preposition or conjunction anywhere, no bare adverb. Rejecting a real
 * phrase costs one row in a table. Admitting a fragment puts nonsense in front
 * of a researcher and undermines every real finding beside it.
 */

/**
 * Words that cannot begin or end a noun phrase.
 *
 * Mostly verbs, modals and particles. These survive stopword filtering because
 * they carry lexical content in isolation — `raised`, `cut`, `handles` are real
 * words — but a bigram hinged on one of them is a clause fragment.
 */
const PHRASE_BOUNDARY_WORDS = new Set([
  // modals and auxiliaries
  "will", "would", "shall", "should", "may", "might", "must", "can", "could",
  "is", "are", "was", "were", "be", "been", "being", "has", "have", "had",
  "do", "does", "did", "am",

  // prepositions and conjunctions that a stopword list aimed at content words
  // does not always catch
  "without", "within", "towards", "toward", "upon", "onto", "into", "onto",
  "across", "along", "among", "amongst", "beside", "besides", "beyond",
  "despite", "during", "except", "inside", "outside", "regarding", "concerning",
  "throughout", "underneath", "versus", "via", "per", "than", "unless",
  "whether", "although", "though", "because", "since", "until", "while",

  // high-frequency verbs that routinely end up at a bigram edge
  "cut", "cuts", "handles", "handle", "handled", "raised", "raise", "raises",
  "started", "start", "starts", "starting", "marked", "mark", "marks",
  "dealing", "deal", "deals", "dealt", "expanded", "expand", "expands",
  "resolved", "resolve", "resolves", "commissioned", "commission",
  "sanctioned", "sanction", "sanctions", "committed", "commit", "commits",
  "noted", "note", "notes", "said", "says", "say", "told", "tell", "tells",
  "reported", "report", "reports", "confirmed", "confirm", "confirms",
  "received", "receive", "receives", "provided", "provide", "provides",
  "continue", "continues", "continued", "remain", "remains", "remained",
  "include", "includes", "included", "following", "follow", "follows",
  "coming", "come", "comes", "going", "goes", "gone", "went",
  "taken", "takes", "take", "took", "given", "gives", "give", "gave",
  "made", "makes", "make", "making", "done", "doing",
  "appearing", "appear", "appears", "appeared",
  "stays", "stay", "stayed", "staying",
  "suggested", "suggest", "suggests",
  "promised", "promise", "promises",
  "paying", "pay", "pays", "paid",
  "fixed", "fix", "fixes", "fixing",
  "working", "work", "works", "worked",
  "waiting", "wait", "waits", "waited",

  // bare adverbs and degree words
  "fully", "partly", "largely", "wholly", "merely", "simply", "purely",
  "relevant", "relevantly", "duly", "hereby", "thereby", "accordingly",
  "twice", "once", "also", "again", "still", "yet", "else", "even",
  "very", "quite", "rather", "somewhat", "highly", "deeply",
]);

/**
 * Words that disqualify a bigram anywhere in it, not just at an edge.
 *
 * A phrase containing one of these spans a clause boundary by construction.
 */
const PHRASE_INTERNAL_BLOCKERS = new Set([
  "and", "or", "but", "nor", "if", "then", "so", "that", "which", "who",
  "whom", "whose", "what", "when", "where", "why", "how",
  "not", "no", "never",
]);

/**
 * Is this multi-word term plausibly a named concept?
 *
 * Single words always pass — this is a phrase test, not a content-word test.
 * Callers wanting to filter unigrams should use the stopword list.
 */
export function isAdmissiblePhrase(term: string): boolean {
  const words = term.trim().toLowerCase().split(/\s+/);
  if (words.length < 2) return true;

  // Three-plus-word terms are not produced by the bigram extractor, so anything
  // that long came from a structural rule (a capitalised span) and has already
  // earned its place.
  if (words.length > 2) return true;

  const [first, last] = words;

  if (PHRASE_BOUNDARY_WORDS.has(first) || PHRASE_BOUNDARY_WORDS.has(last)) return false;
  if (words.some((w) => PHRASE_INTERNAL_BLOCKERS.has(w))) return false;

  // An -ing or -ed word at either edge is almost always a participle acting as
  // a verb here, not an adjective. `digging started`, `announcements will`.
  if (/(?:ing|ed)$/.test(first) && !ADJECTIVAL_PARTICIPLES.has(first)) return false;
  if (/(?:ing|ed)$/.test(last) && !ADJECTIVAL_PARTICIPLES.has(last)) return false;

  // Two-letter fragments are tokenisation debris.
  if (words.some((w) => w.length < 3)) return false;

  return true;
}

/**
 * Participles that genuinely function as modifiers in this domain, and so are
 * allowed at a phrase edge despite their ending.
 */
const ADJECTIVAL_PARTICIPLES = new Set([
  "drinking", "housing", "training", "building", "planning", "funding",
  "banking", "flooding", "polling", "voting", "ageing", "aging",
  "elected", "affected", "displaced", "unpaid", "delayed", "damaged",
  "skilled", "unskilled", "licensed", "registered", "designated",
]);

/**
 * Drop unigrams that only ever occur inside an admitted phrase.
 *
 * `queue fatigue` is the coinage; `queue` and `fatigue` on their own are
 * artefacts of having indexed its parts. Listing all three as separate
 * "emerging vocabulary" triples the apparent finding and pushes real terms off
 * the end of the table.
 *
 * A component is kept when it also appears independently often enough to stand
 * on its own — `water` is a component of `water supply` and is also a word
 * people use by itself.
 */
export function suppressPhraseComponents<T extends { term: string; count: number }>(
  terms: T[],
  independenceRatio = 1.5,
): T[] {
  const byTerm = new Map(terms.map((t) => [t.term, t]));
  const suppressed = new Set<string>();

  for (const entry of terms) {
    const words = entry.term.split(/\s+/);
    if (words.length < 2) continue;

    for (const word of words) {
      const component = byTerm.get(word);
      if (!component) continue;

      // The component's count includes its occurrences inside the phrase, so a
      // component that is almost entirely explained by the phrase has a count
      // close to the phrase's own.
      if (component.count < entry.count * independenceRatio) {
        suppressed.add(word);
      }
    }
  }

  return terms.filter((t) => !suppressed.has(t.term));
}

/**
 * Normalise an entity name for display and de-duplication.
 *
 * Strips a leading article, collapses whitespace, and trims trailing
 * punctuation. `The Ministry of Rural Development` and
 * `Ministry of Rural Development` are the same institution, and storing both
 * splits its mention count across two graph nodes.
 */
export function normalizeEntityName(name: string): string {
  return name
    .replace(/^\s*(?:the|a|an)\s+/i, "")
    .replace(/\s+/g, " ")
    .replace(/[.,;:]+$/, "")
    .trim();
}

/**
 * Is this entity name too generic to be a useful graph node?
 *
 * `The Ministry` and `The Department` are anaphoric references to whichever
 * institution the document already named. As graph nodes they become artificial
 * hubs: every document that mentions any ministry links to the same node, and
 * the layout puts a meaningless placeholder at the centre of the graph.
 */
export function isGenericEntityName(name: string): boolean {
  const normalised = normalizeEntityName(name).toLowerCase();
  return GENERIC_ENTITY_NAMES.has(normalised);
}

const GENERIC_ENTITY_NAMES = new Set([
  "ministry", "department", "authority", "commission", "board", "council",
  "committee", "bureau", "agency", "directorate", "secretariat",
  "government", "administration", "office", "officials", "official",
  "state", "centre", "center", "district", "region", "area", "areas",
  "citizens", "residents", "public", "people", "community",
  "scheme", "policy", "programme", "program", "project", "initiative",
  "notice", "notification", "announcement", "announcements", "statement",
]);
