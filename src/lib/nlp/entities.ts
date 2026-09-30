/**
 * Entity extraction for the cultural knowledge graph.
 *
 * Rule-based, not a statistical NER model. The entity types the spec asks for —
 * policy, community, region, movement, concept, institution — are not the types
 * any off-the-shelf NER model emits, so a pretrained tagger would need its
 * PERSON/ORG/GPE output remapped onto them anyway, guessing at the boundaries.
 * Targeted patterns over a gazetteer are more accurate for these categories and,
 * more usefully, are inspectable: when the graph contains something odd, the
 * rule that put it there can be read.
 *
 * PERSON entities are deliberately not extracted. The spec's ethical controls
 * rule out building a picture of any private individual, and a knowledge graph
 * keyed on named people is exactly that artefact. Institutions and offices are
 * extracted; the humans occupying them are not.
 */

import type { EntityType } from "@/lib/supabase/types";
import { isAdmissiblePhrase, isGenericEntityName, normalizeEntityName } from "./phrases";
import { STOPWORDS } from "./stopwords";

/**
 * Composite-key separator.
 *
 * U+0000 cannot occur in extracted text, so a key built by joining parts with
 * it can never collide with a key whose parts happen to contain the separator.
 * Written as an escape rather than a literal byte, which would be invisible in
 * review.
 */
const KEY_SEPARATOR = "\u0000";

export interface ExtractedEntity {
  text: string;
  type: EntityType;
  /** Character offset into the source document. */
  offset: number;
  /** Rule confidence in [0, 1]. Gazetteer hits score higher than pattern hits. */
  confidence: number;
}

/**
 * Suffixes that mark an institution. Matched against the final word of a
 * capitalised span.
 */
const INSTITUTION_SUFFIXES = new Set([
  "ministry", "department", "commission", "authority", "board", "council",
  "committee", "bureau", "agency", "directorate", "secretariat", "tribunal",
  "corporation", "trust", "institute", "university", "college", "assembly",
  "parliament", "court", "bank", "association", "federation", "union",
]);

/** Words that signal the span is a policy instrument. */
const POLICY_MARKERS = new Set([
  "act", "bill", "scheme", "policy", "mission", "yojana", "abhiyan",
  "programme", "program", "initiative", "ordinance", "amendment", "rule",
  "rules", "regulation", "regulations", "guidelines", "framework", "plan",
]);

/** Words that signal collective action. */
const MOVEMENT_MARKERS = new Set([
  "movement", "protest", "protests", "andolan", "morcha", "strike",
  "campaign", "agitation", "march", "rally", "boycott", "petition",
]);

/** Words that signal a community or constituency. */
const COMMUNITY_MARKERS = new Set([
  "community", "communities", "farmers", "workers", "students", "residents",
  "villagers", "citizens", "traders", "vendors", "labourers", "laborers",
  "artisans", "fishermen", "weavers", "youth", "elders", "collective",
  "association", "sangathan", "samiti", "panchayat",
]);

/** Words that signal a place. */
const REGION_MARKERS = new Set([
  "district", "state", "city", "village", "town", "region", "province",
  "taluk", "tehsil", "block", "ward", "constituency", "zone", "belt",
  "valley", "coast", "hills", "plateau", "basin",
]);

/**
 * A capitalised span: one or more capitalised words, optionally joined by short
 * lowercase connectives ("of", "for", "and") that routinely appear inside
 * proper names like "Ministry of Rural Development".
 */
const CAPITALISED_SPAN =
  /\b[A-Z][\p{L}]*(?:[\s-](?:of|for|and|the|in|on)?[\s-]?[A-Z][\p{L}]*)*\b/gu;

/** Acronyms of 2–6 capitals, which in this corpus are almost always schemes or bodies. */
const ACRONYM = /\b[A-Z]{2,6}\b/g;

/**
 * Sentence-initial position makes capitalisation uninformative, so a span
 * starting at offset 0 of a sentence needs corroboration from a marker word
 * before it is accepted.
 */
function isSentenceInitial(text: string, offset: number): boolean {
  for (let i = offset - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === " " || ch === "\n" || ch === "\t") continue;
    return ch === "." || ch === "!" || ch === "?" || ch === "\n";
  }
  return true; // start of document
}

