/**
 * Kafka driver for the stream bus.
 *
 * Implements the same `StreamBus` contract as `PostgresStreamBus`, so selecting
 * it is an environment variable and no pipeline stage changes.
 *
 * ── Mapping a queue contract onto a log ─────────────────────────────────────
 *
 * Kafka is not a queue, and pretending otherwise is how people get burned by
 * it. It is a partitioned, append-only log with per-consumer-group offsets.
 * There is no per-message acknowledgement and no way to make one message
 * invisible while a sibling is processed. Every difference below follows from
 * that, and each is a deliberate choice rather than an approximation:
 *
 * `consume` fetches a batch and holds it in memory. Offsets are NOT committed
 * on fetch. A crash before acking replays the batch, which is at-least-once —
 * the same guarantee the Postgres driver gives, arrived at differently.
 *
 * `ack` records the message as done. Offsets are committed as a contiguous
 * prefix only: if messages 5, 6 and 8 are acked but 7 is not, the committed
 * offset is 7, and 7 and 8 both replay. Committing past an unacked message
 * would lose it. This is the standard consequence of offset-based progress and
 * is why downstream writes are idempotent (see `content_hash` on the corpus).
 *
 * `nack` republishes to a retry topic with an incremented attempt header, then
 * acks the original so the partition can advance. A poison message must not
 * block every message behind it in its partition, which is exactly what
 * in-place retry would do. Past `maxAttempts` the message goes to the
 * dead-letter topic instead. This retry-topic pattern is the conventional Kafka
 * answer and it is what `max_attempts` on the Postgres queue emulates.
 *
 * `depth` reports consumer lag from the admin API rather than counting rows.
 * Lag is the honest Kafka analogue of queue depth; there is no "failed" count
 * because failures live in a separate topic, so the dead-letter topic's own lag
 * is reported there.
 *
 * ── When to use which driver ────────────────────────────────────────────────
 *
 * Postgres: a document can be written to the corpus and enqueued in one
 * transaction, which no external broker can offer. Better for a single worker
 * at this project's volume.
 *
 * Kafka: independent consumer groups, replay from an arbitrary offset,
 * horizontal scale across partitions, and retention independent of processing.
 * Necessary once more than one system needs to read the same stream.
 */

import { Kafka, type Admin, type Consumer, type Producer, logLevel } from "kafkajs";
import type { StreamBus, StreamMessage } from "./bus";

export interface KafkaStreamBusOptions {
  brokers: string[];
  clientId?: string;
  groupId?: string;
  /** Attempts before a message is dead-lettered. Default 5. */
  maxAttempts?: number;
  /** Milliseconds to wait for a batch before returning empty. Default 3000. */
  fetchTimeoutMs?: number;
  /** Partitions for newly created main topics. Default 3. */
  partitions?: number;
  /** Replication factor for newly created topics. Default 1 (single broker). */
  replicationFactor?: number;
  ssl?: boolean;
  sasl?: { mechanism: "plain" | "scram-sha-256" | "scram-sha-512"; username: string; password: string };
}

/** Header names carried on every message. */
const HEADER_ATTEMPTS = "x-attempts";
const HEADER_SOURCE_ID = "x-source-id";
const HEADER_ORIGIN_TOPIC = "x-origin-topic";

const RETRY_SUFFIX = ".retry";
const DLQ_SUFFIX = ".dlq";

interface InFlight {
  topic: string;
  partition: number;
  offset: string;
  attempts: number;
  sourceId: string | null;
  payload: Record<string, unknown>;
}

export class KafkaStreamBus implements StreamBus {
  private readonly kafka: Kafka;
  private readonly maxAttempts: number;
  private readonly fetchTimeoutMs: number;
  private readonly groupId: string;
  private readonly partitions: number;
  private readonly replicationFactor: number;

  private producer: Producer | null = null;
  private consumer: Consumer | null = null;
  private admin: Admin | null = null;

  /** Topics this consumer has subscribed to; kafkajs requires subscribe-before-run. */
  private readonly subscribed = new Set<string>();

  /** Messages fetched and not yet acked or nacked, keyed by message id. */
  private readonly inFlight = new Map<string, InFlight>();

  /**
   * Highest contiguously-acked offset per topic-partition.
   *
   * Kafka commits a single offset per partition meaning "everything before this
   * is done", so progress can only advance across a gap-free prefix.
   */
  private readonly acked = new Map<string, Set<bigint>>();

  /**
   * Oldest offset per topic-partition that has not yet been committed.
   *
   * Set when a partition first delivers a message, and advanced past each
   * committed run. Without it there is no way to distinguish "offset 3 was
   * acked and committed" from "offset 3 is still being processed" — both look
   * like an absence from the acked set, and conflating them commits past live
   * work.
   */
  private readonly lowWaterMark = new Map<string, bigint>();

