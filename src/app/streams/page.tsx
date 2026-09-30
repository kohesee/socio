/**
 * Live Streams — ingestion and pipeline health.
 *
 * Answers the operational question the dashboard cannot: is the data arriving,
 * and is the pipeline keeping up with it? A source that quietly stopped
 * collecting three weeks ago biases every register comparison downstream, and
 * nothing else in the product would surface that.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveConsole } from "@/components/LiveConsole";
import { AlertList } from "@/components/AlertList";
import { getAlerts, getLiveStream, getSources } from "@/lib/queries";
import { isSimulationMode } from "@/lib/auth";
import { PageExplainer } from "@/components/ui/Explainer";

export const metadata = { title: "Live Streams" };
export const dynamic = "force-dynamic";

const SOURCE_TYPE_LABEL: Record<string, string> = {
  government: "Government",
  news_media: "News media",
  social_media: "Social media",
  community_forum: "Community forum",
};

const API_TYPE_LABEL: Record<string, string> = {
  scraper_api: "Bright Data Scraper API",
  web_unlocker: "Bright Data Web Unlocker",
  rss: "RSS",
  public_api: "Public API",
};

export default async function StreamsPage() {
  const [streams, sources, alerts] = await Promise.all([
    getLiveStream(60),
    getSources(),
    getAlerts(20, false),
  ]);

  const simulated = await isSimulationMode();

  // Stage timings from the recent log, so a slow stage is visible without
  // opening a profiler.
  const stageStats = new Map<string, { runs: number; totalTime: number; failures: number; processed: number }>();
  for (const row of streams) {
    const stat = stageStats.get(row.stage) ?? { runs: 0, totalTime: 0, failures: 0, processed: 0 };
    stat.runs++;
    stat.totalTime += row.processing_time;
    stat.processed += row.records_processed;
    if (row.status === "failed") stat.failures++;
    stageStats.set(row.stage, stat);
  }

  // Which bus actually ran, read from what the pipeline recorded rather than
  // stated here. The previous version of this panel described a Postgres queue
  // and explained that a Kafka driver "is a drop-in replacement if throughput
  // ever warrants a broker" — while Kafka was running, with a consumer group
  // and a dead-letter topic. A page that describes its own system from a string
  // literal will eventually describe a system that no longer exists.
  const driver = streams.find((row) => row.driver)?.driver ?? null;
  const usingKafka = driver === "kafka";

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">Live Streams</h1>
      </header>

      <PageExplainer
        question={<>Is data still arriving, and is the pipeline keeping up with it?</>}
        method={
          <>
            Each source is polled on its own schedule. Documents flow through a
            queue into seven processing stages, and every stage execution writes a
            log row — success, failure, or a stated reason for skipping.
          </>
        }
        readIt={
          <>
            A <strong>skipped</strong> stage is usually correct rather than broken:
            stages decline to compute on insufficient data and say which threshold
            was missed. A source whose last collection was days ago is the thing
            to worry about — a silently dead feed biases every comparison
            downstream.
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Architecture */}
        <Card span={12} className="lg:col-span-12">
          <CardHeader
            title="Streaming architecture"
            hint={
              driver
                ? `Each stage claims work from the previous one through ${
                    usingKafka ? "Apache Kafka" : "a Postgres-backed queue"
                  }, with at-least-once delivery`
                : "Each stage claims work from the previous one with at-least-once delivery"
            }
          />
          <CardBody>
            <ol className="flex flex-wrap items-center gap-x-1 gap-y-2">
              {[
                { label: "Sources", note: simulated ? "synthetic replay" : "PIB · Reddit" },
                { label: "Collector", note: "normalise · dedupe" },
                // Named for whatever is actually carrying the work, so the
                // diagram cannot go on describing a queue after the pipeline
                // has moved to a broker.
                usingKafka
                  ? { label: "Kafka", note: "consumer groups · offsets · DLQ" }
                  : { label: "Queue", note: "claim · lease · retry" },
                { label: "NLP", note: "sentiment · entities · embeddings" },
                { label: "e5 + LEACE", note: "dynamic topics" },
                { label: "PPMI-SVD", note: "semantic drift" },
                { label: "Analytics", note: "narrative gap" },
              ].map((stage, index, all) => (
                <li key={stage.label} className="flex items-center gap-1">
                  <span
                    className="rounded-md border px-2.5 py-1.5 text-sm"
                    style={{
                      borderColor: "var(--accent-border)",
                      background: "var(--accent-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    <span className="font-semibold">{stage.label}</span>
                    <span className="ml-1.5 opacity-70">{stage.note}</span>
                  </span>
                  {index < all.length - 1 ? (
                    <span aria-hidden style={{ color: "var(--text-tertiary)" }}>
                      →
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
              {driver === null ? (
                <>
                  No stage has recorded which stream bus it used yet. Run the
                  worker and this will report the live driver.
                </>
              ) : usingKafka ? (
                <>
                  Running on <strong>Apache Kafka</strong>, as the specification
                  names. Stages are independent consumer groups committing their
                  own offsets, so one can be replayed from an earlier point
                  without disturbing the others; failures go to a{" "}
                  <code>.retry</code> topic with exponential backoff and then to{" "}
                  <code>.dlq</code> rather than blocking the partition. Set{" "}
                  <code>KAFKA_BROKERS</code> empty to fall back to the Postgres
                  queue, which satisfies the same <code>StreamBus</code>{" "}
                  interface and buys transactional enqueue-with-write instead.
                </>
              ) : (
                <>
                  Running on the <strong>Postgres queue</strong>: exclusive claim
                  with a visibility lease, explicit acknowledgement,
                  exponential-backoff retry and dead-lettering, which lets a
                  document be written to the corpus and enqueued in one
                  transaction. The Kafka driver satisfies the same{" "}
                  <code>StreamBus</code> interface — set{" "}
                  <code>KAFKA_BROKERS</code> to use it.
                </>
              )}
            </p>
          </CardBody>
        </Card>

        {/* Sources */}
        <Card span={7} className="lg:col-span-7">
          <CardHeader title="Sources" hint={`${sources.length} registered`} />
          <CardBody flush>
            {sources.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Type</th>
                    <th>Collection</th>
                    <th className="text-right">Documents</th>
                    <th className="text-right">Reliability</th>
                  </tr>
                </thead>
                <tbody>
                  {sources.map((source) => (
                    <tr key={source.source_id}>
                      <td>
                        <span className="font-medium">{source.source_name}</span>
                        {source.region ? (
                          <span className="ml-1.5 text-xs" style={{ color: "var(--text-tertiary)" }}>
                            {source.region}
                          </span>
                        ) : null}
                        <div className="mt-0.5 text-xs" style={{ color: "var(--text-tertiary)" }}>
                          {source.last_collected_at
                            ? `last collected ${formatRelative(source.last_collected_at)}`
                            : "never collected"}
                        </div>
                      </td>
                      <td className="text-sm" style={{ color: "var(--text-secondary)" }}>
                        {SOURCE_TYPE_LABEL[source.source_type] ?? source.source_type}
                      </td>
                      <td className="text-xs" style={{ color: "var(--text-tertiary)" }}>
                        {source.api_type ? API_TYPE_LABEL[source.api_type] ?? source.api_type : "—"}
                      </td>
                      <td className="tabular text-right">{source.document_count.toLocaleString()}</td>
                      <td className="tabular text-right">
                        <Badge
                          tone={source.reliability_score >= 0.8 ? "success" : source.reliability_score >= 0.5 ? "neutral" : "warning"}
                          title="Analyst-assigned trust weight. Feeds the confidence of every metric derived from this source."
                        >
                          {source.reliability_score.toFixed(2)}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No sources registered" detail="Seed them with `npm run db:reset`." />
            )}
          </CardBody>
        </Card>

        {/* Console */}
        <Card span={5} className="lg:col-span-5">
          <CardHeader title="Pipeline activity" hint="Live stage log" />
          <CardBody flush>
            {streams.length > 0 ? (
              <LiveConsole initialRows={streams} maxRows={60} />
            ) : (
              <EmptyState title="No runs recorded" detail="Start the worker with `npm run worker`." />
            )}
          </CardBody>
        </Card>

        {/* Stage performance */}
        <Card span={5} className="lg:col-span-5">
          <CardHeader title="Stage performance" hint={`Across the last ${streams.length} executions`} />
          <CardBody flush>
            {stageStats.size > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Stage</th>
                    <th className="text-right">Runs</th>
                    <th className="text-right">Mean time</th>
                    <th className="text-right">Processed</th>
                  </tr>
                </thead>
                <tbody>
                  {[...stageStats.entries()].map(([stage, stat]) => (
                    <tr key={stage}>
                      <td className="font-medium">
                        {stage}
                        {stat.failures > 0 ? (
                          <Badge tone="danger">{stat.failures} failed</Badge>
                        ) : null}
                      </td>
                      <td className="tabular text-right">{stat.runs}</td>
                      <td className="tabular text-right">{(stat.totalTime / stat.runs).toFixed(2)}s</td>
                      <td className="tabular text-right">{stat.processed.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No timings yet" />
            )}
          </CardBody>
        </Card>

        {/* Alerts */}
        <Card span={7} className="lg:col-span-7">
          <CardHeader
            title="Alerts"
            hint="Raised automatically when a threshold is crossed; acknowledgement is a researcher action and is audited"
          />
          <CardBody flush>
            <AlertList alerts={alerts} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function formatRelative(timestamp: string): string {
  const deltaMs = Date.now() - new Date(timestamp).getTime();
  const minutes = Math.round(deltaMs / 60_000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  return `${Math.round(hours / 24)}d ago`;
}
