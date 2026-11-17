/**
 * Stage 6 · Register vocabulary within each topic.
 *
 * Answers the question the spec calls "State Narrative Mapping" and the mockup
 * drew as a shared-concepts node: **when the institution and the public discuss
 * the same thing, what does each of them call it?**
 *
 * ── Why this shape, and not word pairs ──────────────────────────────────────
 *
 * The obvious design is to pair each official term with the public term that
 * means the same thing. It was built and discarded. Embedding both registers in
 * a single space and taking each official term's nearest public neighbour is
 * sound in principle and fails in practice at this window size: measured on
 * this corpus the best cross-register similarity was 0.178 against a median of
 * 0.054, and the pairs it produced — "difficulties" ↔ "alone", "programme" ↔
 * "notice" — were noise wearing the costume of a finding. Lowering the
 * threshold would have shipped more of them.
 *
 * The correspondence the data *does* support sits one level up. Documents carry
 * a topic, so the water topic contains both registers talking about water.
 * Within it, each register's characteristic vocabulary is a well-founded
 * comparison, and the claim it makes is the honest one: **these two columns
 * describe the same subject**. Not: these words are synonyms.
 *
 * ── Method ──────────────────────────────────────────────────────────────────
 *
 * For each topic with enough documents from both registers, compute log-odds
 * with an informative prior between the two registers *restricted to that
 * topic's documents*. Restricting matters: globally, "water" is characteristic
 * of public discourse. Inside the water topic, where both sides are discussing
 * water, it is not — and what surfaces instead is the vocabulary that genuinely
 * separates how the two describe the same thing.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import { logOddsRatio } from "@/lib/nlp/metrics";
import { ngrams, tokenStrings } from "@/lib/nlp/tokenize";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import { isAdmissiblePhrase, suppressPhraseComponents } from "@/lib/nlp/phrases";
import { describeContrast, profileRegister, vocabularyOverlap } from "@/lib/nlp/register";
import type { AuthorType } from "@/lib/db/types";
import {
  type PipelineContext,
  type StageResult,
  runStage,
  toDateString,
  windowEnd,
  windowStart,
} from "../context";
import { insertRows } from "@/lib/db";

/** A topic needs this many documents from each register to be comparable. */
const MIN_DOCUMENTS_PER_REGISTER = 8;

/**
 * How many window spans back this stage reads.
 *
 * Unlike the topic timeline or the drift series, this is not a time series —
 * it is a standing characterisation of how each register describes a subject,
 * and that does not need to be recomputed weekly from one week of text.
 *
 * It also cannot be. A 7-day window splits across a dozen topics leaves roughly
 * five official documents per topic, which is below what a log-odds comparison
 * can say anything with. Four spans gives each topic enough of both registers
 * for the comparison to mean something, at the cost of blurring a
 * correspondence that changed inside the month — an acceptable trade for a
 * measure whose whole point is that it is slow-moving.
 */
const LOOKBACK_SPANS = 4;

/** Terms kept per (topic, register). */
const TERMS_PER_REGISTER = 8;

/** A term needs this many occurrences within the topic to be listed. */
const MIN_OCCURRENCES = 3;

interface TopicBucket {
  topicId: string;
  topicName: string;
  stateCounts: Map<string, number>;
  grassrootsCounts: Map<string, number>;
  stateDocuments: number;
  grassrootsDocuments: number;
  /**
   * Raw text per register, kept for the register profile.
   *
   * The profile counts pronouns and nominalisations, and a stopword list
   * removes pronouns — so the filtered token stream used for the vocabulary
   * comparison cannot be reused here.
   */
  stateText: string[];
  grassrootsText: string[];
}