  /** Buffered batch, filled by the consumer's run loop and drained by consume(). */
  private buffer: StreamMessage[] = [];
  private running = false;

  constructor(options: KafkaStreamBusOptions) {
    this.maxAttempts = options.maxAttempts ?? 5;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 3_000;
    this.groupId = options.groupId ?? "lde-pipeline";
    this.partitions = options.partitions ?? 3;
    this.replicationFactor = options.replicationFactor ?? 1;

    this.kafka = new Kafka({
      clientId: options.clientId ?? "lde-worker",
      brokers: options.brokers,
      ssl: options.ssl,
      // kafkajs types SASL as a discriminated union on `mechanism`, so a widened
      // mechanism string does not narrow. Rebuilding it per-case is what makes
      // the union check.
      sasl: options.sasl
        ? options.sasl.mechanism === "plain"
          ? { mechanism: "plain", username: options.sasl.username, password: options.sasl.password }
          : options.sasl.mechanism === "scram-sha-256"
            ? { mechanism: "scram-sha-256", username: options.sasl.username, password: options.sasl.password }
            : { mechanism: "scram-sha-512", username: options.sasl.username, password: options.sasl.password }
        : undefined,
      // kafkajs logs every rebalance at INFO, which drowns the pipeline's own
      // output. Warnings and errors still surface.
      logLevel: logLevel.WARN,
      // Retries are deliberately left at the kafkajs default. Capping them on
      // an idempotent producer invalidates its exactly-once guarantee, which
      // kafkajs warns about — and the guarantee is the reason for enabling
      // idempotence in the first place.
      retry: { initialRetryTime: 300 },
    });
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  private async getProducer(): Promise<Producer> {
    if (this.producer) return this.producer;
    const producer = this.kafka.producer({ allowAutoTopicCreation: true, idempotent: true });
    await producer.connect();
    this.producer = producer;
    return producer;
  }

  private async getAdmin(): Promise<Admin> {
    if (this.admin) return this.admin;
    const admin = this.kafka.admin();
    await admin.connect();
    this.admin = admin;
    return admin;
  }

  /**
   * Create a topic and its retry/dead-letter companions if they do not exist.
   *
   * `allowAutoTopicCreation` on the producer covers the main topic on first
   * publish, but a consumer subscribing to a topic nobody has published to yet
   * fails with "This server does not host this topic-partition" — which is
   * exactly the case for `.retry` before the first failure. Creating all three
   * up front also lets the partition count be set deliberately rather than
   * inherited from the broker default.
   */
  private async ensureTopics(topic: string): Promise<void> {
    const admin = await this.getAdmin();
    const wanted = [topic, `${topic}${RETRY_SUFFIX}`, `${topic}${DLQ_SUFFIX}`];

    const existing = new Set(await admin.listTopics());
    const missing = wanted.filter((name) => !existing.has(name));
    if (missing.length === 0) return;

    await admin.createTopics({
      topics: missing.map((name) => ({
        topic: name,
        // Retry and dead-letter traffic is low volume and benefits from
        // ordering, so a single partition each; the main topic is partitioned
        // for parallel consumers.
        numPartitions: name === topic ? this.partitions : 1,
        replicationFactor: this.replicationFactor,
      })),
      // Kafka creates topics asynchronously; without this the subscribe that
      // follows can still race the creation.
      waitForLeaders: true,
    });
  }

  private async getConsumer(): Promise<Consumer> {
    if (this.consumer) return this.consumer;
    const consumer = this.kafka.consumer({
      groupId: this.groupId,
      // Offsets are committed explicitly, after the work is done. Auto-commit
      // would mark a message complete the moment it was fetched, turning a
      // worker crash into silent data loss.
      sessionTimeout: 45_000,
      heartbeatInterval: 5_000,
    });
    await consumer.connect();
    this.consumer = consumer;
    return consumer;
  }

  async disconnect(): Promise<void> {
    await Promise.all([
      this.producer?.disconnect(),
      this.consumer?.disconnect(),
      this.admin?.disconnect(),
    ]);
    this.producer = null;
    this.consumer = null;
    this.admin = null;
    this.running = false;
    this.subscribed.clear();
    this.lowWaterMark.clear();
    this.acked.clear();
    this.inFlight.clear();
    this.buffer = [];
  }

  // ── StreamBus ─────────────────────────────────────────────────────────────

  async publish(
    topic: string,
    messages: Array<{ payload: Record<string, unknown>; sourceId?: string | null }>,
  ): Promise<number> {
    if (messages.length === 0) return 0;

    await this.ensureTopics(topic);
    const producer = await this.getProducer();

    await producer.send({
      topic,
      messages: messages.map((message) => ({
        /*
         * Keying by source id puts every document from one source on the same
         * partition, which gives per-source ordering. Documents from different
         * sources have no ordering relationship worth preserving, so spreading
         * them across partitions is free parallelism.
         */
        key: message.sourceId ?? null,
        value: JSON.stringify(message.payload),
        headers: {
          [HEADER_ATTEMPTS]: "0",
          [HEADER_SOURCE_ID]: message.sourceId ?? "",
          [HEADER_ORIGIN_TOPIC]: topic,
        },
      })),
    });

    return messages.length;
  }

  async consume<T = Record<string, unknown>>(
    topic: string,
    batchSize: number,
  ): Promise<Array<StreamMessage<T>>> {
    await this.ensureSubscribed(topic);

    /*
     * One consumer feeds one buffer for every subscribed topic, so the batch
     * must be filtered. Draining the buffer blindly would hand a caller asking
     * for `raw.content` whatever happened to arrive on `parsed.content`.
     *
     * Messages from a retry topic are reported under their origin topic (see
     * `stripSuffix` in the run loop), so both belong to the same logical stream
     * and match here, which is the intended behaviour.
     */
    const deadline = Date.now() + this.fetchTimeoutMs;
    let batch = this.takeFromBuffer(topic, batchSize);

    while (batch.length === 0 && Date.now() < deadline) {
      await sleep(50);
      batch = this.takeFromBuffer(topic, batchSize);
    }

    return batch as Array<StreamMessage<T>>;
  }

  /** Remove up to `limit` buffered messages belonging to `topic`. */
  private takeFromBuffer(topic: string, limit: number): StreamMessage[] {
    const taken: StreamMessage[] = [];
    const remaining: StreamMessage[] = [];

    for (const message of this.buffer) {
      if (taken.length < limit && message.topic === topic) taken.push(message);
      else remaining.push(message);
    }

    this.buffer = remaining;
    return taken;
  }

  async ack(messageId: number | string): Promise<void> {
    const id = String(messageId);
    const message = this.inFlight.get(id);
    if (!message) return;

    this.inFlight.delete(id);
    this.markAcked(message);
    await this.commitContiguous(message.topic, message.partition);
  }

  async nack(messageId: number | string, error: string): Promise<void> {
    const id = String(messageId);
    const message = this.inFlight.get(id);
    if (!message) return;

    this.inFlight.delete(id);

    const nextAttempt = message.attempts + 1;
    const exhausted = nextAttempt >= this.maxAttempts;
    const originTopic = stripSuffix(message.topic);

    const producer = await this.getProducer();
    await producer.send({
      topic: exhausted ? `${originTopic}${DLQ_SUFFIX}` : `${originTopic}${RETRY_SUFFIX}`,
      messages: [
        {
          key: message.sourceId ?? null,
          value: JSON.stringify(message.payload),
          headers: {
            [HEADER_ATTEMPTS]: String(nextAttempt),
            [HEADER_SOURCE_ID]: message.sourceId ?? "",
            [HEADER_ORIGIN_TOPIC]: originTopic,
            "x-error": error.slice(0, 1000),
            "x-failed-at": new Date().toISOString(),
          },
        },
      ],
    });

    /*
     * Ack the original after republishing.
     *
     * The order matters and the failure mode is worth naming: a crash between
     * the send and the commit replays the message, producing a duplicate in the
     * retry topic. That is the right way round. The alternative — commit first —
     * would drop the message entirely if the send failed.
     */
    this.markAcked(message);
    await this.commitContiguous(message.topic, message.partition);
  }

  async depth(topic: string): Promise<{ queued: number; running: number; failed: number }> {
    const admin = await this.getAdmin();

    const [queued, failed] = await Promise.all([
      this.lagFor(admin, topic),
      this.lagFor(admin, `${stripSuffix(topic)}${DLQ_SUFFIX}`),
    ]);

    return {
      queued,
      // In-flight messages are the Kafka analogue of "running": fetched, not
      // yet acked, and therefore not reflected in the committed offset.
      running: this.inFlight.size,
      failed,
    };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * Subscribe to a topic and its retry companion, starting the run loop once.
   *
   * kafkajs requires all subscriptions before `run()`, and a running consumer
   * cannot take new ones — so adding a topic restarts the consumer. In practice
   * the pipeline subscribes to a fixed set on the first tick and never again.
   */
  private async ensureSubscribed(topic: string): Promise<void> {
    const retryTopic = `${topic}${RETRY_SUFFIX}`;
    if (this.subscribed.has(topic)) return;

    await this.ensureTopics(topic);

    const consumer = await this.getConsumer();

    if (this.running) {
      await consumer.stop();
      this.running = false;
    }

    this.subscribed.add(topic);
    this.subscribed.add(retryTopic);

    for (const name of this.subscribed) {
      await consumer.subscribe({ topic: name, fromBeginning: true });
    }

    await consumer.run({
      autoCommit: false,
      eachMessage: async ({ topic: messageTopic, partition, message }) => {
        const id = `${messageTopic}:${partition}:${message.offset}`;
        const attempts = Number(message.headers?.[HEADER_ATTEMPTS]?.toString() ?? "0");
        const sourceId = message.headers?.[HEADER_SOURCE_ID]?.toString() || null;

        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(message.value?.toString() ?? "{}");
        } catch {
          // Unparseable payloads cannot be retried into usefulness. Record the
          // offset as acked so the partition advances past it.
          const badKey = `${messageTopic}:${partition}`;
          if (!this.lowWaterMark.has(badKey)) {
            this.lowWaterMark.set(badKey, BigInt(message.offset));
          }
          this.markAcked({ topic: messageTopic, partition, offset: message.offset });
          await this.commitContiguous(messageTopic, partition);
          return;
        }

        // First sighting of a partition establishes where committing starts.
        const partitionKey = `${messageTopic}:${partition}`;
        if (!this.lowWaterMark.has(partitionKey)) {
          this.lowWaterMark.set(partitionKey, BigInt(message.offset));
        }

        this.inFlight.set(id, {
          topic: messageTopic,
          partition,
          offset: message.offset,
          attempts,
          sourceId,
          payload,
        });

        this.buffer.push({ id, topic: stripSuffix(messageTopic), payload, sourceId, attempts });
      },
    });

    this.running = true;
  }

  private markAcked(message: Pick<InFlight, "topic" | "partition" | "offset">): void {
    const key = `${message.topic}:${message.partition}`;
    const set = this.acked.get(key) ?? new Set<bigint>();
    set.add(BigInt(message.offset));
    this.acked.set(key, set);
  }

  /**
   * Commit the longest gap-free run of acked offsets.
   *
   * Offsets are committed as "next offset to read", so the value sent is one
   * past the last contiguously-acked message. Stopping at the first gap is what
   * prevents committing past a message that is still in flight — doing so would
   * silently drop it on the next rebalance.
   */
  private async commitContiguous(topic: string, partition: number): Promise<void> {
    const key = `${topic}:${partition}`;
    const set = this.acked.get(key);
    if (!set || set.size === 0) return;

    /*
     * Advance from the low-water mark — the oldest offset not yet committed —
     * and stop at the first offset that has not been acked.
     *
     * The obvious implementation, walking from the lowest *acked* offset, is
     * wrong in a way that loses messages. A message still being processed has
     * not been acked, so it is not in the set at all, and starting from the
     * lowest acked offset simply steps over it: with 3, 4 and 5 delivered and
     * only 4 and 5 acked, that logic commits offset 6, and a crash then resumes
     * past message 3, which is never redelivered and never processed.
     *
     * Anchoring on the low-water mark makes the gap visible. Offset 3 is absent
     * from the acked set, the walk stops immediately, and nothing is committed
     * until 3 is done.
     */
    const lowWater = this.lowWaterMark.get(key);
    if (lowWater === undefined) return;

    let highest: bigint | null = null;
    for (let cursor = lowWater; set.has(cursor); cursor += 1n) {
      highest = cursor;
    }

    if (highest === null) return;

    const nextOffset = highest + 1n;

    const consumer = await this.getConsumer();
    await consumer.commitOffsets([
      { topic, partition, offset: nextOffset.toString() },
    ]);

    // Everything at or below the committed point is durable. Drop it, and move
    // the mark forward so the next walk starts where this one stopped.
    for (const offset of [...set]) {
      if (offset <= highest) set.delete(offset);
    }
    this.lowWaterMark.set(key, nextOffset);
  }

  /** Total consumer lag across a topic's partitions. */
  private async lagFor(admin: Admin, topic: string): Promise<number> {
    try {
      const [offsets, committed] = await Promise.all([
        admin.fetchTopicOffsets(topic),
        admin.fetchOffsets({ groupId: this.groupId, topics: [topic] }),
      ]);

      const committedByPartition = new Map(
        (committed[0]?.partitions ?? []).map((p) => [p.partition, BigInt(p.offset)]),
      );

      let lag = 0n;
      for (const partition of offsets) {
        const high = BigInt(partition.high);
        const current = committedByPartition.get(partition.partition) ?? 0n;
        // A never-committed group reports -1.
        const position = current < 0n ? BigInt(partition.low) : current;
        lag += high - position;
      }

      return Number(lag);
    } catch {
      // A topic that does not exist yet has no lag, which is the truthful
      // answer rather than an error.
      return 0;
    }
  }
}

function stripSuffix(topic: string): string {
  if (topic.endsWith(RETRY_SUFFIX)) return topic.slice(0, -RETRY_SUFFIX.length);
  if (topic.endsWith(DLQ_SUFFIX)) return topic.slice(0, -DLQ_SUFFIX.length);
  return topic;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
