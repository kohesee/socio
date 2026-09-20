/**
 * Stage 5 · Grassroots lexicon maintenance.
 *
 * Finds vocabulary that the public uses and official communication does not,
 * scores it, and tracks the moment a term crosses from one register into the
 * other.
 *
 * The crossing is the finding this stage exists for. A term appearing first in
 * grassroots talk and later in state communication is the platform's central
 * observable: language moving upward from the public into the institution.
 */

import { logOddsRatio } from "@/lib/nlp/metrics";
import { ngrams, tokenStrings } from "@/lib/nlp/tokenize";
import { EXCLUDED_FROM_LEXICON, stopwordsFor } from "@/lib/nlp/stopwords";
import { isAdmissiblePhrase, suppressPhraseComponents } from "@/lib/nlp/phrases";
import type { AuthorType } from "@/lib/supabase/types";
import {
  type PipelineContext,
  type StageResult,
  runStage,
  toDateString,
  windowEnd,
  windowStart,
} from "../context";

/** Terms occurring fewer times than this in the window are not tracked. */
const MIN_OCCURRENCES = 5;

/**
 * Minimum log-odds z-score before a term counts as grassroots vocabulary.
 * 1.96 is the conventional two-tailed 5% threshold.
 */
const MIN_Z_SCORE = 1.96;

/** Cap on how many terms a single run will add or update. */
const MAX_TERMS = 300;

interface RegisterCounts {
  state: Map<string, number>;
  grassroots: Map<string, number>;
  stateDocuments: number;
  grassrootsDocuments: number;
}

