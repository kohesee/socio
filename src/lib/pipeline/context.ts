/**
 * Shared pipeline context and instrumentation.
 *
 * Every stage takes a `PipelineContext` and every stage run is wrapped by
 * `runStage`, which writes a `stream_processing_log` row whether the stage
 * succeeds or throws. That log is the Live Streams console in the UI and the
 * audit trail behind every number the dashboard shows — a stage that fails
 * silently would leave the dashboard displaying stale figures with no
 * indication anything was wrong.
 */

import type { Db } from "@/lib/db";
import type { StreamBus } from "./bus";
import type { StreamStatus } from "@/lib/db/types";

export interface PipelineConfig {
  /** Documents per batch. */
  batchSize: number;
  /** Latent topic count for the dynamic topic model. */
  topicCount: number;
  /**
   * How far a term must move beyond its own noise floor to be reported.
   *
   * Replaces a threshold on the raw score (0.35), which on real text flagged
   * 717 of 817 nouns — the raw score of a typical word between two halves of
   * the same week is 0.74. See drift.noise_controls in the Python service.
   */
  driftMinExcess: number;
  /** Which register's text drift is measured on: grassroots, state or all. */
  driftRegister: "grassroots" | "state" | "all";
  /** Length of an analysis window in days. */
  windowDays: number;
  /**
   * Days between consecutive window starts.
   *
   * Equal to windowDays → tumbling (disjoint) windows.
   * Less than windowDays → sliding (overlapping) windows.
   */
  windowStepDays: number;
  /** Minimum occurrences in both windows before drift is measured for a term. */
  minDriftOccurrences: number;
}

export function loadConfig(): PipelineConfig {
  return {
    batchSize: readInt("PIPELINE_BATCH_SIZE", 64),
    // 24, not 12: a week is ~5,500 very varied posts, and at 12–16 topics the
    // public collapsed into catch-alls of 1,000+ posts (pipeline/topics.py).
    topicCount: readInt("PIPELINE_TOPIC_COUNT", 24),
    driftMinExcess: readFloat("PIPELINE_DRIFT_MIN_EXCESS", 0.2),
    driftRegister: readRegister(process.env.PIPELINE_DRIFT_REGISTER),
    windowDays: readInt("PIPELINE_WINDOW_DAYS", 7),
    // Default 2: a 7-day window advancing every 2 days. See slidingWindows().
    windowStepDays: Math.min(
      readInt("PIPELINE_WINDOW_STEP_DAYS", 2),
      readInt("PIPELINE_WINDOW_DAYS", 7),
    ),
    minDriftOccurrences: readInt("PIPELINE_MIN_DRIFT_OCCURRENCES", 10),
  };
}

/**
 * Drift defaults to grassroots text. The platform's claim is about how public
 * language evolves; pooled with official releases, a word's neighbourhood
 * mostly moves with which ministries happened to publish that week.
 */
function readRegister(value: string | undefined): PipelineConfig["driftRegister"] {
  return value === "state" || value === "all" ? value : "grassroots";
}

function readInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readFloat(name: string, fallback: number): number {
  const parsed = Number.parseFloat(process.env[name] ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface PipelineContext {
  db: Db;
  bus: StreamBus;
  config: PipelineConfig;
  /**
   * Which StreamBus implementation is in use.
   *
   * Recorded on every stage row so the UI can report the live driver. The Live
   * Streams page used to state which bus was running in prose, and went on
   * describing a Postgres queue for some time after the pipeline had moved to
   * Kafka — a claim about the running system that nothing could contradict.
   */
  driver?: "kafka";
  /** Stage-level progress reporting; defaults to console. */
  log: (message: string) => void;
  /**
   * When set, alerts are dated to this instant rather than to now.
   *
   * The bootstrap replays history window by window and sets it to each
   * window's end, so an alert about a surge in August is dated August — not to
   * the day the replay ran, which stamped every historical event with one date.
   * Unset in live ticks, where the window just ended and now is the right date.
   */
  alertsAsOf?: Date;
}

export interface StageResult {
  processed: number;
  failed: number;
  message?: string;
  /** Set by a stage that had nothing to do, so it logs as skipped not succeeded. */
  skipped?: boolean;
}

/**
 * Run a stage with timing, logging and error capture.
 *
 * Errors are recorded and re-thrown as a `StageFailure` carrying the log row id,
 * so the orchestrator can decide whether one stage failing should stop the tick.
 * The log row is written in a `finally`, because a stage that throws is exactly
 * the case where the operator most needs the record.
 */
export async function runStage(
  context: PipelineContext,
  stage: string,
  fn: () => Promise<StageResult>,
  options: { sourceId?: string | null } = {},
): Promise<StageResult> {
  const startedAt = new Date();
  const started = performance.now();

  let result: StageResult = { processed: 0, failed: 0 };
  let status: StreamStatus = "succeeded";
  let message: string | null = null;
  let thrown: unknown = null;

  try {
    result = await fn();
    status = result.skipped ? "skipped" : "succeeded";
    message = result.message ?? null;
    if (result.failed > 0 && result.processed === 0) status = "failed";
  } catch (error) {
    status = "failed";
    thrown = error;
    message = error instanceof Error ? error.message : String(error);
    result = { processed: 0, failed: 1, message };
  } finally {
    const elapsedSeconds = (performance.now() - started) / 1000;

    // A logging failure must not mask the stage's own outcome, so this insert
    // is deliberately swallowed.
    await context.db
      .query(
        `insert into stream_processing_log
           (source_id, stage, records_processed, records_failed, processing_time,
            status, message, started_at, finished_at, driver)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          options.sourceId ?? null,
          stage,
          result.processed,
          result.failed,
          Number(elapsedSeconds.toFixed(3)),
          status,
          message?.slice(0, 1000) ?? null,
          startedAt.toISOString(),
          new Date().toISOString(),
          context.driver ?? null,
        ],
      )
      .catch((error: unknown) => {
        context.log(
          `[${stage}] could not write stream log: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });

    context.log(
      `[${stage}] ${status} · ${result.processed} processed · ${result.failed} failed · ` +
        `${elapsedSeconds.toFixed(2)}s${message ? ` · ${message}` : ""}`,
    );
  }

  if (thrown) throw thrown;
  return result;
}

/**
 * ────────────────────────────────────────────────────────────────────────────
 * Windowing
 * ────────────────────────────────────────────────────────────────────────────
 *
 * Analysis windows are **sliding**: a fixed span (`windowDays`) that advances by
 * a smaller stride (`windowStepDays`). With the defaults — 7-day span, 2-day
 * step — consecutive windows overlap by 5 days and a 10-week corpus yields
 * ~35 observations instead of 10.
 *
 * Why sliding rather than tumbling:
 *
 *   Resolution. A tumbling weekly window can only say "this changed sometime in
 *   week 8". A 2-day step locates the change to within two days, which for a
 *   platform whose subject is how fast public language reacts to events is the
 *   difference between a usable measurement and a shrug.
 *
 *   Stability. Each window still holds a full 7 days of text, so the topic model
 *   and the embedding spaces have the same amount of data to work with as
 *   before. Shrinking the window to gain resolution would instead trade away the
 *   sample size every one of those methods depends on.
 *
 *   Boundary artefacts. With tumbling windows an event landing on a Sunday
 *   splits across two windows and is diluted in both. Overlapping windows
 *   guarantee that any 7-day span in the corpus is captured whole by at least
 *   one window.
 *
 * The cost, stated because it affects how the output must be read: consecutive
 * sliding windows share most of their documents, so their measurements are
 * **strongly autocorrelated**. A smooth-looking trend in a sliding series is
 * partly the overlap talking. Any statistic that assumes independent
 * observations — the hypothesis engine's p-values in particular — is
 * correspondingly optimistic, and the UI says so where those numbers appear.
 *
 * Windows are anchored to a fixed epoch rather than to "now", so the same
 * calendar day always falls in the same set of windows no matter when the
 * pipeline runs. Without that anchoring a re-run would slice the corpus
 * differently and every score would move.
 */
const WINDOW_EPOCH = Date.UTC(2020, 0, 6); // a Monday

/**
 * Start of the most recent window that has *begun* on or before `date`.
 *
 * With sliding windows a date belongs to several windows at once; this returns
 * the latest of them, which is the one a "current window" calculation wants.
 */
export function windowStart(date: Date, windowDays: number, stepDays = windowDays): Date {
  const step = Math.max(1, Math.min(stepDays, windowDays));
  const days = Math.floor((date.getTime() - WINDOW_EPOCH) / 86_400_000);
  const index = Math.floor(days / step);
  return new Date(WINDOW_EPOCH + index * step * 86_400_000);
}

export function windowEnd(start: Date, windowDays: number): Date {
  return new Date(start.getTime() + windowDays * 86_400_000);
}

/** The window one step earlier. */
export function previousWindow(start: Date, stepDays: number): Date {
  return new Date(start.getTime() - stepDays * 86_400_000);
}

/**
 * Every complete window covering a corpus, oldest first.
 *
 * A window is complete when its whole span lies in the past. Windows still
 * accumulating documents are excluded: any frequency or growth rate computed
 * from one would be an artefact of when the pipeline happened to run.
 */
export function slidingWindows(
  corpusStart: Date,
  windowDays: number,
  stepDays: number,
  now: Date = new Date(),
): Date[] {
  const step = Math.max(1, Math.min(stepDays, windowDays));
  const first = windowStart(corpusStart, windowDays, step);

  // The last window whose end has already passed.
  const latestComplete = new Date(
    windowStart(now, windowDays, step).getTime() - windowDays * 86_400_000,
  );

  const windows: Date[] = [];
  for (
    let cursor = first.getTime();
    cursor <= latestComplete.getTime();
    cursor += step * 86_400_000
  ) {
    windows.push(new Date(cursor));
  }

  return windows;
}

/** `YYYY-MM-DD` in UTC, the format every `date` column here expects. */
export function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}
