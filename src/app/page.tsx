/**
 * Dashboard.
 *
 * Follows the mockup's composition — KPI strip, architecture, network graph,
 * topic evolution, semantic shift, ethical controls, hypothesis engine — with
 * every panel reading real data. Where the mockup showed an illustrative
 * constant, this shows the figure and the sample it came from, or an explicit
 * statement that there was not enough evidence to compute one.
 */

import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { KpiCard } from "@/components/ui/KpiCard";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, SampleSize } from "@/components/ui/EmptyState";
import { KnowledgeGraph } from "@/components/charts/KnowledgeGraph";
import { TopicRiver } from "@/components/charts/TopicRiver";
import { Sparkline } from "@/components/charts/primitives";
import { LiveConsole } from "@/components/LiveConsole";
import { ScrollFill } from "@/components/ui/ScrollFill";
import { HypothesisPanel } from "@/components/HypothesisPanel";
import {
  getAdoptedTerms,
  getAlerts,
  getAnalyticsSeries,
  getDashboardKpi,
  getHypotheses,
  getKnowledgeGraph,
  getLiveStream,
  getSemanticDrift,
  getTopicEvolution,
} from "@/lib/queries";
import { isSimulationMode } from "@/lib/auth";
import type { DashboardKpi } from "@/lib/db/types";
import { PageExplainer } from "@/components/ui/Explainer";

export const metadata = { title: "Dashboard" };

// The pipeline writes continuously; a cached dashboard would show a corpus size
// that disagrees with the live console directly beneath it.
export const dynamic = "force-dynamic";

const METRICS = {
  NARRATIVE_GAP: "narrative_gap_score",
  SENTIMENT_STATE: "sentiment_state",
  SENTIMENT_GRASSROOTS: "sentiment_grassroots",
  CORPUS_VOLUME: "corpus_volume",
} as const;

