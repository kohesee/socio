/**
 * Stream bus — the contract between collection and analysis.
 *
 * Apache Kafka carries it (`KafkaStreamBus`, kafka-bus.ts). `StreamBus` is the
 * contract the driver satisfies: at-least-once delivery, exclusive claim within
 * a consumer group, explicit ack, and retry with backoff into a dead-letter
 * topic.
 *
 * A Postgres-backed queue used to sit behind the same interface as the default,
 * with Kafka opt-in. Kafka is now the only production driver: the
 * specification names it, and a second queue implementation that nothing in
 * production exercises is one that quietly stops working. The in-memory bus
 * below remains for tests.
 *
 * The cost worth naming: a document is written to Postgres and then published
 * to Kafka, two systems, so a crash between the two leaves a document stored
 * but never analysed. Collection is idempotent on content hash and the NLP
 * stage also sweeps unprocessed documents (see analyze.ts), so such a document
 * is picked up on a later tick rather than lost.
 */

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