/** Classify a span by its marker words. Returns null when no rule fires. */
function classify(span: string): { type: EntityType; confidence: number } | null {
  const words = span.toLowerCase().split(/[\s-]+/);
  const last = words[words.length - 1];

  // Check every word, not just the last: "Farmers Protest Committee" is a
  // movement before it is an institution, and marker precedence encodes that.
  for (const word of words) {
    if (MOVEMENT_MARKERS.has(word)) return { type: "movement", confidence: 0.75 };
  }
  for (const word of words) {
    if (POLICY_MARKERS.has(word)) return { type: "policy", confidence: 0.8 };
  }
  if (INSTITUTION_SUFFIXES.has(last)) return { type: "institution", confidence: 0.85 };
  for (const word of words) {
    if (INSTITUTION_SUFFIXES.has(word)) return { type: "institution", confidence: 0.7 };
  }
  for (const word of words) {
    if (COMMUNITY_MARKERS.has(word)) return { type: "community", confidence: 0.7 };
  }
  for (const word of words) {
    if (REGION_MARKERS.has(word)) return { type: "region", confidence: 0.7 };
  }

  return null;
}

export interface ExtractOptions {
  /**
   * Terms already known to be significant — typically the document's top TF-IDF
   * keywords. Multi-word ones that no rule classified are admitted as concepts,
   * which is how the graph picks up vocabulary that has no structural marker.
   */
  salientTerms?: string[];
  /**
   * Noun phrases the POS tagger found in this document.
   *
   * When supplied these are used as the concept layer instead of filtering
   * salient terms through `isAdmissiblePhrase`. The difference is grammatical
   * rather than lexical: the tagger rejects `gateway differently` because an
   * adverb is not part of a noun phrase, where the heuristic needed a
   * hand-maintained list of adverbs — one that could never be finished, since
   * -ly is productive, and that had to carry an allowlist of -ly nouns so
   * `water supply` would survive it.
   *
   * See pipeline/entities.py. The heuristic path remains for when the AI
   * service is unavailable, so the graph degrades rather than empties.
   */
  conceptPhrases?: string[];
  /** Minimum span length in characters. Default 3. */
  minLength?: number;
}

export function extractEntities(
  text: string,
  options: ExtractOptions = {},
): ExtractedEntity[] {
  const { salientTerms = [], conceptPhrases, minLength = 3 } = options;

  const found = new Map<string, ExtractedEntity>();

  const record = (entity: ExtractedEntity) => {
    // Normalise before keying, so "The Ministry of Rural Development" and
    // "Ministry of Rural Development" resolve to one node rather than splitting
    // that institution's mention count in half.
    const name = normalizeEntityName(entity.text);
    if (name.length < minLength) return;

    // Anaphoric references — "the Ministry", "the Department" — point at
    // whichever institution the document already named. As graph nodes they
    // become artificial hubs that every document links to, putting a
    // placeholder at the centre of the layout.
    if (isGenericEntityName(name)) return;

    const key = `${name.toLowerCase()}${KEY_SEPARATOR}${entity.type}`;
    const existing = found.get(key);
    // Keep the highest-confidence sighting, and with it the earliest offset.
    if (!existing || entity.confidence > existing.confidence) {
      found.set(key, { ...entity, text: name });
    }
  };

  for (const match of text.matchAll(CAPITALISED_SPAN)) {
    const span = match[0].trim();
    const offset = match.index ?? 0;

    if (span.length < minLength) continue;

    const classified = classify(span);

    if (!classified) {
      // No marker fired. A single capitalised word at the start of a sentence
      // is just a sentence start; a multi-word capitalised span mid-sentence is
      // a proper name worth keeping as a concept.
      const isMultiWord = /[\s-]/.test(span);
      if (isMultiWord && !isSentenceInitial(text, offset) && isAdmissiblePhrase(span)) {
        record({ text: span, type: "concept", offset, confidence: 0.4 });
      }
      continue;
    }

    // A classified span at sentence start is still trustworthy, because the
    // marker word — not the capitalisation — is what identified it.
    record({ text: span, type: classified.type, offset, confidence: classified.confidence });
  }

  // Acronyms. Filtered against a short list of ordinary English capitals that
  // would otherwise flood the graph.
  const ACRONYM_STOPLIST = new Set(["I", "A", "THE", "AND", "OR", "BUT", "FOR", "NOT", "ALL", "NEW", "NOW"]);
  for (const match of text.matchAll(ACRONYM)) {
    const span = match[0];
    if (ACRONYM_STOPLIST.has(span)) continue;
    // Online writing capitalises for emphasis: LOL, WTF, IMO, NEVER. Anything
    // that is a stopword in lower case is not an institution in upper case.
    if (STOPWORDS.has(span.toLowerCase())) continue;
    record({ text: span, type: "policy", offset: match.index ?? 0, confidence: 0.35 });
  }

  /*
   * Salient multi-word keywords with no structural marker become concepts —
   * but only if they survive the phrase test.
   *
   * This path previously admitted *any* multi-word TF-IDF keyword, on the
   * reasoning that a high-weight bigram must be meaningful. It is not: the
   * bigram extractor pairs adjacent surviving tokens, so most of its output
   * spans a syntactic boundary. `cut without`, `digging started` and
   * `announcements will` all reached the knowledge graph that way, and a graph
   * full of clause fragments discredits the real entities sitting next to them.
   */
  const lowerText = text.toLowerCase();
  if (conceptPhrases) {
    // Tagged noun phrases. Already grammatical by construction, so no
    // admissibility test is applied — re-running the heuristics over them would
    // reintroduce exactly the false rejections the tagger exists to avoid.
    // A tagged phrase must also be salient in this document: at least one of
    // its words among the document's own TF-IDF keywords. Grammar says a
    // phrase is a noun phrase; it does not say the document is about it.
    // Without this, a Reddit comment contributed "last week", "good job" and
    // "whole thing" as concepts, and a real batch of 128 documents added
    // 5,600 nodes to the graph.
    const salientWords = new Set(salientTerms.flatMap((t) => t.toLowerCase().split(" ")));
    for (const phrase of conceptPhrases) {
      if (!phrase.includes(" ")) continue; // unigrams are the lexicon layer's job
      if (salientWords.size > 0 && !phrase.toLowerCase().split(" ").some((w) => salientWords.has(w))) continue;
      const offset = lowerText.indexOf(phrase.toLowerCase());
      if (offset === -1) continue;
      record({ text: phrase, type: "concept", offset, confidence: 0.75 });
    }
  } else {
    // Fallback: salient terms filtered by the phrase heuristics. Used when the
    // AI service is unreachable, so the knowledge graph degrades in quality
    // rather than going empty.
    for (const term of salientTerms) {
      if (!term.includes(" ")) continue;
      if (!isAdmissiblePhrase(term)) continue;

      const offset = lowerText.indexOf(term.toLowerCase());
      if (offset === -1) continue;
      record({ text: term, type: "concept", offset, confidence: 0.5 });
    }
  }

  // The strongest few per document. A 2,000-word press release names dozens of
  // things; the graph needs what it is about, not an index of it.
  return [...found.values()]
    .sort((a, b) => b.confidence - a.confidence || a.offset - b.offset)
    .slice(0, MAX_ENTITIES_PER_DOCUMENT)
    .sort((a, b) => a.offset - b.offset);
}