async function countByRegister(
  context: PipelineContext,
  start: Date,
  end: Date,
): Promise<RegisterCounts> {
  const stopwords = stopwordsFor("register-comparison");
  const pageSize = 1000;

  const counts: RegisterCounts = {
    state: new Map(),
    grassroots: new Map(),
    stateDocuments: 0,
    grassrootsDocuments: 0,
  };

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await context.db
      .from("digital_content_master")
      .select("content_text, author_type")
      .gte("publish_date", start.toISOString())
      .lt("publish_date", end.toISOString())
      .not("processed_at", "is", null)
      .in("author_type", ["state", "grassroots"])
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(`could not load register counts: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data) {
      const register = row.author_type as AuthorType;
      const target = register === "state" ? counts.state : counts.grassroots;

      if (register === "state") counts.stateDocuments++;
      else counts.grassrootsDocuments++;

      const unigrams = tokenStrings(row.content_text, { extraStopwords: stopwords });

      // Bigrams matter here — a great many grassroots coinages are two words —
      // but only the ones that look like noun phrases. See nlp/phrases.ts for
      // why "occurred together frequently" is not evidence of "is a thing".
      const bigrams = ngrams(unigrams, 2).filter(isAdmissiblePhrase);

      for (const term of [...unigrams, ...bigrams]) {
        if (EXCLUDED_FROM_LEXICON.has(term)) continue;
        target.set(term, (target.get(term) ?? 0) + 1);
      }
    }

    if (data.length < pageSize) break;
  }

  return counts;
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

    const counts = await countByRegister(context, targetStart, targetEnd);

    // Both registers must be represented. A window with no official
    // communication makes every public word look distinctively grassroots,
    // which is an artefact of the collection schedule, not of language.
    if (counts.stateDocuments === 0 || counts.grassrootsDocuments === 0) {
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message:
          `window ${toDateString(targetStart)} has ${counts.stateDocuments} state and ` +
          `${counts.grassrootsDocuments} grassroots documents — both registers are required`,
      };
    }

    // Grassroots as group A, so a positive z means "distinctively public".
    const ranked = logOddsRatio(counts.grassroots, counts.state);

    const admitted = ranked.filter(
      (r) => r.zScore >= MIN_Z_SCORE && r.countA >= MIN_OCCURRENCES,
    );

    /*
     * Drop unigrams that only exist because they are part of a phrase already
     * on the list. "queue fatigue" is the coinage; listing "queue", "fatigue"
     * and "queue fatigue" as three separate discoveries triples the apparent
     * finding and pushes genuinely distinct terms off the end of the table.
     */
    const grassrootsTerms = suppressPhraseComponents(
      admitted.map((r) => ({ ...r, count: r.countA })),
    ).slice(0, MAX_TERMS);

    if (grassrootsTerms.length === 0) {
      return {
        processed: 0,
        failed: 0,
        message: "no term met the distinctiveness threshold this window",
      };
    }

    const windowDate = toDateString(targetStart);

    const { data: existing, error: readError } = await context.db
      .from("grassroot_lexicon_master")
      .select("lexicon_id, term, occurrence_count, first_detected_date, adopted_by_state_on")
      .in("term", grassrootsTerms.map((t) => t.term));

    if (readError) throw new Error(`lexicon read failed: ${readError.message}`);

    const existingByTerm = new Map((existing ?? []).map((row) => [row.term, row]));

    // Where each term is actually used (feature F06, and the specification's
    // "regional lexicon mapping" KPI).
    //
    // The region column has existed since migration 05 and was null on every
    // row, because this stage passed a literal null and nothing ever noticed —
    // the column being present made the feature look supported. Documents
    // inherit a region from their source, so a term's region is the region
    // whose documents use it most.
    //
    // A term is only attributed when one region clearly dominates. A word used
    // evenly across regions is not regional vocabulary, it is just vocabulary,
    // and labelling it with whichever region happened to be one document ahead
    // would manufacture a regional finding out of a tie.
    const regionByTerm = await mapTermRegions(
      context,
      grassrootsTerms.map((t) => t.term),
      targetStart,
      targetEnd,
    );

    const rows = grassrootsTerms.map((entry) => {
      const previous = existingByTerm.get(entry.term);
      const occurrenceCount = (previous?.occurrence_count ?? 0) + entry.countA;

      return {
        term: entry.term,
        language: "en",
        region: regionByTerm.get(entry.term) ?? null,
        first_detected_date: previous?.first_detected_date ?? windowDate,
        last_seen_date: windowDate,
        // Distinctiveness × log-damped volume. Ranking on z alone surfaces rare
        // oddities; on count alone it surfaces words both registers use.
        popularity_score: Number((entry.zScore * Math.log1p(entry.countA)).toFixed(4)),
        occurrence_count: occurrenceCount,
        adopted_by_state_on: previous?.adopted_by_state_on ?? null,
      };
    });

    const { error: writeError } = await context.db
      .from("grassroot_lexicon_master")
      .upsert(rows, { onConflict: "term,language,region" });

    if (writeError) throw new Error(`lexicon write failed: ${writeError.message}`);

    // Dated by the window, not by wall-clock "today". During a backfill those
    // differ by weeks, and stamping a historical adoption with today's date
    // would collapse the very chronology this stage exists to establish.
    const adopted = await detectStateAdoption(context, counts, windowDate);
    await raiseEmergenceAlerts(context, grassrootsTerms, existingByTerm);

    return {
      processed: rows.length,
      failed: 0,
      message:
        `window ${windowDate} · ${rows.length} grassroots terms · ${adopted} newly adopted by the state · ` +
        `top: ${grassrootsTerms.slice(0, 3).map((t) => t.term).join(", ")}`,
    };
  });
}

/**
 * Mark terms that have crossed from grassroots into official language.
 *
 * The test is deliberately strict: the term must already be tracked as
 * grassroots vocabulary, must not already be marked adopted, and must now occur
 * in state communication at least `MIN_OCCURRENCES` times. A single passing
 * mention in one press release is not adoption, and recording it as such would
 * make the platform's headline finding trivially easy to trigger.
 */
async function detectStateAdoption(
  context: PipelineContext,
  counts: RegisterCounts,
  windowDate: string,
): Promise<number> {
  const stateTermsUsed = [...counts.state.entries()]
    .filter(([, count]) => count >= MIN_OCCURRENCES)
    .map(([term]) => term);

  if (stateTermsUsed.length === 0) return 0;

  const { data: candidates, error } = await context.db
    .from("grassroot_lexicon_master")
    .select("lexicon_id, term, first_detected_date")
    .is("adopted_by_state_on", null)
    // The term must have been established as public vocabulary in an *earlier*
    // window. Without this, a word that simply entered the corpus this week in
    // both registers at once would be recorded as a grassroots coinage the
    // state adopted — a crossing that never happened.
    .lt("first_detected_date", windowDate)
    .in("term", stateTermsUsed.slice(0, 500));

  if (error) {
    context.log(`[lexicon] adoption lookup failed: ${error.message}`);
    return 0;
  }
  if (!candidates || candidates.length === 0) return 0;

  const { error: updateError } = await context.db
    .from("grassroot_lexicon_master")
    .update({ adopted_by_state_on: windowDate })
    .in("lexicon_id", candidates.map((c) => c.lexicon_id));

  if (updateError) {
    context.log(`[lexicon] adoption update failed: ${updateError.message}`);
    return 0;
  }

  const alerts = candidates.slice(0, 20).map((candidate) => ({
    trigger_type: "narrative_divergence" as const,
    title: `"${candidate.term}" has entered official language`,
    description:
      `First observed in public discourse on ${candidate.first_detected_date}; ` +
      `now appearing in state communication at least ${MIN_OCCURRENCES} times this window.`,
    severity: "info" as const,
    subject_term: candidate.term,
  }));

  if (alerts.length > 0) {
    const { error: alertError } = await context.db.from("real_time_alert").insert(alerts);
    if (alertError) context.log(`[lexicon] adoption alert failed: ${alertError.message}`);
  }

  return candidates.length;
}

/** Alert on vocabulary appearing for the first time with real volume behind it. */
async function raiseEmergenceAlerts(
  context: PipelineContext,
  terms: Array<{ term: string; zScore: number; countA: number }>,
  existing: Map<string, unknown>,
): Promise<void> {
  const emerging = terms
    .filter((t) => !existing.has(t.term) && t.countA >= 20 && t.zScore >= 3)
    .slice(0, 10);

  if (emerging.length === 0) return;

  const { error } = await context.db.from("real_time_alert").insert(
    emerging.map((t) => ({
      trigger_type: "emerging_terminology" as const,
      title: `New public vocabulary: "${t.term}"`,
      description:
        `Appeared ${t.countA} times in grassroots sources this window with a ` +
        `distinctiveness score of ${t.zScore.toFixed(1)}, and is effectively absent ` +
        `from official communication.`,
      severity: "low" as const,
      subject_term: t.term,
      metric_value: t.zScore,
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
