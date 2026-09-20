/**
 * Kafka driver integration test.
 *
 *   docker compose -f docker-compose.kafka.yml up -d
 *   npm run test:kafka
 *
 * Exercises the parts of the `StreamBus` contract that Kafka implements
 * differently from Postgres, because those are the parts that can silently be
 * wrong. A driver that publishes and consumes is easy; one that commits offsets
 * correctly around a gap, and dead-letters a poison message instead of blocking
 * its partition forever, is not.
 *
 * Runs against a throwaway topic named with a timestamp, so it never disturbs
 * pipeline data and can be run repeatedly.
 */

import { config as loadEnv } from "dotenv";
import { KafkaStreamBus } from "@/lib/pipeline/kafka-bus";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const BROKERS = (process.env.KAFKA_BROKERS ?? "localhost:9092")
  .split(",")
  .map((b) => b.trim())
  .filter(Boolean);

let failures = 0;

function check(label: string, condition: boolean, detail = ""): void {
  if (condition) {
    console.log(`  ok    ${label}`);
  } else {
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
    failures++;
  }
}

async function main(): Promise<void> {
  const topic = `lde.test.${Date.now()}`;
  const groupId = `lde-test-${Date.now()}`;

  console.log(`Kafka driver test\n  brokers: ${BROKERS.join(", ")}\n  topic:   ${topic}\n`);

  const bus = new KafkaStreamBus({
    brokers: BROKERS,
    groupId,
    clientId: "lde-kafka-test",
    // Low, so the dead-letter path is reachable in a short test.
    maxAttempts: 2,
    fetchTimeoutMs: 8_000,
  });

  try {
    // ── publish ───────────────────────────────────────────────────────────
    const published = await bus.publish(
      topic,
      Array.from({ length: 6 }, (_, i) => ({
        payload: { index: i, note: `message ${i}` },
        sourceId: i % 2 === 0 ? "source-a" : "source-b",
      })),
    );
    check("publish reports the number sent", published === 6, `got ${published}`);

    // ── consume ───────────────────────────────────────────────────────────
    const first = await bus.consume<{ index: number }>(topic, 4);
    check("consume returns a bounded batch", first.length > 0 && first.length <= 4, `got ${first.length}`);
    check(
      "payloads survive the round trip",
      first.every((m) => typeof m.payload.index === "number"),
    );
    check(
      "source id survives as the partition key",
      first.every((m) => m.sourceId === "source-a" || m.sourceId === "source-b"),
    );

    // ── ack ───────────────────────────────────────────────────────────────
    for (const message of first) await bus.ack(message.id);
    check("ack completes without error", true);

    // ── nack → retry topic ────────────────────────────────────────────────
    const rest = await bus.consume<{ index: number }>(topic, 10);
    check("remaining messages are delivered", rest.length > 0, `got ${rest.length}`);

    if (rest.length > 0) {
      await bus.nack(rest[0].id, "deliberate failure from the driver test");
      check("nack completes without error", true);

      // The retried message comes back with its attempt count incremented,
      // which is what bounds the retry loop.
      const retried = await bus.consume<{ index: number }>(topic, 10);
      const withAttempts = retried.find((m) => m.attempts > 0);
      check(
        "a nacked message reappears with attempts incremented",
        withAttempts !== undefined,
        `attempts seen: ${retried.map((m) => m.attempts).join(",") || "none"}`,
      );

      // Second failure exhausts maxAttempts (2) and should dead-letter rather
      // than cycling forever.
      if (withAttempts) {
        await bus.nack(withAttempts.id, "second deliberate failure");
      }
      for (const message of retried) {
        if (message.id !== withAttempts?.id) await bus.ack(message.id);
      }
    }

    for (const message of rest.slice(1)) await bus.ack(message.id);

    // ── depth ─────────────────────────────────────────────────────────────
    const depth = await bus.depth(topic);
    check(
      "depth reports consumer lag and dead letters",
      typeof depth.queued === "number" &&
        typeof depth.running === "number" &&
        typeof depth.failed === "number",
      JSON.stringify(depth),
    );
    check(
      "the twice-failed message was dead-lettered",
      depth.failed >= 1,
      `dlq lag ${depth.failed}`,
    );

    console.log(`\n  dlq lag: ${depth.failed} · queued: ${depth.queued} · in flight: ${depth.running}`);
  } finally {
    await bus.disconnect();
  }

  console.log(`\n${failures === 0 ? "All checks passed." : `${failures} check(s) failed.`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("\nTest threw:", error instanceof Error ? error.message : error);
  console.error("\nIs the broker running?  docker compose -f docker-compose.kafka.yml up -d");
  process.exit(1);
});