export default async function DashboardPage() {
  const [kpi, topics, drift, graph, streams, alerts, adopted, series, hypotheses] =
    await Promise.all([
      getDashboardKpi(),
      getTopicEvolution(),
      getSemanticDrift(8),
      getKnowledgeGraph(200),
      getLiveStream(14),
      getAlerts(6, true),
      getAdoptedTerms(6),
      getAnalyticsSeries(Object.values(METRICS), 30),
      getHypotheses(),
    ]);

  const simulated = await isSimulationMode();

  const churn = describeTopicChurn(kpi);

  const volume = series.get(METRICS.CORPUS_VOLUME) ?? [];
  const narrativeGap = series.get(METRICS.NARRATIVE_GAP) ?? [];
  const latestGap = narrativeGap.at(-1);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-5">
        {/* Titled "Dashboard", not "Live Digital Ethnography".
            The header two inches above already carries the product name, and
            repeating it here spent the largest type on the page restating
            something the reader has just read. A page title should say which
            page this is. */}
        <h1 className="text-xl font-semibold tracking-tight">Dashboard</h1>
        <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          Every measurement the platform currently supports, with the evidence
          behind each one a click away.
        </p>
        {simulated ? (
          <p
            className="mt-3 rounded-md px-3 py-2 text-sm leading-relaxed"
            style={{ background: "var(--status-warning-subtle)", color: "var(--status-warning)" }}
          >
            <strong>Simulated corpus.</strong> The active sources are the bundled
            synthetic dataset, a regression fixture with planted findings. Every
            figure below is real output of the real analytical code — over invented
            text. Run <code>npm run sources -- real</code> to observe PIB and Reddit.
          </p>
        ) : null}
      </header>

      <PageExplainer
        question={
          <>
            Do officials and the public describe the same events in the same
            words &mdash; and when they diverge, which side moves first?
          </>
        }
        method={
          <>
            Public political discourse is collected continuously, grouped into
            subjects, and compared register against register. A document counts as
            official or public because of <strong>where it came from</strong>,
            never because of how it reads.
          </>
        }
        readIt={
          <>
            Start with <strong>State vs Grassroots</strong> for the central
            comparison. <strong>Semantic Drift</strong> shows words changing
            meaning; <strong>Topic Evolution</strong> shows what is being
            discussed. Every figure carries the number of documents behind it.
          </>
        }
      />

      {/* ── Pipeline health ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <KpiCard
          label="Live sources"
          value={kpi?.live_sources ?? 0}
          context="Digital communities under observation"
        />
        <KpiCard
          label="Corpus"
          value={kpi?.corpus_size ?? 0}
          context={
            kpi && kpi.pending_documents > 0
              ? `${kpi.pending_documents.toLocaleString()} awaiting analysis`
              : "All documents analysed"
          }
          trend={
            volume.length > 1
              ? { values: volume.map((p) => p.metric_value), label: "Daily corpus volume" }
              : undefined
          }
        />
        <KpiCard
          label="Active topics"
          value={kpi?.active_topics ?? 0}
          // "Subjects the model is currently tracking" was a number a reader
          // could do nothing with — 47 or 74, the next action is the same.
          // Churn can be acted on: when the model replaces much of its topic
          // set between windows it has refitted rather than tracked, and
          // everything comparing one window to the next is comparing different
          // things. That is a reason to distrust the timeline, so it is said
          // here rather than left for the reader to infer.
          tone={churn.unstable ? "warning" : "accent"}
          context={churn.note}
        />
        <KpiCard
          label="Words shifting"
          value={kpi?.lexicon_shifts_latest ?? 0}
          context={
            kpi?.lexicon_shifts_window
              ? `Detected in the window ending ${kpi.lexicon_shifts_window}`
              : "No comparison window has produced a detection yet"
          }
        />
        <KpiCard
          label="Open alerts"
          value={kpi?.open_alerts ?? 0}
          context="Awaiting researcher acknowledgement"
          tone={kpi && kpi.open_alerts > 0 ? "warning" : "neutral"}
        />
      </div>

      {/* ── Main grid ──────────────────────────────────────────────────── */}
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Topic evolution */}
        <Card span={8} className="lg:col-span-8">
          <CardHeader
            title="Topic evolution"
            hint="Document volume per topic, by weekly window"
            action={
              <Link href="/topics" className="text-sm font-medium">
                Detail →
              </Link>
            }
          />
          <CardBody>
            {topics.length > 0 ? (
              <TopicRiver rows={topics} />
            ) : (
              <EmptyState
                tone="insufficient"
                title="No topic timeline yet"
                detail="The topic model needs at least 20 analysed documents in a complete weekly window. Run the pipeline with `npm run worker -- --bootstrap`."
              />
            )}
          </CardBody>
        </Card>

        {/* Narrative gap summary */}
        <Card span={4} className="lg:col-span-4">
          <CardHeader
            title="Narrative gap"
            hint="Divergence between official and public vocabulary"
            action={
              <Link href="/narrative-gap" className="text-sm font-medium">
                Detail →
              </Link>
            }
          />
          <CardBody>
            {latestGap ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span
                    className="tabular text-3xl font-semibold leading-none"
                    style={{ color: "var(--accent)" }}
                  >
                    {latestGap.metric_value.toFixed(3)}
                  </span>
                  <span className="text-sm" style={{ color: "var(--text-tertiary)" }}>
                    JS divergence
                  </span>
                </div>
                <p className="mt-1.5">
                  <SampleSize n={latestGap.sample_size} />
                </p>
                <p className="mt-3 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Jensen-Shannon divergence between the two registers&rsquo; term
                  distributions, in bits. 0 means they use vocabulary
                  identically; 1 means they share none.
                </p>
                {narrativeGap.length > 1 ? (
                  <div className="mt-3">
                    <p className="eyebrow mb-1">Last {narrativeGap.length} days</p>
                    <Sparkline
                      values={narrativeGap.map((p) => p.metric_value)}
                      label="Narrative gap over time"
                      width={260}
                      height={40}
                    />
                  </div>
                ) : null}
              </>
            ) : (
              <EmptyState
                tone="insufficient"
                title="Not computed"
                detail="The narrative gap needs both registers present on the same day. A window with no official communication would make every public word look distinctive."
              />
            )}
          </CardBody>
        </Card>

        {/* Knowledge graph */}
        <Card span={8} className="lg:col-span-8">
          <CardHeader
            title="Cultural knowledge graph"
            hint="Concepts extracted from the corpus, positioned by co-occurrence and coloured by register"
          />
          <CardBody>
            {graph.length > 0 ? (
              <KnowledgeGraph edges={graph} />
            ) : (
              <EmptyState
                title="No concepts extracted yet"
                detail="Entities are extracted during the NLP stage. Run the pipeline to populate the graph."
              />
            )}
          </CardBody>
        </Card>

        {/* Live console */}
        {/* The one card that should stretch: the grid makes it as tall as the
            topic river beside it, and a scrolling log is the one panel where
            the extra height is useful rather than empty. */}
        <Card span={4} className="lg:col-span-4" fill>
          <CardHeader
            title="Pipeline activity"
            hint="Most recent stage executions"
            action={
              <Link href="/streams" className="text-sm font-medium">
                Detail →
              </Link>
            }
          />
          <CardBody flush fill>
            {streams.length > 0 ? (
              <LiveConsole initialRows={streams} />
            ) : (
              <EmptyState title="No pipeline runs recorded" detail="Start the worker with `npm run worker`." />
            )}
          </CardBody>
        </Card>

        {/* Semantic drift */}
        <Card span={7} className="lg:col-span-7">
          <CardHeader
            title="Semantic shift detection"
            hint="Terms whose surrounding vocabulary changed between windows"
            action={
              <Link href="/drift" className="text-sm font-medium">
                Detail →
              </Link>
            }
          />
          <CardBody flush>
            {drift.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th>Appeared with</th>
                    <th>Now appears with</th>
                    <th className="text-right" title="Movement beyond the term's own noise floor">Beyond noise</th>
                  </tr>
                </thead>
                <tbody>
                  {drift.map((row) => (
                    <tr key={row.shift_id}>
                      <td>
                        <span className="font-semibold">{row.term}</span>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          {row.is_validated ? (
                            <Badge tone="success">Validated</Badge>
                          ) : (
                            <Badge tone="neutral" title="No researcher has reviewed the underlying documents yet.">
                              Provisional
                            </Badge>
                          )}
                          {row.evidence_strength === "low" ? (
                            <Badge tone="warning" title="Fewer than 30 combined occurrences.">
                              Low evidence
                            </Badge>
                          ) : null}
                        </div>
                      </td>
                      <td className="text-sm" style={{ color: "var(--text-tertiary)" }}>
                        {stripPrefix(row.original_context)}
                      </td>
                      <td className="text-sm" style={{ color: "var(--text-secondary)" }}>
                        {stripPrefix(row.new_context)}
                      </td>
                      <td className="tabular text-right font-semibold">
                        {row.excess_score !== null
                          ? `+${row.excess_score.toFixed(3)}`
                          : row.shift_score.toFixed(3)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState
                tone="insufficient"
                title="No drift detected"
                detail="Detection needs two consecutive complete windows with at least 40 documents each and enough shared vocabulary to align their embedding spaces."
              />
            )}
          </CardBody>
        </Card>

        {/* Lexicon crossings + alerts */}
        <Card span={5} className="lg:col-span-5">
          <CardHeader
            title="Crossed into official language"
            hint="Public coinages later taken up by the state"
          />
          <CardBody flush>
            {adopted.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th>Coined</th>
                    <th>Adopted</th>
                    <th className="text-right">Lag</th>
                  </tr>
                </thead>
                <tbody>
                  {adopted.map((term) => {
                    const lagDays = Math.round(
                      (new Date(term.adopted_by_state_on!).getTime() -
                        new Date(term.first_detected_date).getTime()) /
                        86_400_000,
                    );
                    return (
                      <tr key={term.lexicon_id}>
                        <td className="font-medium">{term.term}</td>
                        <td className="tabular text-sm" style={{ color: "var(--text-tertiary)" }}>
                          {term.first_detected_date}
                        </td>
                        <td className="tabular text-sm" style={{ color: "var(--text-tertiary)" }}>
                          {term.adopted_by_state_on}
                        </td>
                        <td className="tabular text-right">
                          <Badge tone="accent">{lagDays}d</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <EmptyState
                title="No crossings recorded"
                detail="A term must be established as public vocabulary in one window and then appear in official communication in a later one."
              />
            )}
          </CardBody>
        </Card>

        {/* Alerts: scrolls inside the card, so a long list matches Ethical
            controls beside it instead of stretching it. */}
        <Card span={5} className="lg:col-span-5" fill>
          <CardHeader title="Open alerts" hint="Events awaiting a researcher's attention" />
          <CardBody flush fill>
            {alerts.length > 0 ? (
              <ScrollFill aria-label="Open alerts">
              <ul>
                {alerts.map((alert) => (
                  <li
                    key={alert.alert_id}
                    className="border-b px-4 py-3 last:border-b-0"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-md font-medium">{alert.title}</p>
                      <Badge
                        tone={
                          alert.severity === "critical" || alert.severity === "high"
                            ? "danger"
                            : alert.severity === "medium"
                              ? "warning"
                              : "info"
                        }
                      >
                        {alert.severity}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                      {alert.description}
                    </p>
                  </li>
                ))}
              </ul>
              </ScrollFill>
            ) : (
              <EmptyState title="Nothing outstanding" detail="No unacknowledged alerts." />
            )}
          </CardBody>
        </Card>

        {/* Ethical controls */}
        <Card span={7} className="lg:col-span-7">
          <CardHeader
            title="Ethical controls"
            hint="Constraints enforced in code, not policy documents"
          />
          <CardBody>
            <ul className="grid gap-3 sm:grid-cols-2">
              <ControlItem
                title="Context preservation"
                detail="Every derived claim links back to the verbatim document it came from. Source URLs are stored with the text."
              />
              <ControlItem
                title="Human validation"
                detail="Semantic shifts are provisional until a researcher reads the evidence and signs off. The platform never asserts a meaning change on its own authority."
              />
              <ControlItem
                title="Provenance tracking"
                detail="Every analytical row names the model version that produced it, and every researcher action is recorded in the audit log."
              />
              <ControlItem
                title="No automated political judgement"
                detail="Register is assigned structurally, from the source, never inferred from what a text says. Graph edges from co-occurrence are labelled 'related to' and never 'supports' or 'opposes'."
              />
              <ControlItem
                title="No person-level profiling"
                detail="@-handles are dropped at tokenisation and no PERSON entities are extracted. Institutions are tracked; the individuals in them are not."
              />
              <ControlItem
                title="Sample sizes carried everywhere"
                detail="No aggregate is displayed without the number of documents behind it, so a figure cannot imply more confidence than the data supports."
              />
            </ul>
          </CardBody>
        </Card>

        {/* Hypothesis engine */}
        <Card span={5} className="lg:col-span-5">
          <CardHeader
            title="Research hypothesis engine"
            hint="Falsifiable claims tested against the platform's own metric series"
          />
          <CardBody flush>
            <HypothesisPanel hypotheses={hypotheses} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function ControlItem({ title, detail }: { title: string; detail: string }) {
  return (
    <li className="flex gap-2.5">
      <span
        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-2xs font-bold"
        style={{ background: "var(--status-success-subtle)", color: "var(--status-success)" }}
        aria-hidden
      >
        ✓
      </span>
      <div>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
          {detail}
        </p>
      </div>
    </li>
  );
}

/**
 * The named subject from a stored sense string, dropping the collocates.
 *
 * The dashboard's drift panel is a summary — it shows where a word moved, and
 * the Semantic Drift page carries the collocate evidence behind it.
 */
function stripPrefix(text: string | null): string {
  if (!text) return "—";
  const separator = text.indexOf(" · ");
  return separator === -1 ? text : text.slice(0, separator);
}

/**
 * Turn the topic count into something a reader can act on.
 *
 * A bare "Active topics: 47" supports no decision — nothing a researcher does
 * changes whether it reads 47 or 74. Churn does support one. A dynamic topic
 * model that replaces a large share of its topic set between windows has
 * refitted rather than tracked, and when that happens every cross-window
 * comparison on this dashboard — the evolution river, semantic drift, the
 * register contrast — is comparing subjects that are not the same subjects.
 *
 * A fifth of the topic set turning over in one window is the threshold for
 * saying so. It is a judgement, not a derived constant, and it is set where a
 * reader would want the warning rather than where it fires least often.
 */
function describeTopicChurn(kpi: DashboardKpi | null): { unstable: boolean; note: string } {
  if (!kpi || kpi.active_topics === 0) {
    return { unstable: false, note: "Subjects the model is currently tracking" };
  }

  const born = kpi.topics_born_latest ?? 0;
  const retired = kpi.topics_retired_latest ?? 0;
  const changed = born + retired;

  if (changed === 0) {
    return {
      unstable: false,
      note: "Unchanged in the latest window — safe to compare across time",
    };
  }

  const share = changed / kpi.active_topics;
  const parts = [
    born > 0 ? `${born} new` : null,
    retired > 0 ? `${retired} retired` : null,
  ].filter(Boolean).join(", ");

  if (share >= 0.2) {
    return {
      unstable: true,
      note: `${parts} in the latest window — the topic set is shifting, so treat comparisons across this boundary with care`,
    };
  }

  return { unstable: false, note: `${parts} in the latest window — broadly stable` };
}
