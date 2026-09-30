/**
 * Stage 3 · Dynamic topic modelling.
 *
 * Refits the topic model over the most recent complete window, matches the
 * resulting topics against the previous window's, and writes one timeline row
 * per topic.
 *
 * This runs over a whole window rather than per document, because a topic model
 * is a statement about a corpus. It is also why the stage is idempotent:
 * re-running it for the same window recomputes and overwrites that window's
 * rows rather than appending, so a worker restart mid-fit leaves no partial
 * history behind.
 */

import { ANALYSIS_LANGUAGE } from "@/lib/collectors/text";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import { fitTopicsInPython, type PythonTopicResponse } from "@/lib/pipeline/python";
import { tokenStrings } from "@/lib/nlp/tokenize";
import {
  labelTopics,
  matchToStoredTopics,
  topicCoherence,
} from "@/lib/nlp/topics";
import { aggregateSentiment } from "@/lib/nlp/sentiment";
import type { AuthorType } from "@/lib/supabase/types";
import {
  type PipelineContext,
  type StageResult,
  runStage,
  toDateString,
  previousWindow,
  windowEnd,
  windowStart,
} from "../context";
import { ensureModel } from "../models";

/** Below this a window has too little text for NMF to find structure in. */
const MIN_DOCUMENTS = 20;

interface WindowDocument {
  content_id: string;
  content_text: string;
  author_type: AuthorType;
  sentiment_score: number | null;
}

async function loadWindow(
  context: PipelineContext,
  start: Date,
  end: Date,
): Promise<WindowDocument[]> {
  // Paged, because a busy window can exceed PostgREST's row cap and silently
  // truncating the corpus would quietly change every topic.
  const pageSize = 1000;
  const documents: WindowDocument[] = [];

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await context.db
      .from("digital_content_master")
      .select("content_id, content_text, author_type, nlp_processing_result(sentiment_score)")
      .gte("publish_date", start.toISOString())
      .lt("publish_date", end.toISOString())
      // English only: see ANALYSIS_LANGUAGE.
      .eq("language", ANALYSIS_LANGUAGE)
      .not("processed_at", "is", null)
      .order("publish_date", { ascending: true })
      .order("content_id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(`could not load window: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const row of data) {
      const results = (row as unknown as { nlp_processing_result: Array<{ sentiment_score: number | null }> })
        .nlp_processing_result;
      documents.push({
        content_id: row.content_id,
        content_text: row.content_text,
        author_type: row.author_type as AuthorType,
        sentiment_score: results?.[0]?.sentiment_score ?? null,
      });
    }

    if (data.length < pageSize) break;
  }

  return documents;
}

/**
 * Fit NMF over a window's documents, on **shared vocabulary only**.
 *
 * This restriction is the difference between a topic model that discovers
 * subjects and one that rediscovers the register split.
 *
 * Official and public writing differ in almost every word that is not a subject
 * noun — one says "the outlay sanctioned for water has been fully utilised",
 * the other says "the tank stays empty". Those phrasings are the highest-weight
 * features in the matrix, so an unrestricted NMF finds *them* first and returns
 * topics like "sanctioned outlay · utilised" holding 134 official documents and
 * zero public ones. Every topic is then a register, the register_balance column
 * is ±1 by construction, and the whole state-versus-grassroots comparison has
 * nothing to compare because the two sides never land in the same topic.
 *
 * Restricting the vocabulary to terms both registers actually use removes the
 * register signal from the factorisation and leaves the subject signal, which
 * is what the topics are supposed to be. "water", "supply", "connection" are
 * kept; "sanctioned outlay" and "tanker" are not.
 *
 * The excluded vocabulary is not discarded from the platform — it is precisely
 * what the align stage reports, per topic, as each register's characteristic
 * way of describing that subject. Topics are found on what the two sides share;
 * the comparison is made on what they do not.
 *
 * Falls back to the full vocabulary when too little is shared, because a topic
 * model over forty terms is worse than one contaminated by register.
 */
