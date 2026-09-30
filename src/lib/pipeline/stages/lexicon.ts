/**
 * Stage 5 · Grassroots lexicon maintenance.
 *
 * Finds vocabulary the public has started using, and tracks the moment such a
 * term crosses into official communication.
 *
 * ── What changed, and why ────────────────────────────────────────────────────
 *
 * This stage used to admit any term the public used more than the state, by
 * token log-odds over one window. On the synthetic corpus that looked right,
 * because the corpus was built so that the only public-distinctive words were
 * the planted coinages. On eight weeks of real Reddit and PIB text it admitted
 * 776 terms a week, led by `can't`, `right`, `good`, `life` and `parents` —
 * true facts about informal English, and not one of them emerging. And the
 * adoption rule then reported 144 of them "adopted by the state" (`able`,
 * `another`, `around`) because PIB used each at least five times.
 *
 * The table is "emerging public vocabulary", and emerging is a statement about
 * time. So a term is admitted when, in the public's documents:
 *
 *   1. it is rising: its share of public documents this window is significantly
 *      above its share over the previous three weeks (z ≥ 3), and
 *   2. the public, not the state, is carrying it: its share of public documents
 *      exceeds its share of official ones.
 *
 * Measured in documents, not tokens, so one long rant repeating a word thirty
 * times counts once. On the same real week (r/india subset) this admits 41 terms, led by `upi`
 * (74 documents vs 12 in the prior three weeks), `mdr`, `merchants`, `npci`
 * and `charges` — the public argument over UPI merchant charges, found without
 * being told to look for it.
 *
 * Adoption is equally a statement about time: a tracked public term is adopted
 * when official text that had not used it at all in the previous three weeks
 * now uses it in at least two releases. "The state used a common word five
 * times" is not a crossing.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import { documentLogOdds } from "@/lib/nlp/metrics";
import { ngrams, tokenStrings } from "@/lib/nlp/tokenize";
import { EXCLUDED_FROM_LEXICON, stopwordsFor } from "@/lib/nlp/stopwords";
import { isAdmissiblePhrase, suppressPhraseComponents } from "@/lib/nlp/phrases";
import { nounTerms } from "@/lib/pipeline/python";
import type { AuthorType } from "@/lib/supabase/types";
import {
  type PipelineContext,
  type StageResult,
  runStage,
  toDateString,
  windowEnd,
  windowStart,
} from "../context";

/** A term must appear in at least this many public documents this window. */
const MIN_DOCUMENTS = 5;

/**
 * Rise over the lookback, as a z-score.
 *
 * 3 rather than 1.96: thousands of terms are tested every window, and at 1.96
 * a few hundred would pass by chance alone.
 */
const MIN_RISE_Z = 3.0;

/** How far back "before" reaches, for both the rise and the adoption test. */
const LOOKBACK_DAYS = 21;

/**
 * Below this many public documents in the lookback there is no baseline to rise
 * from, and every term would look new. The first weeks of a corpus build one.
 */
const MIN_LOOKBACK_DOCUMENTS = 100;

/**
 * The lookback must also reach back this far in time.
 *
 * A document count alone was not enough: two days of real Reddit is over a
 * thousand documents, and against two days of history "especially" and
 * "personally" rose significantly, entered the lexicon, and were later
 * reported as adopted by the state.
 */
const MIN_LOOKBACK_DAYS = 14;

/** Sentences sent per candidate term for part-of-speech checking. */
const POS_CONTEXTS_PER_TERM = 12;

/** Official documents a term needs before it counts as adopted. */
const MIN_ADOPTING_DOCUMENTS = 2;

/** Cap on how many terms a single run will add or update. */
const MAX_TERMS = 200;

/** Document frequencies for one register over one span. */
interface Frequencies {
  documents: number;
  df: Map<string, number>;
}

interface Spans {
  current: { state: Frequencies; grassroots: Frequencies };
  lookback: { state: Frequencies; grassroots: Frequencies };
  /** This window's public texts, for sampling a term's contexts. */
  publicTexts: string[];
  /** The earliest document in the lookback, or null if it is empty. */
  earliestLookback: Date | null;
}

