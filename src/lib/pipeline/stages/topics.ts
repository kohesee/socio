/**
 * Stage 3 · Dynamic topic modelling.
 *
 * Refits the topic model over the most recent complete window, matches the
 * resulting topics against the previous window's, and writes one timeline row
 * per topic.
 *
 * Topics are found on contextual document embeddings (multilingual-e5-large),
 * with register style erased, by a k-means whose rows carry topic identity from
 * one window to the next — see pipeline/topics.py. This replaced TF-IDF + NMF,
 * whose topics were bundles of words that co-occurred in one week and which
 * had to discard most of the vocabulary to stop finding the register split.
 *
 * This runs over a whole window rather than per document, because a topic model
 * is a statement about a corpus. It is also why the stage is idempotent:
 * re-running it for the same window recomputes and overwrites that window's
 * rows rather than appending, so a worker restart mid-fit leaves no partial
 * history behind.
 */

import { stopwordsFor } from "@/lib/nlp/stopwords";
import { fitTopicsInPython, type PythonTopicResponse } from "@/lib/pipeline/python";
import { tokenStrings } from "@/lib/nlp/tokenize";
import {
  labelTopics,
  matchToStoredTopics,
  topicCoherence,
} from "@/lib/nlp/topics";
import { aggregateSentiment } from "@/lib/nlp/sentiment";
import type { AuthorType } from "@/lib/db/types";
import {
  type PipelineContext,
  type StageResult,
  runStage,
  toDateString,
  previousWindow,
  windowEnd,
  windowStart,
} from "../context";
import { raiseAlerts } from "../alerts";
import { ensureModel } from "../models";
import { loadWindow as loadWindowDocuments } from "../windows";

/** Below this a window has too few documents to find structure in. */
const MIN_DOCUMENTS = 20;

interface WindowDocument {
  content_id: string;
  content_text: string;
  author_type: AuthorType;
  sentiment_score: number | null;
  /** The topic it was assigned last window, which the split test reads. */
  topic_id: string | null;
  /** For the freshness test: was it in the previous window? */
  publish_date: string;
}

async function loadWindow(
  context: PipelineContext,
  start: Date,
  end: Date,
): Promise<WindowDocument[]> {
  return loadWindowDocuments(context.db, start, end);
}

/**
 * Lambda for the temporal prior: last window's centroid counts as this fraction
 * of a typical topic's mass when the centroid is re-estimated.
 *
 * Deliberately modest. The corpus this platform is built for contains abrupt
 * vocabulary appearances — a word that did not exist last week is precisely the
 * event worth catching — and a heavy prior would smooth exactly those away. It
 * is set high enough that a topic keeps its identity through ordinary drift and
 * low enough that it can follow a real shift within a window or two.
 *
 * pipeline/tests/test_topics.py checks that at this value a topic keeps its
 * row across windows and a new subject still forms in a free one.
 */
const EVOLUTION_RATE = 0.35;

/**
 * Spare rows kept free so a new subject has somewhere to form.
 *
 * A fixed-rank model whose every row is held by a live topic cannot represent
 * topic birth — it can only deform what it already has. The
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
/**
 * The share is of either register's documents, not of the window's. A week is
 * ~150 releases to ~5,500 posts, and a share of the whole window let a subject
 * the state spent a fifth of its releases on go unrecorded because the public
 * did not discuss it — the first real embedding run dropped half the week's
 * releases that way.
 *
 * Half an average topic's share at the default 24 topics: a new subject has to
 * be a real one, not as large as the established ones. At 4% a new public
 * subject needed ~220 posts in its first week, the size of an average topic.
 */
const MIN_SHARE_FOR_NEW_TOPIC = 0.02;

/**
 * A spare row whose documents mostly sat in one live topic a window ago is
 * that topic splitting, not a new subject.
 *
 * k-means fills every row it is given, so a spare row always holds an ordinary
 * slice of the window and no size threshold tells a birth from a split: the
 * first run of the 24-topic model "created" two or three topics in every
 * window until it reached its cap of 48. Windows overlap — five of seven days
 * are shared — so most of a spare row's documents were assigned last window,
 * and where they came from says what the row is. Judged only with at least
 * MIN_CARRIED_FOR_SPLIT_TEST such documents.
 */
const SPLIT_SHARE = 0.5;
const MIN_CARRIED_FOR_SPLIT_TEST = 10;

