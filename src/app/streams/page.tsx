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
import { ScrollFill } from "@/components/ui/ScrollFill";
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

  // Whether any stage has recorded its bus yet. Kafka is the only one; this
  // only decides between describing it and saying nothing has run.
  const driver = streams.find((row) => row.driver)?.driver ?? null;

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
            hint="Each stage claims work from the previous one through Apache Kafka, with at-least-once delivery"
          />
          <CardBody>
            <ol className="flex flex-wrap items-center gap-x-1 gap-y-2">
              {[
                { label: "Sources", note: simulated ? "synthetic replay" : "PIB · Reddit" },
                { label: "Collector", note: "normalise · dedupe" },
                { label: "Kafka", note: "consumer groups · offsets · DLQ" },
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
                  No stage has run yet. Start the worker and this will show the
                  live pipeline.
                </>
              ) : (
                <>
                  Running on <strong>Apache Kafka</strong>, as the specification
                  names. Offsets are committed only across a gap-free run of
                  acknowledged messages, so nothing is lost when a stage
                  crashes; a failure goes to a <code>.retry</code> topic with
                  an incremented attempt count and then to <code>.dlq</code>{" "}
                  rather than blocking its partition.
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
        {/* Stretches to the Sources table beside it; the log scrolls inside. */}
        <Card span={5} className="lg:col-span-5" fill>
          <CardHeader title="Pipeline activity" hint="Live stage log" />
          <CardBody flush fill>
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
        {/* Scrolls inside the card: twenty alerts were 3,500px tall and
            stretched Stage performance beside them to match. */}
        <Card span={7} className="lg:col-span-7" fill>
          <CardHeader
            title="Alerts"
            hint="Raised automatically when a threshold is crossed; acknowledgement is a researcher action and is audited"
          />
          <CardBody flush fill>
            <ScrollFill aria-label="Alerts">
              <AlertList alerts={alerts} />
            </ScrollFill>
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