function empty(): Frequencies {
  return { documents: 0, df: new Map() };
}

/**
 * Load the window and its lookback in one pass, as document frequencies.
 *
 * One query over [lookbackStart, end) split client-side, rather than two, so
 * the two spans are counted by identical code from one consistent read.
 */
async function loadSpans(
  context: PipelineContext,
  lookbackStart: Date,
  start: Date,
  end: Date,
): Promise<Spans> {
  const stopwords = stopwordsFor("register-comparison");
  const pageSize = 1000;
  const spans: Spans = {
    current: { state: empty(), grassroots: empty() },
    lookback: { state: empty(), grassroots: empty() },
    publicTexts: [],
    earliestLookback: null,
  };

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await context.db
      .from("digital_content_master")
      .select("content_id, content_text, author_type, publish_date")
      .gte("publish_date", lookbackStart.toISOString())
      .lt("publish_date", end.toISOString())
      // English only: see ANALYSIS_LANGUAGE.
      .eq("language", ANALYSIS_LANGUAGE)
      .not("processed_at", "is", null)
      .in("author_type", ["state", "grassroots"])
      // A total order, or OFFSET paging can skip and repeat rows.
      .order("content_id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(`could not load register counts: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data) {
      const register = row.author_type as Extract<AuthorType, "state" | "grassroots">;
      const published = new Date(row.publish_date);
      const inCurrent = published >= start;
      const target = (inCurrent ? spans.current : spans.lookback)[register];
      target.documents++;
      if (inCurrent && register === "grassroots") spans.publicTexts.push(row.content_text);
      if (!inCurrent && (!spans.earliestLookback || published < spans.earliestLookback)) {
        spans.earliestLookback = published;
      }

      const unigrams = tokenStrings(row.content_text, { extraStopwords: stopwords });
      // Bigrams matter — many coinages are two words — but only the ones that
      // look like noun phrases. See nlp/phrases.ts.
      const bigrams = ngrams(unigrams, 2).filter(isAdmissiblePhrase);

      for (const term of new Set([...unigrams, ...bigrams])) {
        if (EXCLUDED_FROM_LEXICON.has(term)) continue;
        target.df.set(term, (target.df.get(term) ?? 0) + 1);
      }
    }

    if (data.length < pageSize) break;
  }

  return spans;
}

interface Emerging {
  term: string;
  /** Rise over the lookback. */
  riseZ: number;
  /** Public over state, positive when the public carries it. */
  registerZ: number;
  documents: number;
  previousDocuments: number;
  count: number;
}

function findEmerging(spans: Spans): Emerging[] {
  const now = spans.current.grassroots;
  const before = spans.lookback.grassroots;
  const state = spans.current.state;
  const out: Emerging[] = [];

  for (const [term, documents] of now.df) {
    if (documents < MIN_DOCUMENTS) continue;
    const previousDocuments = before.df.get(term) ?? 0;
    const riseZ = documentLogOdds(documents, now.documents, previousDocuments, before.documents);
    if (riseZ < MIN_RISE_Z) continue;
    const registerZ = documentLogOdds(documents, now.documents, state.df.get(term) ?? 0, state.documents);
    if (registerZ <= 0) continue;
    out.push({ term, riseZ, registerZ, documents, previousDocuments, count: documents });
  }

  return out.sort((a, b) => b.riseZ - a.riseZ);
}