/**
 * A new topic must be emerging: its documents at least this many times as
 * likely to be new to this window as the window's documents overall.
 *
 * "New" is published in the last step, so not in the previous window — about
 * 2 days in 7. The split test alone was not enough: spare rows carve finer
 * subjects out of several topics at once (doctors and AIIMS, college
 * admissions), and the model still grew from 24 topics to its cap of 48 in
 * eight windows, adding two or three every window — which leaves "new topic"
 * meaning nothing. Measured on three real weeks, those rows were exactly as
 * fresh as the established topics (0.24–0.38 against a window's 0.27–0.30, and
 * established topics' 0.27–0.38). A subject appearing in the discourse is not.
 */
const FRESHNESS_FOR_NEW_TOPIC = 1.5;

/** Ceiling on the rank, so a corpus that never retires anything cannot grow without bound. */
const MAX_TOPIC_RANK_FACTOR = 2;

/** The previous window's model, carried into the current fit. */
interface TopicPrior {
  /** Centroid per model row, raw embedding space; null for a free row. */
  centroids: Array<number[] | null>;
}

/**
 * Fit one window, in Python.
 *
 * The service reads each document's stored embedding (embedding any that are
 * missing), erases register, and fits the topics; labels come back as the
 * words most over-represented in each topic. What stays here is orchestration:
 * loading the window, deciding the rank, and persisting what comes back.
 *
 * Tokenisation for *coherence* stays in TypeScript. Coherence is judged against
 * the full document text, and shipping the corpus across the process boundary
 * twice to compute one number would cost more than the number is worth.
 */