/** Entities kept per document, highest confidence first. */
const MAX_ENTITIES_PER_DOCUMENT = 12;

/**
 * Derive graph edges from entities appearing in the same document.
 *
 * Co-occurrence is weak evidence of a relationship and is labelled as such:
 * every edge produced here is `related_to` with a confidence that reflects only
 * how often the pair was seen together. Typed relations — supports, opposes —
 * require reading the sentence that links them, which this rule layer does not
 * attempt. Emitting `supports` from a co-occurrence count would be exactly the
 * automated political judgement the spec forbids.
 */
export function coOccurrenceEdges(
  entities: ExtractedEntity[],
  maxPairs = 40,
): Array<{ source: string; target: string; sourceType: EntityType; targetType: EntityType; confidence: number }> {
  // Rank by confidence so a document mentioning thirty entities contributes its
  // strongest pairs rather than an arbitrary prefix.
  const ranked = [...entities].sort((a, b) => b.confidence - a.confidence).slice(0, 12);

  const edges: Array<{
    source: string; target: string;
    sourceType: EntityType; targetType: EntityType;
    confidence: number;
  }> = [];

  for (let i = 0; i < ranked.length && edges.length < maxPairs; i++) {
    for (let j = i + 1; j < ranked.length && edges.length < maxPairs; j++) {
      const a = ranked[i];
      const b = ranked[j];
      if (a.text.toLowerCase() === b.text.toLowerCase()) continue;

      // Proximity within the document sharpens the evidence: entities in the
      // same sentence are more plausibly related than ones pages apart.
      const distance = Math.abs(a.offset - b.offset);
      const proximity = distance < 120 ? 1 : distance < 400 ? 0.7 : 0.4;

      edges.push({
        source: a.text,
        target: b.text,
        sourceType: a.type,
        targetType: b.type,
        confidence: Math.min(0.9, a.confidence * b.confidence * proximity),
      });
    }
  }

  return edges;
}