export async function lexiconStage(
  context: PipelineContext,
  options: { targetWindowStart?: Date } = {},
): Promise<StageResult> {
  return runStage(context, "lexicon", async () => {
    const { windowDays, windowStepDays } = context.config;

    // `targetWindowStart` lets the backfill replay history window by window.
    // That ordering is what makes grassroots→state adoption observable at all:
    // a term has to be recorded as public vocabulary in an earlier window
    // before its later appearance in official text can be recognised as the
    // institution taking it up.
    const liveStart = windowStart(new Date(), windowDays, windowStepDays);
    const targetStart =
      options.targetWindowStart ?? new Date(liveStart.getTime() - windowDays * 86_400_000);
    const targetEnd = windowEnd(targetStart, windowDays);
    const lookbackStart = new Date(targetStart.getTime() - LOOKBACK_DAYS * 86_400_000);

    const spans = await loadSpans(context, lookbackStart, targetStart, targetEnd);
    const { current, lookback } = spans;

    // Both registers must be represented. A window with no official
    // communication makes every public word look distinctively grassroots,
    // which is an artefact of the collection schedule, not of language.
    if (current.state.documents === 0 || current.grassroots.documents === 0) {
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message:
          `window ${toDateString(targetStart)} has ${current.state.documents} state and ` +
          `${current.grassroots.documents} grassroots documents — both registers are required`,
      };
    }

    const lookbackDays = spans.earliestLookback
      ? (targetStart.getTime() - spans.earliestLookback.getTime()) / 86_400_000
      : 0;
    if (lookback.grassroots.documents < MIN_LOOKBACK_DOCUMENTS || lookbackDays < MIN_LOOKBACK_DAYS) {
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message:
          `window ${toDateString(targetStart)}: building a baseline — ${lookback.grassroots.documents} ` +
          `public documents over ${lookbackDays.toFixed(1)} days of history ` +
          `(need ${MIN_LOOKBACK_DOCUMENTS} over ${MIN_LOOKBACK_DAYS})`,
      };
    }

    const windowDate = toDateString(targetStart);

    // Adoption is checked before this window's terms are written, so a term
    // cannot be admitted and adopted in the same window.
    const adopted = await detectStateAdoption(context, spans, targetStart, windowDate);

    /*
     * Drop unigrams that only exist because they are part of a phrase already
     * on the list. "queue fatigue" is the coinage; listing "queue", "fatigue"
     * and "queue fatigue" as three separate discoveries triples the apparent
     * finding and pushes genuinely distinct terms off the end of the table.
     */
    const grassrootsTerms = suppressPhraseComponents(
      await keepNouns(context, findEmerging(spans), spans.publicTexts),
    ).slice(0, MAX_TERMS);

    if (grassrootsTerms.length === 0) {
      return {
        processed: 0,
        failed: 0,
        message: `window ${windowDate} · no public term rose significantly · ${adopted} adopted by the state`,
      };
    }

    const { data: existing, error: readError } = await context.db
      .from("grassroot_lexicon_master")
      .select("lexicon_id, term, occurrence_count, first_detected_date, adopted_by_state_on")
      .in("term", grassrootsTerms.map((t) => t.term));

    if (readError) throw new Error(`lexicon read failed: ${readError.message}`);

    const existingByTerm = new Map((existing ?? []).map((row) => [row.term, row]));

    // Where each term is actually used (feature F06, and the specification's
    // "regional lexicon mapping" KPI). A term is only attributed when one region
    // clearly dominates; see mapTermRegions.
    const regionByTerm = await mapTermRegions(
      context,
      grassrootsTerms.map((t) => t.term),
      targetStart,
      targetEnd,
    );

    const rows = grassrootsTerms.map((entry) => {
      const previous = existingByTerm.get(entry.term);

      return {
        term: entry.term,
        language: "en",
        region: regionByTerm.get(entry.term) ?? null,
        first_detected_date: previous?.first_detected_date ?? windowDate,
        last_seen_date: windowDate,
        // How sharply it rose × log-damped reach.
        popularity_score: Number((entry.riseZ * Math.log1p(entry.documents)).toFixed(4)),
        // Documents, summed over the windows in which the term was emerging.
        occurrence_count: (previous?.occurrence_count ?? 0) + entry.documents,
        adopted_by_state_on: previous?.adopted_by_state_on ?? null,
      };
    });

    const { error: writeError } = await context.db
      .from("grassroot_lexicon_master")
      .upsert(rows, { onConflict: "term,language,region" });

    if (writeError) throw new Error(`lexicon write failed: ${writeError.message}`);

    await raiseEmergenceAlerts(context, grassrootsTerms, existingByTerm);

    return {
      processed: rows.length,
      failed: 0,
      message:
        `window ${windowDate} · ${rows.length} emerging public terms · ${adopted} newly adopted by the state · ` +
        `top: ${grassrootsTerms.slice(0, 3).map((t) => `${t.term} (${t.documents} docs vs ${t.previousDocuments} in prior ${LOOKBACK_DAYS}d)`).join(", ")}`,
    };
  });
}