async function fitWindow(
  documents: WindowDocument[],
  topicCount: number,
  prior?: TopicPrior,
): Promise<{
  response: PythonTopicResponse;
  documentSets: Array<Set<string>>;
}> {
  const stopwords = stopwordsFor("register-comparison");

  const response = await fitTopicsInPython({
    contentIds: documents.map((d) => d.content_id),
    documents: documents.map((d) => d.content_text),
    registers: documents.map((d) => d.author_type),
    stopWords: [...stopwords],
    nTopics: topicCount,
    prior: prior ? prior.centroids : null,
    evolutionRate: prior ? EVOLUTION_RATE : 0,
    // Seeds only the free rows' k-means++ starts, of which the best of several
    // is kept; anchored rows start at their prior whatever the seed.
    randomState: 42,
  });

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
    // dynamic; without it each window is an independent fit and
    // topic identity has to be guessed from the outputs afterwards.
    const live = await context.db.query<{
      topic_id: string;
      centroid: string | null;
      model_row: number;
    }>(
      `select topic_id, centroid::text as centroid, model_row from topic_master
       where retired_at is null and model_row is not null
       order by model_row`,
    );

    // Rank for this window: enough rows for every live topic plus a few spare,
    // so emergence is representable. See TOPIC_BIRTH_RESERVE.
    const effectiveRank = Math.min(
      Math.max(topicCount, live.length + TOPIC_BIRTH_RESERVE),
      topicCount * MAX_TOPIC_RANK_FACTOR,
    );

    const prior = buildPrior(live, effectiveRank);

    const { response: fitted, documentSets } = await fitWindow(documents, effectiveRank, prior.model);

    // pgvector's text form, for the centroid each topic carries to the next window.
    const centroidOf = (index: number) =>
      fitted.centroids[index] ? `[${fitted.centroids[index].join(",")}]` : null;

    // Labels are still derived here. Python returns each topic's
    // over-represented words; turning them into a readable name is a presentation
    // decision that belongs with the rest of the presentation logic, and
    // disambiguating against sibling topics needs the whole set at once.
    const descriptors = labelTopics(fitted.topics);

    // -- Topic identity ---------------------------------------------------
    //
    // This is what makes the model *dynamic* rather than simply re-run. Each
    // window is fitted independently, so a topic that persists comes back
    // with different axes, a different index, and often a different label. If
    // identity were carried by the label, the same underlying topic would get a
    // fresh row every week and every timeline would be one point long.
    //
    // Instead each fitted topic is matched against the stored topics' terms by
    // cosine similarity. A match above threshold inherits that
    // topic's row and its accumulated history; anything unmatched is a genuinely
    // new topic and gets a new row.
    // One *step* back, not one span. With sliding windows the adjacent
    // observation is a step away; comparing against a full span back would skip
    // every intermediate window and throw away the resolution sliding buys.
    const previousStart = previousWindow(targetStart, windowStepDays);

    const existingTopics = await context.db.query<{
      topic_id: string;
      top_terms: Array<{ term: string; weight: number }> | null;
    }>("select topic_id, top_terms from topic_master where retired_at is null");

    const stored = existingTopics.map((row) => ({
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
    // actually anchored the row, which is a statement about the fit, not about
    // identity. Treating an unanchored row as a new topic was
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

    const registerTotals = {
      state: documents.filter((d) => d.author_type === "state").length,
      grassroots: documents.filter((d) => d.author_type === "grassroots").length,
    };

    const tallyRows = (rowOf: number[]) => {
      const tallies = descriptors.map(() => ({ total: 0, state: 0, grassroots: 0, sentiments: [] as number[] }));
      rowOf.forEach((row, d) => {
        const tally = tallies[row];
        if (!tally) return;
        tally.total++;
        if (documents[d].author_type === "state") tally.state++;
        if (documents[d].author_type === "grassroots") tally.grassroots++;
        if (documents[d].sentiment_score !== null) tally.sentiments.push(documents[d].sentiment_score!);
      });
      return tallies;
    };

    // -1 means the document has no embedding yet; see topics.fit.
    const fittedRows = documents.map((_, d) => fitted.assignments[d]?.topicIndex ?? -1);
    const fittedTallies = tallyRows(fittedRows);

    // A spare row only becomes a topic if it earned one.
    //
    // k-means puts some documents in every row it is given, so an unanchored
    // reserve row always looks like a topic. A new subject has to carry a real
    // share of a register's documents, must not be a live topic splitting in
    // two (SPLIT_SHARE), and must be emerging (FRESHNESS_FOR_NEW_TOPIC). The
    // last two need a past: on the first fit every row is new and is a topic.
    const freshFrom = new Date(targetStart.getTime() + (windowDays - windowStepDays) * 86_400_000);
    const isFresh = documents.map((d) => new Date(d.publish_date) >= freshFrom);
    const windowFreshness = isFresh.filter(Boolean).length / Math.max(documents.length, 1);
    const hasPast = prior.model !== undefined;
    let splitsRefused = 0;
    let staleRefused = 0;
    const born = new Set<number>();
    for (const descriptor of descriptors) {
      if (matched.has(descriptor.index)) continue;
      const tally = fittedTallies[descriptor.index];
      if (!tally || tally.total < MIN_DOCUMENTS_FOR_NEW_TOPIC) continue;
      // Each register's share needs a floor of its own: in a week where a
      // source has a gap (13 releases), 2% of the state is a quarter of a
      // document, and any public topic with one release in it would qualify.
      const floor = MIN_DOCUMENTS_FOR_NEW_TOPIC / 2;
      const largeEnough =
        tally.state >= Math.max(floor, registerTotals.state * MIN_SHARE_FOR_NEW_TOPIC) ||
        tally.grassroots >= Math.max(floor, registerTotals.grassroots * MIN_SHARE_FOR_NEW_TOPIC);
      if (!largeEnough) continue;

      const previousTopics = new Map<string, number>();
      fittedRows.forEach((row, d) => {
        const previous = documents[d].topic_id;
        if (row === descriptor.index && previous) previousTopics.set(previous, (previousTopics.get(previous) ?? 0) + 1);
      });
      const carried = [...previousTopics.values()].reduce((sum, n) => sum + n, 0);
      const fromOne = Math.max(0, ...previousTopics.values());
      if (hasPast && carried >= MIN_CARRIED_FOR_SPLIT_TEST && fromOne >= SPLIT_SHARE * carried) {
        splitsRefused++;
        continue;
      }

      const members = fittedRows.flatMap((row, d) => (row === descriptor.index ? [d] : []));
      const freshness = members.filter((d) => isFresh[d]).length / members.length;
      if (hasPast && freshness < FRESHNESS_FOR_NEW_TOPIC * windowFreshness) {
        staleRefused++;
        continue;
      }
      born.add(descriptor.index);
    }

    // A document in a row that is not a topic goes to its next-nearest row if
    // that one is, so refusing a split does not drop a slice of the window
    // from its counts. Its confidence is not known there, so it is recorded
    // as 0.
    const hasTopic = (row: number) => matched.has(row) || born.has(row);
    const assignments = documents.map((document, d) => {
      const row = fittedRows[d];
      if (hasTopic(row)) {
        return { contentId: document.content_id, topicIndex: row, confidence: fitted.assignments[d]?.confidence ?? 0 };
      }
      const alternative = fitted.assignments[d]?.alternative ?? -1;
      return {
        contentId: document.content_id,
        topicIndex: alternative >= 0 && hasTopic(alternative) ? alternative : -1,
        confidence: 0,
      };
    });
    const tallies = tallyRows(assignments.map((a) => a.topicIndex));

    // topic index -> topic_id, for this window.
    const topicIdByIndex = new Map<number, string>();

    // Matched topics: refresh the stored distribution so identity tracks the
    // topic as it drifts, rather than being anchored to the week it was born.
    for (const descriptor of descriptors) {
      const existingId = matched.get(descriptor.index);
      if (!existingId) continue;

      // model_row and retired_at are reasserted. Usually a no-op, and
      // load-bearing in the one case that matters: a topic matched by the
      // fallback rather than by ownership is one that had retired and come
      // back, so it needs its slot restored and its retirement lifted. Without
      // this it would be refreshed, stay retired, and vanish from the next
      // window's prior.
      // A topic is renamed only from a window where it holds enough documents
      // to be named from. A row can come back empty — k-means may leave a topic
      // with nothing this window — or nearly so: the last windows of a snapshot
      // hold a handful of documents, every word in them ties, and the first
      // real-corpus run renamed a topic of 13,000 public posts "Undertake
      // product" from two press releases. Such a topic keeps its last name and
      // terms; an empty one also writes no timeline row (below), so a topic
      // that stays empty retires instead of holding its row forever.
      const canRename =
        (tallies[descriptor.index]?.total ?? 0) >= MIN_DOCUMENTS_FOR_NEW_TOPIC && descriptor.topTerms.length > 0;
      try {
        if (canRename) {
          await context.db.query(
            `update topic_master
             set topic_name = $2, top_terms = $3::jsonb, coherence = $4, model_row = $5, retired_at = null,
                 centroid = $6::extensions.vector
             where topic_id = $1`,
            [
              existingId,
              descriptor.label,
              JSON.stringify(descriptor.topTerms),
              topicCoherence(descriptor.topTerms.map((t) => t.term), documentSets),
              descriptor.index,
              centroidOf(descriptor.index),
            ],
          );
        } else {
          await context.db.query(
            `update topic_master
             set model_row = $2, retired_at = null, centroid = $3::extensions.vector
             where topic_id = $1`,
            [existingId, descriptor.index, centroidOf(descriptor.index)],
          );
        }
      } catch (error) {
        context.log(`[topics] could not refresh topic ${existingId}: ${error instanceof Error ? error.message : error}`);
        continue;
      }
      topicIdByIndex.set(descriptor.index, existingId);
    }

    const newDescriptors = descriptors.filter((d) => born.has(d.index));

    if (newDescriptors.length > 0) {
      // Matched back by model_row, which is distinct per new topic: the order
      // of a multi-row RETURNING is not guaranteed to follow the input.
      const inserted = await context.db.query<{ topic_id: string; model_row: number }>(
        `insert into topic_master
           (topic_name, model_row, description, category, top_terms, coherence, created_date, centroid)
         select x.topic_name, x.model_row, x.description, x.category, x.top_terms, x.coherence, x.created_date,
                x.centroid::extensions.vector
         from jsonb_to_recordset($1::jsonb) as x(
           topic_name text, model_row integer, description text, category text,
           top_terms jsonb, coherence double precision, created_date date, centroid text)
         returning topic_id, model_row`,
        [JSON.stringify(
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
            centroid: centroidOf(descriptor.index),
          })),
        )],
      );

      for (const row of inserted) {
        topicIdByIndex.set(row.model_row, row.topic_id);
      }
    }

    // Growth rate needs the previous window's frequency for the same topic.
    const previousPeriod = toDateString(previousStart);
    const topicIds = [...topicIdByIndex.values()];

    const previousTimeline = await context.db.query<{ topic_id: string; frequency: number }>(
      `select topic_id, frequency from topic_evolution_timeline
       where time_period = $1 and topic_id = any($2::uuid[])`,
      [previousPeriod, topicIds],
    );

    const previousFrequency = new Map(previousTimeline.map((row) => [row.topic_id, row.frequency]));

    const timelineRows = descriptors
      .map((descriptor, index) => {
        const topicId = topicIdByIndex.get(descriptor.index);
        if (!topicId) return null;

        const tally = tallies[index];
        // No documents, no observation: see the refresh above.
        if (tally.total === 0) return null;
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
      await context.db.query(
        `insert into topic_evolution_timeline
           (topic_id, time_period, frequency, growth_rate, sentiment_trend, state_frequency, grassroots_frequency)
         select x.topic_id, x.time_period, x.frequency, x.growth_rate, x.sentiment_trend,
                x.state_frequency, x.grassroots_frequency
         from jsonb_to_recordset($1::jsonb) as x(
           topic_id uuid, time_period date, frequency integer, growth_rate double precision,
           sentiment_trend double precision, state_frequency integer, grassroots_frequency integer)
         on conflict (topic_id, time_period) do update
           set frequency = excluded.frequency, growth_rate = excluded.growth_rate,
               sentiment_trend = excluded.sentiment_trend, state_frequency = excluded.state_frequency,
               grassroots_frequency = excluded.grassroots_frequency`,
        [JSON.stringify(timelineRows)],
      );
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
        (splitsRefused + staleRefused > 0
          ? `${splitsRefused + staleRefused} spare rows refused (${splitsRefused} splits, ${staleRefused} not emerging) · `
          : "") +
        (fitted.embedded > 0 ? `${fitted.embedded} documents embedded · ` : "") +
        `labelled from ${fitted.vocabulary} terms`,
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

  await raiseAlerts(context, alerts);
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

  // A topic with no timeline rows at all was created this run and has not been
  // written yet; the inner join leaves it alone rather than retiring newborns.
  const stale = (
    await context.db.query<{ topic_id: string }>(
      `select t.topic_id
       from topic_master t
       join topic_evolution_timeline e on e.topic_id = t.topic_id
       where t.retired_at is null
       group by t.topic_id
       having max(e.time_period) < $1::date`,
      [cutoff],
    )
  ).map((row) => row.topic_id);

  if (stale.length === 0) return;

  // Retiring frees the model row. Topic death is what makes topic birth
  // possible in a fixed-rank model: the next fit sees the slot as
  // unanchored and can form something genuinely new in it. Leaving the row
  // claimed by a dead topic would slowly starve the model of places to put new
  // subjects, which is the failure mode of a dynamic model that only ever
  // deforms what it started with.
  try {
    await context.db.query(
      "update topic_master set retired_at = $2::date, model_row = null where topic_id = any($1::uuid[])",
      [stale, toDateString(currentWindow)],
    );
    context.log(`[topics] retired ${stale.length} stale topics`);
  } catch (error) {
    context.log(`[topics] could not retire topics: ${error instanceof Error ? error.message : error}`);
  }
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

  await context.db
    .query("select assign_document_topics($1::jsonb)", [JSON.stringify(payload)])
    .catch((error: unknown) =>
      context.log(`[topics] assignment write failed: ${error instanceof Error ? error.message : error}`),
    );
}

/**
 * Assemble the live topics' centroids into a prior for the next fit.
 *
 * Row i of the prior is the centroid of the topic owning model row i; rows no
 * live topic owns are left free for a new subject to form in.
 */
function buildPrior(
  liveTopics: Array<{ topic_id: string; centroid: string | null; model_row: number }>,
  topicCount: number,
): { model?: TopicPrior; topicIdByRow: Map<number, string> } {
  const topicIdByRow = new Map<number, string>();
  const centroids: Array<number[] | null> = new Array(topicCount).fill(null);

  for (const topic of liveTopics) {
    if (topic.model_row >= topicCount) continue;
    topicIdByRow.set(topic.model_row, topic.topic_id);
    // pgvector's text form is a JSON array.
    if (topic.centroid) centroids[topic.model_row] = JSON.parse(topic.centroid) as number[];
  }

  // Nothing to continue: the first window of a run, or a corpus whose topics
  // have all retired. A static fit is the correct behaviour, not a degenerate
  // one — there is no past to be dynamic about.
  if (topicIdByRow.size === 0) return { topicIdByRow };

  return { model: { centroids }, topicIdByRow };
}