/**
 * Lambda for the temporal prior.
 *
 * Deliberately modest. The corpus this platform is built for contains abrupt
 * vocabulary appearances — a word that did not exist last week is precisely the
 * event worth catching — and a heavy prior would smooth exactly those away. It
 * is set high enough that a topic keeps its identity through ordinary drift and
 * low enough that it can follow a real shift within a window or two.
 *
 * Tested: at this order of magnitude a topic still travels, while at lambda 20
 * it barely moves at all (scripts/test-dtm.ts).
 */
const EVOLUTION_RATE = 0.35;

/**
 * Spare rows kept free so a new subject has somewhere to form.
 *
 * A fixed-rank factorisation whose every row is held by a live topic cannot
 * represent topic birth — the model can only deform what it already has. The
 * first dynamic run demonstrated this precisely: every one of the twelve topics
 * tracked all thirty-five windows, which is the continuity the prior is for,
 * and not a single new topic appeared in ten weeks of corpus. Perfect stability
 * is not a good result for a platform whose stated purpose is early detection
 * of emerging concerns.
 *
 * So the rank grows with the number of live topics, leaving this many rows
 * unanchored. Blei & Lafferty's DTM has the same fixed-K limitation and answers
 * it the same way, by choosing K with room in it.
 */
const TOPIC_BIRTH_RESERVE = 3;

/**
 * What a spare row must carry before it counts as a new topic.
 *
 * Both a floor and a share, because either alone fails at one end of the corpus
 * size range: a fixed count lets a large window spawn topics from noise, and a
 * bare proportion lets a small window create one from three documents.
 */
const MIN_DOCUMENTS_FOR_NEW_TOPIC = 12;
const MIN_SHARE_FOR_NEW_TOPIC = 0.04;

/** Ceiling on the rank, so a corpus that never retires anything cannot grow without bound. */
const MAX_TOPIC_RANK_FACTOR = 2;

/** The previous window's model, projected into the current fit. */
interface TopicPrior {
  /** Topic-term matrix, rows ordered by model_row. Plain arrays: this crosses
   *  a process boundary as JSON. */
  h: number[][];
  /** Vocabulary the rows are indexed by. */
  terms: string[];
  /** Rows with no live topic, free for a new one to form in. */
  freeRows: boolean[];
}

/**
 * Fit one window, in Python.
 *
 * The modelling itself — TF-IDF, NMF, the temporal prior — now runs in
 * scikit-learn and NumPy, which is both what the specification asks for and the
 * better tool. What stays here is orchestration: loading the window, deciding
 * the rank, and persisting what comes back.
 *
 * Two things moved across with it and are worth naming, because they were the
 * hard-won parts:
 *
 *   · the register-restricted vocabulary, which is the fix for this project's
 *     deepest modelling bug — fitted on everything, the model separated
 *     documents by who wrote them rather than what they were about;
 *
 *   · the temporal prior, which scikit-learn has no notion of, since `NMF`
 *     fits one matrix and has no concept of a previous one.
 *
 * Tokenisation for *coherence* stays in TypeScript. Coherence is judged against
 * the full document text rather than the restricted view, and shipping the
 * whole corpus across the process boundary twice to compute one number would
 * cost more than the number is worth.
 */
async function fitWindow(
  context: PipelineContext,
  documents: WindowDocument[],
  topicCount: number,
  prior?: TopicPrior,
): Promise<{
  response: PythonTopicResponse;
  documentSets: Array<Set<string>>;
}> {
  const stopwords = stopwordsFor("register-comparison");

  const response = await fitTopicsInPython(
    {
      documents: documents.map((d) => d.content_text),
      registers: documents.map((d) => d.author_type),
      stopWords: [...stopwords],
      nTopics: topicCount,
      previousH: prior ? prior.h : null,
      previousTerms: prior ? prior.terms : null,
      evolutionRate: prior ? EVOLUTION_RATE : 0,
      freeRows: prior ? prior.freeRows : null,
      // Fixed, though it matters far less than it used to: scikit-learn's
      // NNDSVD initialisation is derived from the data's own singular vectors,
      // so there is little left for a seed to change. The previous
      // implementation seeded random initialisation, where the same documents
      // under different seeds produced near-unrelated topics and a fixed seed
      // made one arbitrary answer reproducible rather than making the fit
      // stable.
      randomState: 42,
    },
  );

  const documentSets = documents.map(
    (d) => new Set(tokenStrings(d.content_text, { extraStopwords: stopwords })),
  );

  return { response, documentSets };
}

