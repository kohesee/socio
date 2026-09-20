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

import { buildTfidf } from "@/lib/nlp/tfidf";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import { ngrams, tokenStrings } from "@/lib/nlp/tokenize";
import {
  type TopicModel,
  assignDocument,
  describeTopics,
  factorize,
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
      .not("processed_at", "is", null)
      .order("publish_date", { ascending: true })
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

/** Fit NMF over a window's documents. */
function fitWindow(
  documents: WindowDocument[],
  topicCount: number,
): { model: TopicModel; documentSets: Array<Set<string>> } {
  const stopwords = stopwordsFor("register-comparison");

  const tokenised = documents.map((doc) => {
    const unigrams = tokenStrings(doc.content_text, { extraStopwords: stopwords });
    return [...unigrams, ...ngrams(unigrams, 2)];
  });

  const tfidf = buildTfidf(tokenised, {
    minDocumentFrequency: 2,
    maxDocumentFrequencyRatio: 0.4,
    maxFeatures: 8000,
  });

  const model = factorize(tfidf.rows, tfidf.terms, {
    k: topicCount,
    maxIterations: 200,
    // Fixed seed: the same window must produce the same topics on every run, or
    // topic identities churn and the timeline becomes meaningless.
    seed: 42,
  });

  return { model, documentSets: tokenised.map((tokens) => new Set(tokens)) };
}

export async function topicStage(
  context: PipelineContext,
  options: { targetWindowStart?: Date } = {},
): Promise<StageResult> {
  return runStage(context, "topics", async () => {
    const { windowDays, topicCount } = context.config;

    // Defaults to the most recent *complete* window. Modelling a window still
    // accumulating documents would produce a frequency that changes every tick
    // and a growth rate that is an artefact of when the stage happened to run.
    //
    // `targetWindowStart` lets the backfill walk historical windows in order,
    // which is what builds a timeline with more than one point in it.
    const currentWindowStart = windowStart(new Date(), windowDays);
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
    const { model: fitted, documentSets } = fitWindow(documents, topicCount);
    const descriptors = describeTopics(fitted);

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
    const previousStart = new Date(targetStart.getTime() - windowDays * 86_400_000);

    const { data: existingTopics, error: existingError } = await context.db
      .from("topic_master")
      .select("topic_id, topic_name, top_terms, created_date")
      .is("retired_at", null);

    if (existingError) throw new Error(`could not read existing topics: ${existingError.message}`);

    const stored = (existingTopics ?? []).map((row) => ({
      id: row.topic_id,
      topTerms: (row.top_terms ?? []) as Array<{ term: string; weight: number }>,
    }));

    const matched = matchToStoredTopics(descriptors, stored);

    // Per-topic document tallies for this window.
    const tallies = descriptors.map(() => ({
      total: 0,
      state: 0,
      grassroots: 0,
      sentiments: [] as number[],
    }));

    for (let d = 0; d < documents.length; d++) {
      const { topicIndex } = assignDocument(fitted, d);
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
        })
        .eq("topic_id", existingId);

      if (error) {
        context.log(`[topics] could not refresh topic ${existingId}: ${error.message}`);
        continue;
      }
      topicIdByIndex.set(descriptor.index, existingId);
    }

    // Unmatched topics are new.
    const newDescriptors = descriptors.filter((d) => !matched.has(d.index));

    if (newDescriptors.length > 0) {
      const { data: inserted, error: insertError } = await context.db
        .from("topic_master")
        .insert(
          newDescriptors.map((descriptor) => ({
            topic_name: descriptor.label,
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

    const idToIndex = new Map([...topicIdByIndex].map(([index, id]) => [id, index]));
    await raiseTopicAlerts(context, descriptors, timelineRows, idToIndex);

    await retireStaleTopics(context, targetStart, windowDays);

    return {
      processed: timelineRows.length,
      failed: 0,
      message:
        `window ${toDateString(targetStart)} · ${documents.length} docs · ` +
        `${descriptors.length} topics · ${matched.size} continued · ` +
        `${newDescriptors.length} new · reconstruction error ${fitted.error.toFixed(2)}`,
    };
  });
}

/** Raise an alert for any topic whose frequency more than doubled. */
async function raiseTopicAlerts(
  context: PipelineContext,
  descriptors: ReturnType<typeof describeTopics>,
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
  staleWindows = 3,
): Promise<void> {
  const cutoff = toDateString(
    new Date(currentWindow.getTime() - staleWindows * windowDays * 86_400_000),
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

  const { error: retireError } = await context.db
    .from("topic_master")
    .update({ retired_at: toDateString(currentWindow) })
    .in("topic_id", stale);

  if (retireError) context.log(`[topics] could not retire topics: ${retireError.message}`);
  else context.log(`[topics] retired ${stale.length} stale topics`);
}