export async function alignStage(
  context: PipelineContext,
  options: { targetWindowStart?: Date } = {},
): Promise<StageResult> {
  return runStage(context, "align", async () => {
    const { windowDays, windowStepDays } = context.config;

    // Anchored to the most recent window the topic stage fitted, not to today.
    // In live operation those are the same — the topic stage fits the last
    // complete window — but over a snapshot that ended weeks ago, "the four
    // spans before today" held no documents and the State vs Grassroots page
    // stayed empty.
    const live = windowStart(new Date(), windowDays, windowStepDays);
    const latest = await context.db.one<{ period: string | null }>(
      "select max(time_period)::text as period from topic_evolution_timeline",
    );
    const latestEnd = latest?.period ? windowEnd(new Date(`${latest.period}T00:00:00Z`), windowDays) : live;
    const end = options.targetWindowStart
      ? windowEnd(options.targetWindowStart, windowDays)
      : new Date(Math.min(live.getTime(), latestEnd.getTime()));
    const start = new Date(end.getTime() - LOOKBACK_SPANS * windowDays * 86_400_000);

    const stopwords = stopwordsFor("register-comparison");
    const buckets = new Map<string, TopicBucket>();
    const documents = await context.db.query<{
      content_text: string;
      author_type: AuthorType;
      topic_id: string | null;
      topic_name: string | null;
    }>(
      `select w.content_text, w.author_type, w.topic_id, t.topic_name
       from (select d.content_id, d.content_text, d.author_type,
                    (select n.topic_id from nlp_processing_result n
                     where n.content_id = d.content_id order by n.processing_date desc limit 1) as topic_id
             from digital_content_master d
             where d.publish_date >= $1 and d.publish_date < $2
               and d.processed_at is not null and d.language = $3
               and d.author_type in ('state', 'grassroots')) w
       left join topic_master t on t.topic_id = w.topic_id
       order by w.content_id`,
      [start.toISOString(), end.toISOString(), ANALYSIS_LANGUAGE],
    );

    for (const row of documents) {
      const topicId = row.topic_id;
      if (!topicId) continue; // not yet assigned a topic
      const topicName = row.topic_name;

      const bucket =
        buckets.get(topicId) ??
        {
          topicId,
          topicName: topicName ?? "(unnamed topic)",
          stateCounts: new Map<string, number>(),
          grassrootsCounts: new Map<string, number>(),
          stateDocuments: 0,
          grassrootsDocuments: 0,
          stateText: [],
          grassrootsText: [],
        };

      const register = row.author_type as AuthorType;
      if (register === "state") {
        bucket.stateDocuments++;
        bucket.stateText.push(row.content_text);
      } else {
        bucket.grassrootsDocuments++;
        bucket.grassrootsText.push(row.content_text);
      }

      const target = register === "state" ? bucket.stateCounts : bucket.grassrootsCounts;
      const unigrams = tokenStrings(row.content_text, { extraStopwords: stopwords });
      const bigrams = ngrams(unigrams, 2).filter(isAdmissiblePhrase);

      for (const term of [...unigrams, ...bigrams]) {
        target.set(term, (target.get(term) ?? 0) + 1);
      }

      buckets.set(topicId, bucket);
    }

    if (buckets.size === 0) {
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message:
          `${toDateString(start)} → ${toDateString(end)} has no topic-assigned documents — ` +
          `the topic stage has to run first`,
      };
    }

    /*
     * Register-general vocabulary, to be excluded.
     *
     * Bureaucratic prose is formulaic: "works", "noted", "region officials",
     * "district level" are characteristic of official writing in *every* topic.
     * Reported per topic they crowd out the vocabulary that is actually
     * specific to the subject, and every topic's official column comes out
     * looking identical — which tells a reader about the register, something
     * the platform already reports globally, and nothing about the subject.
     *
     * A term appearing in a register's top list for more than this fraction of
     * topics is register-general and is dropped. What remains is the
     * vocabulary that distinguishes how this register talks about *this*
     * subject, which is what the panel claims to show.
     */
    const REGISTER_GENERAL_THRESHOLD = 0.4;

    const comparable = [...buckets.values()].filter(
      (b) =>
        b.stateDocuments >= MIN_DOCUMENTS_PER_REGISTER &&
        b.grassrootsDocuments >= MIN_DOCUMENTS_PER_REGISTER,
    );

    // First pass: how many topics does each term head up, per register?
    const topicCountByTerm = { state: new Map<string, number>(), grassroots: new Map<string, number>() };

    for (const bucket of comparable) {
      for (const register of ["state", "grassroots"] as const) {
        const mine = register === "state" ? bucket.stateCounts : bucket.grassrootsCounts;
        const theirs = register === "state" ? bucket.grassrootsCounts : bucket.stateCounts;

        const top = logOddsRatio(mine, theirs)
          .filter((r) => r.zScore > 0 && r.countA >= MIN_OCCURRENCES)
          .slice(0, TERMS_PER_REGISTER * 3)
          .map((r) => r.term);

        for (const term of top) {
          const counter = topicCountByTerm[register];
          counter.set(term, (counter.get(term) ?? 0) + 1);
        }
      }
    }

    const isRegisterGeneral = (register: "state" | "grassroots", term: string) =>
      comparable.length >= 3 &&
      (topicCountByTerm[register].get(term) ?? 0) / comparable.length > REGISTER_GENERAL_THRESHOLD;

    const rows: Array<Record<string, unknown>> = [];
    let comparableTopics = 0;

    for (const bucket of buckets.values()) {
      if (
        bucket.stateDocuments < MIN_DOCUMENTS_PER_REGISTER ||
        bucket.grassrootsDocuments < MIN_DOCUMENTS_PER_REGISTER
      ) {
        // A topic only one register discusses is a real finding, but it is the
        // topic timeline's finding (register_balance), not this stage's. There
        // is no comparison to make here.
        continue;
      }

      comparableTopics++;

      for (const register of ["state", "grassroots"] as const) {
        const mine = register === "state" ? bucket.stateCounts : bucket.grassrootsCounts;
        const theirs = register === "state" ? bucket.grassrootsCounts : bucket.stateCounts;

        const ranked = logOddsRatio(mine, theirs).filter(
          (r) =>
            r.zScore > 0 &&
            r.countA >= MIN_OCCURRENCES &&
            !isRegisterGeneral(register, r.term),
        );

        const terms = suppressPhraseComponents(
          ranked.map((r) => ({ ...r, count: r.countA })),
        ).slice(0, TERMS_PER_REGISTER);

        terms.forEach((entry, index) => {
          rows.push({
            topic_id: bucket.topicId,
            register,
            term: entry.term,
            distinctiveness: Number(entry.zScore.toFixed(4)),
            occurrences: entry.countA,
            rank: index + 1,
            window_start: toDateString(start),
            window_end: toDateString(new Date(end.getTime() - 86_400_000)),
          });
        });
      }
    }

    if (rows.length === 0) {
      return {
        processed: 0,
        failed: 0,
        message:
          `${buckets.size} topics over ${toDateString(start)} → ${toDateString(end)}, none with ` +
          `at least ${MIN_DOCUMENTS_PER_REGISTER} documents from both registers`,
      };
    }

    /*
     * The stated finding, per subject.
     *
     * Two ranked word lists are evidence; on their own they leave the reader to
     * work out what the difference *is*, which most readers reasonably will not
     * do. Each contrast row turns the counts into one sentence, and stores every
     * number behind that sentence so it can be checked rather than believed.
     */
    const contrastRows = comparable.map((bucket) => {
      const official = profileRegister(bucket.stateText);
      const grassroots = profileRegister(bucket.grassrootsText);
      const overlap = vocabularyOverlap(bucket.stateCounts, bucket.grassrootsCounts);
      const finding = describeContrast(official, grassroots, overlap);

      return {
        topic_id: bucket.topicId,
        contrast_kind: finding.kind,
        summary: finding.summary,
        state_nominalisation: Number(official.nominalisationRate.toFixed(6)),
        grassroots_nominalisation: Number(grassroots.nominalisationRate.toFixed(6)),
        state_personal: Number(official.personalRate.toFixed(6)),
        grassroots_personal: Number(grassroots.personalRate.toFixed(6)),
        shared_terms: overlap.shared,
        total_terms: overlap.total,
        state_documents: bucket.stateDocuments,
        grassroots_documents: bucket.grassrootsDocuments,
        window_start: toDateString(start),
        window_end: toDateString(new Date(end.getTime() - 86_400_000)),
      };
    });

    // Replace this window's rows wholesale: they are a snapshot, and a stale
    // term sitting beside a fresh one would be indistinguishable.
    await context.db.transaction(async (tx) => {
      await tx.query("delete from topic_register_vocabulary where window_start = $1::date", [toDateString(start)]);
      await tx.query("delete from topic_register_contrast where window_start = $1::date", [toDateString(start)]);
      await insertRows(tx, "topic_register_vocabulary", rows);
      await insertRows(tx, "topic_register_contrast", contrastRows);
    });

    return {
      processed: rows.length,
      failed: 0,
      message:
        `${toDateString(start)} → ${toDateString(end)} · ${comparableTopics} of ` +
        `${buckets.size} topics had both registers · ${rows.length} terms · ` +
        `${contrastRows.filter((c) => c.contrast_kind !== "similar").length} with a stated contrast`,
    };
  });
}
