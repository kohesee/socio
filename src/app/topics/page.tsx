/**
 * Topic Evolution.
 *
 * Every discovered topic, its trajectory, and — the part that makes this a
 * digital-ethnography instrument rather than a generic topic browser — which
 * register is doing the talking about it.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { TopicRiver } from "@/components/charts/TopicRiver";
import { Sparkline } from "@/components/charts/primitives";
import { getTopicEvolution } from "@/lib/queries";
import { PageExplainer, Term } from "@/components/ui/Explainer";
import type { TopicEvolutionRow } from "@/lib/db/types";

export const metadata = { title: "Topic Evolution" };
export const dynamic = "force-dynamic";

export default async function TopicsPage() {
  const rows = await getTopicEvolution(600);

  // Fold the per-window rows into one entry per topic.
  const byTopic = new Map<
    string,
    {
      name: string;
      terms: Array<{ term: string; weight: number }>;
      coherence: number | null;
      windows: TopicEvolutionRow[];
    }
  >();

  for (const row of rows) {
    const entry = byTopic.get(row.topic_id);
    if (entry) {
      entry.windows.push(row);
    } else {
      byTopic.set(row.topic_id, {
        name: row.topic_name,
        terms: row.top_terms ?? [],
        coherence: row.coherence,
        windows: [row],
      });
    }
  }

  const topics = [...byTopic.entries()]
    .map(([id, entry]) => {
      const windows = [...entry.windows].sort((a, b) => a.time_period.localeCompare(b.time_period));
      const latest = windows[windows.length - 1];
      const total = windows.reduce((sum, w) => sum + w.frequency, 0);

      const stateTotal = windows.reduce((sum, w) => sum + w.state_frequency, 0);
      const grassrootsTotal = windows.reduce((sum, w) => sum + w.grassroots_frequency, 0);
      const registerTotal = stateTotal + grassrootsTotal;

      return {
        id,
        name: entry.name,
        terms: entry.terms,
        coherence: entry.coherence,
        windows,
        total,
        latest,
        stateTotal,
        grassrootsTotal,
        // Where the topic sits between the registers, over its whole life
        // rather than just the last window — a single window is too noisy to
        // characterise a topic by.
        balance: registerTotal > 0 ? (stateTotal - grassrootsTotal) / registerTotal : 0,
      };
    })
    .sort((a, b) => b.total - a.total);

  const periods = [...new Set(rows.map((r) => r.time_period))].sort();

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">Topic Evolution</h1>
      </header>

      <PageExplainer
        question={<>What subjects is the corpus discussing, and how is that changing over time?</>}
        method={
          <>
            Every document is read by a multilingual{" "}
            <Term definition="multilingual-e5-large: a transformer that turns a document into a 1,024-number vector, placing documents about the same subject near each other even when they share no words.">
              language model
            </Term>{" "}
            and each sliding window&rsquo;s documents are grouped into topics, with{" "}
            <strong>the writing style of each register removed first</strong>, so
            topics come out as subjects rather than as speakers. Each topic starts
            from where it was last window, so one keeps its history. Its label is
            the words most typical of its documents compared with others from the
            same register.
          </>
        }
        readIt={
          <>
            Band thickness is how many documents a topic held in that window. The
            register balance bar shows who was doing the talking: left is the
            public, right is officials, centre is both equally.
          </>
        }
        caveat={
          <>
            Windows overlap — 7 days, stepping every 2 — so consecutive points
            share most of their documents and the curves are smoother than
            independent samples would be. Coherence below zero means a topic&rsquo;s
            words rarely co-occur; treat those as artefacts.
          </>
        }
      />

      {rows.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              tone="insufficient"
              title="No topics modelled"
              detail="The topic model needs at least 20 analysed documents in a complete weekly window. Run `npm run worker -- --bootstrap`."
            />
          </CardBody>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          <Card>
            <CardHeader
              title="Volume by topic"
              hint={`${topics.length} topics across ${periods.length} weekly windows, ${periods[0]} to ${periods[periods.length - 1]}`}
            />
            <CardBody>
              <TopicRiver rows={rows} height={300} maxTopics={9} />
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Topics"
              hint="Ordered by total volume. Register balance shows who is doing the talking."
            />
            <CardBody flush>
              <table className="data">
                <thead>
                  <tr>
                    <th>Topic</th>
                    <th>Leading terms</th>
                    <th className="text-right">Documents</th>
                    <th>Trend</th>
                    <th>Register balance</th>
                    <th className="text-right">Coherence</th>
                  </tr>
                </thead>
                <tbody>
                  {topics.map((topic) => (
                    <tr key={topic.id}>
                      <td className="max-w-[180px]">
                        <span className="font-medium">{topic.name}</span>
                        {topic.latest.growth_rate >= 1 ? (
                          <div className="mt-1">
                            <Badge tone="warning" title="More than doubled against the previous window.">
                              +{Math.round(topic.latest.growth_rate * 100)}%
                            </Badge>
                          </div>
                        ) : null}
                      </td>
                      <td className="max-w-[260px] text-xs" style={{ color: "var(--text-tertiary)" }}>
                        {topic.terms.slice(0, 6).map((t) => t.term).join(", ") || "—"}
                      </td>
                      <td className="tabular text-right">{topic.total.toLocaleString()}</td>
                      <td>
                        <Sparkline
                          values={topic.windows.map((w) => w.frequency)}
                          label={`${topic.name} volume over ${topic.windows.length} windows`}
                          width={90}
                          height={24}
                        />
                      </td>
                      <td className="w-[180px]">
                        <RegisterBalanceBar
                          balance={topic.balance}
                          state={topic.stateTotal}
                          grassroots={topic.grassrootsTotal}
                        />
                      </td>
                      <td
                        className="tabular text-right"
                        style={{
                          color:
                            topic.coherence !== null && topic.coherence < 0
                              ? "var(--status-warning)"
                              : "var(--text-secondary)",
                        }}
                        title={
                          topic.coherence !== null && topic.coherence < 0
                            ? "Negative NPMI: the topic's leading words rarely co-occur, so this cluster may be a statistical artefact rather than a theme."
                            : "NPMI coherence. Higher means the topic's words genuinely appear together in documents."
                        }
                      >
                        {topic.coherence !== null ? topic.coherence.toFixed(3) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}

/**
 * A diverging bar placing a topic between the two registers.
 *
 * Centred at parity with the bar extending left or right, so "who talks about
 * this" is readable as direction and magnitude at a glance — which a pair of
 * percentages is not.
 */
function RegisterBalanceBar({
  balance,
  state,
  grassroots,
}: {
  balance: number;
  state: number;
  grassroots: number;
}) {
  const magnitude = Math.min(Math.abs(balance), 1) * 50;
  const isState = balance > 0;

  return (
    <div>
      <div
        className="relative h-2 w-full overflow-hidden rounded-full"
        style={{ background: "var(--surface-sunken)" }}
        title={`${state} state documents, ${grassroots} grassroots documents`}
      >
        <div
          className="absolute top-0 h-full"
          style={{
            left: isState ? "50%" : `${50 - magnitude}%`,
            width: `${magnitude}%`,
            background: isState ? "var(--register-state)" : "var(--register-grassroots)",
          }}
        />
        <div
          className="absolute top-0 h-full w-px"
          style={{ left: "50%", background: "var(--border-strong)" }}
          aria-hidden
        />
      </div>
      <p className="mt-1 text-2xs" style={{ color: "var(--text-tertiary)" }}>
        {Math.abs(balance) < 0.1
          ? "balanced"
          : isState
            ? `${Math.round(Math.abs(balance) * 100)}% toward official`
            : `${Math.round(Math.abs(balance) * 100)}% toward public`}
      </p>
    </div>
  );
}