/**
 * Single-word candidates that are not nouns are dropped; phrases pass.
 *
 * Each word is tagged in a sample of the sentences it actually occurred in
 * this window. If the AI service is unreachable the list passes unfiltered and
 * the stage says so — a noisier lexicon, not an empty one.
 */
async function keepNouns(
  context: PipelineContext,
  terms: Emerging[],
  publicTexts: string[],
): Promise<Emerging[]> {
  const words = terms.filter((t) => !t.term.includes(" ")).map((t) => t.term);
  if (words.length === 0) return terms;

  const contexts: Record<string, string[]> = {};
  const pending = new Set(words);
  for (const text of publicTexts) {
    if (pending.size === 0) break;
    const lower = text.toLowerCase();
    for (const word of pending) {
      if (!new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)) continue;
      const sentence = lower.split(/(?<=[.!?])\s+|\n+/).find((s) => s.includes(word)) ?? lower;
      (contexts[word] ??= []).push(sentence.slice(0, 400));
      if (contexts[word].length >= POS_CONTEXTS_PER_TERM) pending.delete(word);
    }
  }

  try {
    const nouns = new Set(await nounTerms(contexts));
    return terms.filter((t) => t.term.includes(" ") || nouns.has(t.term));
  } catch (error) {
    context.log(`[lexicon] part-of-speech check unavailable, keeping all candidates: ${
      error instanceof Error ? error.message : String(error)}`);
    return terms;
  }
}

/**
 * Mark tracked public terms that official communication has just taken up.
 *
 * All three must hold: the term was admitted as emerging public vocabulary in
 * an earlier window; official text never used it from three weeks before the
 * public first did until now; and it now appears in at least two official
 * documents. The middle condition is what makes this a crossing rather than
 * coincidence. Checking only the last three weeks was not enough: official
 * releases are sampled, and a term the state uses routinely (`upi` — a
 * government product) can go three weeks unsampled.
 */
async function detectStateAdoption(
  context: PipelineContext,
  spans: Spans,
  targetStart: Date,
  windowDate: string,
): Promise<number> {
  const stateNow = spans.current.state.df;
  const stateBefore = spans.lookback.state.df;

  const taken = [...stateNow.entries()]
    .filter(([term, documents]) => documents >= MIN_ADOPTING_DOCUMENTS && !stateBefore.has(term))
    .map(([term]) => term);

  if (taken.length === 0) return 0;

  const candidates: Array<{ lexicon_id: string; term: string; first_detected_date: string }> = [];
  // Chunked: a newly used official term list can run to hundreds, and an
  // `in` filter that long overflows the request URL.
  for (let i = 0; i < taken.length; i += 200) {
    const { data, error } = await context.db
      .from("grassroot_lexicon_master")
      .select("lexicon_id, term, first_detected_date")
      .is("adopted_by_state_on", null)
      .lt("first_detected_date", windowDate)
      .in("term", taken.slice(i, i + 200));

    if (error) {
      context.log(`[lexicon] adoption lookup failed: ${error.message}`);
      return 0;
    }
    candidates.push(...(data ?? []));
  }

  if (candidates.length === 0) return 0;

  // Official usage from three weeks before the earliest candidate's public
  // debut up to this window. Official text is a few hundred documents a week,
  // so reading it all is cheap.
  const earliest = candidates.reduce((min, c) => (c.first_detected_date < min ? c.first_detected_date : min), windowDate);
  const historyStart = new Date(new Date(earliest).getTime() - LOOKBACK_DAYS * 86_400_000);
  const officialBefore = await stateDocumentFrequency(context, historyStart, targetStart, candidates.map((c) => c.term));
  const crossed = candidates.filter((c) => (officialBefore.get(c.term) ?? 0) === 0);
  if (crossed.length === 0) return 0;

  const { error: updateError } = await context.db
    .from("grassroot_lexicon_master")
    .update({ adopted_by_state_on: windowDate })
    .in("lexicon_id", crossed.map((c) => c.lexicon_id));

  if (updateError) {
    context.log(`[lexicon] adoption update failed: ${updateError.message}`);
    return 0;
  }

  const alerts = crossed.slice(0, 20).map((candidate) => ({
    trigger_type: "narrative_divergence" as const,
    title: `"${candidate.term}" has entered official language`,
    description:
      `Emerged in public discourse on ${candidate.first_detected_date}. Absent from official ` +
      `communication from ${LOOKBACK_DAYS} days before that until this window; now in ` +
      `${stateNow.get(candidate.term)} official documents this window.`,
    severity: "info" as const,
    subject_term: candidate.term,
  }));

  const { error: alertError } = await context.db.from("real_time_alert").insert(alerts);
  if (alertError) context.log(`[lexicon] adoption alert failed: ${alertError.message}`);

  return crossed.length;
}

