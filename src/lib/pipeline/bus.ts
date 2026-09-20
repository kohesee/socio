/**
 * Stream bus — the Kafka seam.
 *
 * The spec names Apache Kafka as the streaming substrate. `StreamBus` is the
 * contract a Kafka driver and the Postgres driver below both satisfy:
 * at-least-once delivery, consumer-group-style exclusive claim, explicit ack,
 * and retry with backoff into a dead-letter state.
 *
 * The Postgres implementation is the default and it is the right call at this
 * project's scale. A single ministry feed plus a few subreddits produces
 * thousands of documents a day, not millions a second; a broker would add a
 * second stateful system to operate, a second place for the corpus to be
 * half-written, and no throughput anyone needs. Running the queue inside the
 * same database as the corpus also buys something Kafka cannot: enqueueing a
 * document and marking it collected happen in one transaction, so the queue can
 * never disagree with the table it feeds.
 *
 * What is given up is genuine and worth naming: no replay from an arbitrary
 * offset, no fan-out to independent consumer groups, and a throughput ceiling
 * set by Postgres row contention rather than by partitions. If this platform
 * ever ingests at a rate where those matter, `KafkaStreamBus` implements this
 * same interface and the pipeline stages do not change.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { IngestionMessage } from "@/lib/supabase/types";

export interface StreamMessage<T = Record<string, unknown>> {
  id: number | string;
  topic: string;
  payload: T;
  sourceId: string | null;
  attempts: number;
}

export interface StreamBus {
  /** Append messages to a topic. */
  publish(
    topic: string,
    messages: Array<{ payload: Record<string, unknown>; sourceId?: string | null }>,
  ): Promise<number>;

  /**
   * Claim up to `batchSize` messages. Claimed messages are invisible to other
   * consumers until acked, nacked, or the lease expires.
   */
  consume<T = Record<string, unknown>>(
    topic: string,
    batchSize: number,
  ): Promise<Array<StreamMessage<T>>>;

  /** Mark a message done. */
  ack(messageId: number | string): Promise<void>;

  /** Mark a message failed; the driver decides retry vs dead-letter. */
  nack(messageId: number | string, error: string): Promise<void>;

  /** Queue depth by status, for the monitoring view. */
  depth(topic: string): Promise<{ queued: number; running: number; failed: number }>;
}

/** Logical topics. Named like Kafka topics so the mapping stays obvious. */
export const TOPICS = {
  /** Raw records straight off a collector, not yet parsed. */
  RAW_CONTENT: "raw.content",
  /** Documents written to the corpus and awaiting NLP. */
  PARSED_CONTENT: "parsed.content",
  /** Windows that need the topic model re-fitted. */
  TOPIC_WINDOW: "analysis.topic_window",
  /** Window pairs that need drift measured. */
  DRIFT_WINDOW: "analysis.drift_window",
} as const;

export class PostgresStreamBus implements StreamBus {
  constructor(private readonly db: SupabaseClient) {}

  async publish(
    topic: string,
    messages: Array<{ payload: Record<string, unknown>; sourceId?: string | null }>,
  ): Promise<number> {
    if (messages.length === 0) return 0;

    const rows = messages.map((m) => ({
      topic,
      payload: m.payload,
      source_id: m.sourceId ?? null,
    }));

    const { error, count } = await this.db
      .from("ingestion_queue")
      .insert(rows, { count: "exact" });

    if (error) throw new Error(`publish to ${topic} failed: ${error.message}`);
    return count ?? rows.length;
  }

  async consume<T = Record<string, unknown>>(
    topic: string,
    batchSize: number,
  ): Promise<Array<StreamMessage<T>>> {
    // The claim has to be atomic against concurrent workers, which a plain
    // select-then-update is not. dequeue_ingestion_batch does it in one
    // statement with FOR UPDATE SKIP LOCKED.
    const { data, error } = await this.db.rpc("dequeue_ingestion_batch", {
      p_topic: topic,
      p_batch_size: batchSize,
      p_lease_seconds: 300,
    });

    if (error) throw new Error(`consume from ${topic} failed: ${error.message}`);

    return ((data ?? []) as IngestionMessage[]).map((row) => ({
      id: row.message_id,
      topic: row.topic,
      payload: row.payload as T,
      sourceId: row.source_id,
      attempts: row.attempts,
    }));
  }

