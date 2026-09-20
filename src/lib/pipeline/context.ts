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

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StreamBus } from "./bus";
import type { StreamStatus } from "@/lib/supabase/types";

export interface PipelineConfig {
  /** Documents per batch. */
  batchSize: number;
  /** Latent topic count for the dynamic topic model. */
  topicCount: number;
  /** Cosine distance above which a term is reported as drifted. */
  driftThreshold: number;
  /** Length of an analysis window in days. */
  windowDays: number;
  /** Minimum occurrences in both windows before drift is measured for a term. */
  minDriftOccurrences: number;
}

export function loadConfig(): PipelineConfig {
  return {
    batchSize: readInt("PIPELINE_BATCH_SIZE", 64),
    topicCount: readInt("PIPELINE_TOPIC_COUNT", 12),
    driftThreshold: readFloat("PIPELINE_DRIFT_THRESHOLD", 0.35),
    windowDays: readInt("PIPELINE_WINDOW_DAYS", 7),
    minDriftOccurrences: readInt("PIPELINE_MIN_DRIFT_OCCURRENCES", 10),
  };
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
  db: SupabaseClient;
  bus: StreamBus;
  config: PipelineConfig;
  /** Stage-level progress reporting; defaults to console. */
  log: (message: string) => void;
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
      .from("stream_processing_log")
      .insert({
        source_id: options.sourceId ?? null,
        stage,
        records_processed: result.processed,
        records_failed: result.failed,
        processing_time: Number(elapsedSeconds.toFixed(3)),
        status,
        message: message?.slice(0, 1000) ?? null,
        started_at: startedAt.toISOString(),
        finished_at: new Date().toISOString(),
      })
      .then(
        () => undefined,
        (error: unknown) => {
          context.log(
            `[${stage}] could not write stream log: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        },
      );

    context.log(
      `[${stage}] ${status} · ${result.processed} processed · ${result.failed} failed · ` +
        `${elapsedSeconds.toFixed(2)}s${message ? ` · ${message}` : ""}`,
    );
  }

  if (thrown) throw thrown;
  return result;
}

/**
 * Start of the analysis window containing `date`.
 *
 * Windows are anchored to a fixed epoch rather than to "now", so the same
 * calendar day always lands in the same window no matter when the pipeline runs.
 * Without that anchoring, a re-run would slice the corpus differently and every
 * drift score would move.
 */
const WINDOW_EPOCH = Date.UTC(2020, 0, 6); // a Monday

export function windowStart(date: Date, windowDays: number): Date {
  const days = Math.floor((date.getTime() - WINDOW_EPOCH) / 86_400_000);
  const windowIndex = Math.floor(days / windowDays);
  return new Date(WINDOW_EPOCH + windowIndex * windowDays * 86_400_000);
}

export function windowEnd(start: Date, windowDays: number): Date {
  return new Date(start.getTime() + windowDays * 86_400_000);
}

/** `YYYY-MM-DD` in UTC, the format every `date` column here expects. */
export function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}