/** How many official documents in [start, end) use each of the given terms. */
async function stateDocumentFrequency(
  context: PipelineContext,
  start: Date,
  end: Date,
  terms: string[],
): Promise<Map<string, number>> {
  const wanted = new Set(terms);
  const stopwords = stopwordsFor("register-comparison");
  const out = new Map<string, number>();
  const pageSize = 1000;

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await context.db
      .from("digital_content_master")
      .select("content_id, content_text")
      .gte("publish_date", start.toISOString())
      .lt("publish_date", end.toISOString())
      .eq("language", ANALYSIS_LANGUAGE)
      .eq("author_type", "state")
      .order("content_id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(`could not load official history: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data) {
      const unigrams = tokenStrings(row.content_text, { extraStopwords: stopwords });
      const present = new Set([...unigrams, ...ngrams(unigrams, 2)].filter((t) => wanted.has(t)));
      for (const term of present) out.set(term, (out.get(term) ?? 0) + 1);
    }
    if (data.length < pageSize) break;
  }
  return out;
}

/** Alert on vocabulary emerging for the first time with real volume behind it. */
async function raiseEmergenceAlerts(
  context: PipelineContext,
  terms: Emerging[],
  existing: Map<string, unknown>,
): Promise<void> {
  const emerging = terms
    .filter((t) => !existing.has(t.term) && t.documents >= 15 && t.riseZ >= 4)
    .slice(0, 5);

  if (emerging.length === 0) return;

  const { error } = await context.db.from("real_time_alert").insert(
    emerging.map((t) => ({
      trigger_type: "emerging_terminology" as const,
      title: `Rising in public discourse: "${t.term}"`,
      description:
        `In ${t.documents} public documents this window against ${t.previousDocuments} over the ` +
        `previous ${LOOKBACK_DAYS} days (rise z = ${t.riseZ.toFixed(1)}), and carried by the ` +
        `public rather than by official communication.`,
      severity: "low" as const,
      subject_term: t.term,
      metric_value: t.riseZ,
    })),
  );

  if (error) context.log(`[lexicon] emergence alert failed: ${error.message}`);
}

/**
 * Attribute each term to a region, where one dominates.
 *
 * Calls term_region_distribution() per term rather than scanning the corpus in
 * the worker: the match is a substring test over every document in the window,
 * which the database can do against its own pages and the worker cannot do
 * without paging the whole corpus across the wire.
 */
async function mapTermRegions(
  context: PipelineContext,
  terms: string[],
  windowStart: Date,
  windowEnd: Date,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (terms.length === 0) return out;

  const start = toDateString(windowStart);
  const end = toDateString(windowEnd);

  for (const term of terms) {
    const { data, error } = await context.db.rpc("term_region_distribution", {
      candidate: term,
      window_start: start,
      window_end: end,
    });

    if (error || !data || data.length === 0) continue;

    const rows = data as Array<{ region: string; occurrences: number }>;
    const total = rows.reduce((sum, r) => sum + Number(r.occurrences), 0);
    if (total === 0) continue;

    const leader = rows[0];
    const share = Number(leader.occurrences) / total;

    // Two thirds of a term's uses in one region, with enough uses for the
    // proportion to mean something. Below that it is shared vocabulary and is
    // left unattributed, which is a truthful outcome rather than a missing one.
    if (share >= 0.66 && total >= 5) out.set(term, leader.region);
  }

  return out;
}