  async ack(messageId: number | string): Promise<void> {
    const { error } = await this.db.rpc("complete_ingestion_message", {
      p_message_id: Number(messageId),
      p_succeeded: true,
      p_error: null,
    });
    if (error) throw new Error(`ack ${messageId} failed: ${error.message}`);
  }

  async nack(messageId: number | string, errorMessage: string): Promise<void> {
    const { error } = await this.db.rpc("complete_ingestion_message", {
      p_message_id: Number(messageId),
      p_succeeded: false,
      // Truncated: a stack trace in a queue row helps nobody and bloats the table.
      p_error: errorMessage.slice(0, 1000),
    });
    if (error) throw new Error(`nack ${messageId} failed: ${error.message}`);
  }

  async depth(topic: string): Promise<{ queued: number; running: number; failed: number }> {
    const counts = await Promise.all(
      (["queued", "running", "failed"] as const).map(async (status) => {
        const { count, error } = await this.db
          .from("ingestion_queue")
          .select("message_id", { count: "exact", head: true })
          .eq("topic", topic)
          .eq("status", status);
        if (error) throw new Error(`depth(${topic}) failed: ${error.message}`);
        return count ?? 0;
      }),
    );

    return { queued: counts[0], running: counts[1], failed: counts[2] };
  }
}

/**
 * In-memory bus for tests.
 *
 * Same semantics minus durability: leases are honoured, retries are counted,
 * and messages past their attempt budget are parked rather than looping.
 */
export class InMemoryStreamBus implements StreamBus {
  private nextId = 1;
  private readonly messages = new Map<
    number,
    {
      topic: string;
      payload: Record<string, unknown>;
      sourceId: string | null;
      status: "queued" | "running" | "succeeded" | "failed";
      attempts: number;
      lockedUntil: number | null;
    }
  >();

  constructor(private readonly maxAttempts = 5) {}

  async publish(
    topic: string,
    messages: Array<{ payload: Record<string, unknown>; sourceId?: string | null }>,
  ): Promise<number> {
    for (const m of messages) {
      this.messages.set(this.nextId++, {
        topic,
        payload: m.payload,
        sourceId: m.sourceId ?? null,
        status: "queued",
        attempts: 0,
        lockedUntil: null,
      });
    }
    return messages.length;
  }

  async consume<T = Record<string, unknown>>(
    topic: string,
    batchSize: number,
  ): Promise<Array<StreamMessage<T>>> {
    const now = Date.now();
    const claimed: Array<StreamMessage<T>> = [];

    for (const [id, message] of this.messages) {
      if (claimed.length >= batchSize) break;
      if (message.topic !== topic) continue;

      const isAvailable =
        message.status === "queued" ||
        (message.status === "running" && message.lockedUntil !== null && message.lockedUntil < now);
      if (!isAvailable) continue;

      message.status = "running";
      message.attempts += 1;
      message.lockedUntil = now + 300_000;

      claimed.push({
        id,
        topic: message.topic,
        payload: message.payload as T,
        sourceId: message.sourceId,
        attempts: message.attempts,
      });
    }

    return claimed;
  }

  async ack(messageId: number | string): Promise<void> {
    const message = this.messages.get(Number(messageId));
    if (!message) return;
    message.status = "succeeded";
    message.lockedUntil = null;
  }

  async nack(messageId: number | string): Promise<void> {
    const message = this.messages.get(Number(messageId));
    if (!message) return;
    message.status = message.attempts >= this.maxAttempts ? "failed" : "queued";
    message.lockedUntil = null;
  }

  async depth(topic: string): Promise<{ queued: number; running: number; failed: number }> {
    let queued = 0;
    let running = 0;
    let failed = 0;
    for (const message of this.messages.values()) {
      if (message.topic !== topic) continue;
      if (message.status === "queued") queued++;
      else if (message.status === "running") running++;
      else if (message.status === "failed") failed++;
    }
    return { queued, running, failed };
  }
}