export async function topicStage(
  context: PipelineContext,
  options: { targetWindowStart?: Date } = {},
): Promise<StageResult> {
  return runStage(context, "topics", async () => {
    const { windowDays, windowStepDays, topicCount } = context.config;

    // Defaults to the most recent *complete* window. Modelling a window still
    // accumulating documents would produce a frequency that changes every tick
    // and a growth rate that is an artefact of when the stage happened to run.
    //
    // `targetWindowStart` lets the backfill walk historical windows in order,
    // which is what builds a timeline with more than one point in it.
    const currentWindowStart = windowStart(new Date(), windowDays, windowStepDays);
    const targetStart =
      options.targetWindowStart ??
      new Date(currentWindowStart.getTime() - windowDays * 86_400_000);
    const targetEnd = windowEnd(targetStart, windowDays);

    const documents = await loadWindow(context, targetStart, targetEnd);

    if (documents.length < MIN_DOCUMENTS) {
      return {
        processed: 0,
        failed: 0,
        skipped: true,
        message: `window ${toDateString(targetStart)} has ${documents.length} documents (need ${MIN_DOCUMENTS})`,
      };
    }

    const model = await ensureModel(context, "topic_model");
    // Load the live topics and their model rows, so the fit can continue them
    // rather than rediscover them. This is the step that makes the model
    // dynamic; without it each window is an independent factorisation and
    // topic identity has to be guessed from the outputs afterwards.
    const { data: liveTopics, error: liveError } = await context.db
      .from("topic_master")
      .select("topic_id, top_terms, model_row")
      .is("retired_at", null)
      .not("model_row", "is", null)
      .order("model_row", { ascending: true });

    if (liveError) throw new Error(`could not read live topics: ${liveError.message}`);

    const live = (liveTopics ?? []) as Array<{
      topic_id: string;
      top_terms: Array<{ term: string; weight: number }> | null;
      model_row: number;
    }>;

    // Rank for this window: enough rows for every live topic plus a few spare,
    // so emergence is representable. See TOPIC_BIRTH_RESERVE.
    const effectiveRank = Math.min(
      Math.max(topicCount, live.length + TOPIC_BIRTH_RESERVE),
      topicCount * MAX_TOPIC_RANK_FACTOR,
    );

    const prior = buildPrior(live, effectiveRank);

    const { response: fitted, documentSets } = await fitWindow(
      context,
      documents,
      effectiveRank,
      prior.model,
    );

    const sharedVocabulary = fitted.registerRestricted ? fitted.sharedVocabulary : 0;

    // Labels are still derived here. Python returns the topic-term
    // distributions; turning them into a readable name is a presentation
    // decision that belongs with the rest of the presentation logic, and
    // disambiguating against sibling topics needs the whole set at once.
    const descriptors = labelTopics(fitted.topics);

    // -- Topic identity ---------------------------------------------------
    //
    // This is what makes the model *dynamic* rather than simply re-run. Each
    // window is factorised independently, so a topic that persists comes back
    // with different axes, a different index, and often a different label. If
    // identity were carried by the label, the same underlying topic would get a
    // fresh row every week and every timeline would be one point long.
    //
    // Instead each fitted topic is matched against the stored topic-term
    // distributions by cosine similarity. A match above threshold inherits that
    // topic's row and its accumulated history; anything unmatched is a genuinely
    // new topic and gets a new row.
    // One *step* back, not one span. With sliding windows the adjacent
    // observation is a step away; comparing against a full span back would skip
    // every intermediate window and throw away the resolution sliding buys.
    const previousStart = previousWindow(targetStart, windowStepDays);

    const { data: existingTopics, error: existingError } = await context.db
      .from("topic_master")
      .select("topic_id, topic_name, top_terms, created_date")
      .is("retired_at", null);

    if (existingError) throw new Error(`could not read existing topics: ${existingError.message}`);

    const stored = (existingTopics ?? []).map((row) => ({
      id: row.topic_id,
      topTerms: (row.top_terms ?? []) as Array<{ term: string; weight: number }>,
    }));

    // Identity, now read off the model rather than reconstructed from it.
    //
    // A row belongs to one topic for that topic's life, so if row i is owned,
    // the topic the fit produced in row i is that topic's successor. The
    // mapping is a lookup, not a similarity search.
    //
    // Note what `continued` is NOT used for here. It reports whether the prior
    // actually anchored the row — whether any of the topic's vocabulary
    // survived into this window's term list — which is a statement about the
    // fit, not about identity. Treating an unanchored row as a new topic was
    // the first version and it collided immediately: the row's live owner still
    // held it, so two topics claimed one slot. Ownership decides; the retire
    // path is what ends it.
    const matched = new Map<number, string>();
    for (const descriptor of descriptors) {
      const owner = prior.topicIdByRow.get(descriptor.index);
      if (owner) matched.set(descriptor.index, owner);
    }

    // Rows with no owner are where new topics can form. Cosine matching against
    // stored distributions still runs for them, so a topic that retired and
    // came back is recognised rather than duplicated.
    const unowned = descriptors.filter((d) => !matched.has(d.index));
    if (unowned.length > 0) {
      const claimed = new Set(matched.values());
      const fallback = matchToStoredTopics(unowned, stored);
      for (const [index, id] of fallback) {
        // Never hand a topic to a second row; that would merge two timelines
        // into one and lose a topic silently.
        if (claimed.has(id)) continue;
        matched.set(index, id);
        claimed.add(id);
      }
    }

    // Per-topic document tallies for this window.
    const tallies = descriptors.map(() => ({
      total: 0,
      state: 0,
      grassroots: 0,
      sentiments: [] as number[],
    }));

    // Per-document assignment, kept so it can be written back to
    // nlp_processing_result once the topic ids are known.
    const assignments: Array<{ contentId: string; topicIndex: number; confidence: number }> = [];

    for (let d = 0; d < documents.length; d++) {
      // -1 means the document carried no weight on any topic; see dtm.assign.
      const { topicIndex, confidence } = fitted.assignments[d] ?? { topicIndex: -1, confidence: 0 };
      assignments.push({ contentId: documents[d].content_id, topicIndex, confidence });

      const tally = tallies[topicIndex];
      if (!tally) continue;

      tally.total++;
      if (documents[d].author_type === "state") tally.state++;
      if (documents[d].author_type === "grassroots") tally.grassroots++;
      if (documents[d].sentiment_score !== null) tally.sentiments.push(documents[d].sentiment_score!);
    }

    // topic index -> topic_id, for this window.
    const topicIdByIndex = new Map<number, string>();

    // Matched topics: refresh the stored distribution so identity tracks the
    // topic as it drifts, rather than being anchored to the week it was born.
    for (const descriptor of descriptors) {
      const existingId = matched.get(descriptor.index);
      if (!existingId) continue;

      const { error } = await context.db
        .from("topic_master")
        .update({
          topic_name: descriptor.label,
          top_terms: descriptor.topTerms,
          coherence: topicCoherence(descriptor.topTerms.map((t) => t.term), documentSets),
          // Reassert the row. Usually a no-op, and load-bearing in the one case
          // that matters: a topic matched by the fallback rather than by
          // ownership is one that had retired and come back, so it needs its
          // slot restored and its retirement lifted. Without this it would be
          // refreshed, stay retired, and vanish from the next window's prior.
          model_row: descriptor.index,
          retired_at: null,
        })
        .eq("topic_id", existingId);

      if (error) {
        context.log(`[topics] could not refresh topic ${existingId}: ${error.message}`);
        continue;
      }
      topicIdByIndex.set(descriptor.index, existingId);
    }

    // A spare row only becomes a topic if it earned one.
    //
    // NMF puts some mass in every row it is given, so an unanchored reserve row
    // always looks like a topic. Persisting them unconditionally made the model
    // create three topics every window until it hit the rank ceiling — birth
    // with nothing being born. A new subject has to be carrying a real share of
    // the window's documents, not just whatever the factorisation could not
    // explain elsewhere.
    const newDescriptors = descriptors.filter((d) => {
      if (matched.has(d.index)) return false;
      const documentCount = tallies[d.index]?.total ?? 0;
      return documentCount >= Math.max(MIN_DOCUMENTS_FOR_NEW_TOPIC, documents.length * MIN_SHARE_FOR_NEW_TOPIC);
    });

    if (newDescriptors.length > 0) {
      const { data: inserted, error: insertError } = await context.db
        .from("topic_master")
        .insert(
          newDescriptors.map((descriptor) => ({
            topic_name: descriptor.label,
            // Claim the row the fit formed it in, so the next window can
            // continue it. Safe because a descriptor only reaches here when no
            // live topic owns its row — the unique index on (model_row) among
            // live topics enforces that rather than trusting this comment.
            model_row: descriptor.index,
            description:
              `Discovered by ${model.model_name} v${model.version} over the window ` +
              `beginning ${toDateString(targetStart)}.`,
            category: null,
            top_terms: descriptor.topTerms,
            coherence: topicCoherence(descriptor.topTerms.map((t) => t.term), documentSets),
            created_date: toDateString(targetStart),
          })),
        )
        .select("topic_id, topic_name");

      if (insertError) throw new Error(`topic write failed: ${insertError.message}`);

      // Insert returns rows in request order, so index alignment holds.
      (inserted ?? []).forEach((row, position) => {
        const descriptor = newDescriptors[position];
        if (descriptor) topicIdByIndex.set(descriptor.index, row.topic_id);
      });
    }

    // Growth rate needs the previous window's frequency for the same topic.
    const previousPeriod = toDateString(previousStart);
    const topicIds = [...topicIdByIndex.values()];

    const { data: previousTimeline } = await context.db
      .from("topic_evolution_timeline")
      .select("topic_id, frequency")
      .eq("time_period", previousPeriod)
      .in("topic_id", topicIds.length > 0 ? topicIds : ["00000000-0000-0000-0000-000000000000"]);

    const previousFrequency = new Map(
      (previousTimeline ?? []).map((row) => [row.topic_id, row.frequency]),
    );

    const timelineRows = descriptors
      .map((descriptor, index) => {
        const topicId = topicIdByIndex.get(descriptor.index);
        if (!topicId) return null;

        const tally = tallies[index];
        const previous = previousFrequency.get(topicId) ?? 0;

        // Fractional change. A topic appearing for the first time has no
        // meaningful growth rate — reporting it as infinite or as +100% would
        // both be inventions — so it is recorded as 0 and the fact that it is
        // new is carried by the absence of prior timeline rows.
        const growthRate = previous > 0 ? (tally.total - previous) / previous : 0;

        return {
          topic_id: topicId,
          time_period: toDateString(targetStart),
          frequency: tally.total,
          growth_rate: Number(growthRate.toFixed(4)),
          sentiment_trend: Number(aggregateSentiment(tally.sentiments).mean.toFixed(4)),
          state_frequency: tally.state,
          grassroots_frequency: tally.grassroots,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (timelineRows.length > 0) {
      const { error: timelineError } = await context.db
        .from("topic_evolution_timeline")
        .upsert(timelineRows, { onConflict: "topic_id,time_period" });
      if (timelineError) throw new Error(`timeline write failed: ${timelineError.message}`);
    }

    await persistAssignments(context, assignments, topicIdByIndex);

    const idToIndex = new Map([...topicIdByIndex].map(([index, id]) => [id, index]));
    await raiseTopicAlerts(context, descriptors, timelineRows, idToIndex);

    await retireStaleTopics(context, targetStart, windowDays);

    return {
      processed: timelineRows.length,
      failed: 0,
      message:
        `window ${toDateString(targetStart)} · ${documents.length} docs · ` +
        `${descriptors.length} topics · ${matched.size} continued · ` +
        `${newDescriptors.length} new · ` +
        (sharedVocabulary > 0
          ? `fitted on ${sharedVocabulary} shared terms`
          : "fitted on full vocabulary (too little shared)"),
    };
  });
}

/** Raise an alert for any topic whose frequency more than doubled. */
async function raiseTopicAlerts(
  context: PipelineContext,
  descriptors: ReturnType<typeof labelTopics>,
  timelineRows: Array<{ topic_id: string; growth_rate: number; frequency: number }>,
  idToIndex: Map<string, number>,
): Promise<void> {
  const EXPLOSION_THRESHOLD = 1.0; // +100%
  const MIN_FREQUENCY = 10;        // ignore bursts from a handful of documents

  const alerts = timelineRows
    .filter((row) => row.growth_rate >= EXPLOSION_THRESHOLD && row.frequency >= MIN_FREQUENCY)
    .map((row) => {
      const descriptor = descriptors.find((d) => d.index === idToIndex.get(row.topic_id));
      return {
        trigger_type: "topic_explosion" as const,
        title: `Topic surged: ${descriptor?.label ?? "unknown"}`,
        description:
          `Frequency rose ${Math.round(row.growth_rate * 100)}% to ${row.frequency} documents. ` +
          `Leading terms: ${descriptor?.topTerms.slice(0, 5).map((t) => t.term).join(", ") ?? "—"}.`,
        severity: row.growth_rate >= 3 ? ("high" as const) : ("medium" as const),
        topic_id: row.topic_id,
        metric_value: row.growth_rate,
      };
    });

  if (alerts.length === 0) return;

  const { error } = await context.db.from("real_time_alert").insert(alerts);
  if (error) context.log(`[topics] alert write failed: ${error.message}`);
}

/**
 * Retire topics that have stopped attracting documents.
 *
 * Topic death is as much a part of a dynamic topic model as topic birth. A
 * topic with no timeline row for several consecutive windows has left the
 * discourse, and continuing to count it among "active topics" overstates how
 * much is currently being talked about.
 *
 * A retired topic that later returns is matched as new rather than revived,
 * because reviving the old row would imply a continuity that did not happen.
 */
async function retireStaleTopics(
  context: PipelineContext,
  currentWindow: Date,
  windowDays: number,
  staleSpans = 3,
): Promise<void> {
  // Measured in window *spans*, not steps: with a 2-day step, three steps is
  // six days and would retire a topic that merely had a quiet week.
  const cutoff = toDateString(
    new Date(currentWindow.getTime() - staleSpans * windowDays * 86_400_000),
  );

  const { data: active, error } = await context.db
    .from("topic_master")
    .select("topic_id, topic_evolution_timeline(time_period)")
    .is("retired_at", null);

  if (error) {
    context.log(`[topics] could not scan for stale topics: ${error.message}`);
    return;
  }

  const stale = (active ?? [])
    .filter((row) => {
      const periods = (row as unknown as {
        topic_evolution_timeline: Array<{ time_period: string }>;
      }).topic_evolution_timeline;

      // A topic with no timeline rows at all was created this run and has not
      // been written yet; leaving it alone avoids retiring newborns.
      if (!periods || periods.length === 0) return false;

      const latest = periods.reduce((max, p) => (p.time_period > max ? p.time_period : max), "");
      return latest < cutoff;
    })
    .map((row) => row.topic_id);

  if (stale.length === 0) return;

  // Retiring frees the model row. Topic death is what makes topic birth
  // possible in a fixed-rank factorisation: the next fit sees the slot as
  // unanchored and can form something genuinely new in it. Leaving the row
  // claimed by a dead topic would slowly starve the model of places to put new
  // subjects, which is the failure mode of a dynamic model that only ever
  // deforms what it started with.
  const { error: retireError } = await context.db
    .from("topic_master")
    .update({ retired_at: toDateString(currentWindow), model_row: null })
    .in("topic_id", stale);

  if (retireError) context.log(`[topics] could not retire topics: ${retireError.message}`);
  else context.log(`[topics] retired ${stale.length} stale topics`);
}

/**
 * Write each document's topic back to nlp_processing_result.
 *
 * The specification gives that table a Topic_ID foreign key and it was being
 * left null on every row — the topic model knew which topic each document
 * belonged to and then discarded it, so nothing downstream could ask "which
 * documents are about this subject". The per-topic register vocabulary depends
 * entirely on being able to ask that.
 *
 * With sliding windows a document falls inside several windows and is therefore
 * assigned several times. Last write wins, so a document carries the assignment
 * from the most recent window containing it — the one fitted on the most
 * context. That is the right tie-break.
 *
 * Applied through an RPC rather than chunked PostgREST updates so that each
 * document keeps its own confidence. Chunking forces one value across the whole
 * chunk, which is a number the model never produced.
 */
async function persistAssignments(
  context: PipelineContext,
  assignments: Array<{ contentId: string; topicIndex: number; confidence: number }>,
  topicIdByIndex: Map<number, string>,
): Promise<void> {
  const payload = assignments
    .map((assignment) => {
      const topicId = topicIdByIndex.get(assignment.topicIndex);
      if (!topicId) return null;
      return {
        content_id: assignment.contentId,
        topic_id: topicId,
        confidence: Number(assignment.confidence.toFixed(4)),
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (payload.length === 0) return;

  const { error } = await context.db.rpc("assign_document_topics", { assignments: payload });
  if (error) context.log(`[topics] assignment write failed: ${error.message}`);
}

/**
 * Assemble the previous window's topics into a prior for the next fit.
 *
 * The prior is built over the union of the stored topics' own vocabularies
 * rather than over the coming window's — which is not known yet — and
 * factorize() projects it onto whatever terms this window actually has. A term
 * the stored topics never carried starts at zero, because no prior evidence
 * about it exists; inventing a weight for it is the one thing a prior must not
 * do.
 *
 * Stored distributions are the top-weighted terms, not the full row, so the
 * prior is sparse. That is the right kind of lossy: the terms that define a
 * topic are exactly the ones retained, and the tail that is dropped is the part
 * carrying least information about identity.
 */
function buildPrior(
  liveTopics: Array<{
    topic_id: string;
    top_terms: Array<{ term: string; weight: number }> | null;
    model_row: number;
  }>,
  topicCount: number,
): { model?: TopicPrior; topicIdByRow: Map<number, string> } {
  const topicIdByRow = new Map<number, string>();
  for (const topic of liveTopics) {
    if (topic.model_row < topicCount) topicIdByRow.set(topic.model_row, topic.topic_id);
  }

  // Nothing to continue: the first window of a run, or a corpus whose topics
  // have all retired. A static fit is the correct behaviour, not a degenerate
  // one — there is no past to be dynamic about.
  if (topicIdByRow.size === 0) return { topicIdByRow };

  const vocabulary: string[] = [];
  const columnOf = new Map<string, number>();
  for (const topic of liveTopics) {
    for (const { term } of topic.top_terms ?? []) {
      if (columnOf.has(term)) continue;
      columnOf.set(term, vocabulary.length);
      vocabulary.push(term);
    }
  }
  if (vocabulary.length === 0) return { topicIdByRow };

  // Row-major nested arrays rather than a flat typed array: this is serialised
  // to JSON for the Python process, and a Float64Array does not survive that.
  const h: number[][] = Array.from({ length: topicCount }, () =>
    new Array<number>(vocabulary.length).fill(0),
  );
  const freeRows = new Array<boolean>(topicCount).fill(true);

  for (const topic of liveTopics) {
    if (topic.model_row >= topicCount) continue;
    for (const { term, weight } of topic.top_terms ?? []) {
      const column = columnOf.get(term);
      if (column === undefined) continue;
      h[topic.model_row][column] = weight;
    }
    freeRows[topic.model_row] = false;
  }

  return { model: { h, terms: vocabulary, freeRows }, topicIdByRow };
}
