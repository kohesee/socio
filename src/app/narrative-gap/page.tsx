/**
 * State vs Grassroots — the platform's central comparison.
 *
 * Which words does the institution use that the public does not, and which does
 * the public use that the institution has not taken up? Plus the crossings:
 * terms observed moving from one register to the other.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, SampleSize } from "@/components/ui/EmptyState";
import { NarrativeGapChart } from "@/components/charts/NarrativeGapChart";
import { Sparkline } from "@/components/charts/primitives";
import { getAdoptedTerms, getAnalyticsSeries, getLexicon, getNarrativeGap } from "@/lib/queries";

export const metadata = { title: "State vs Grassroots" };
export const dynamic = "force-dynamic";

const METRICS = {
  NARRATIVE_GAP: "narrative_gap_score",
  SENTIMENT_STATE: "sentiment_state",
  SENTIMENT_GRASSROOTS: "sentiment_grassroots",
  DIVERSITY_STATE: "lexical_diversity_state",
  DIVERSITY_GRASSROOTS: "lexical_diversity_grassroots",
} as const;

export default async function NarrativeGapPage() {
  const [gap, lexicon, adopted, series] = await Promise.all([
    getNarrativeGap({ days: 30, minOccurrences: 4, limit: 150 }),
    getLexicon(40),
    getAdoptedTerms(20),
    getAnalyticsSeries(Object.values(METRICS), 30),
  ]);

  const gapSeries = series.get(METRICS.NARRATIVE_GAP) ?? [];
  const latestGap = gapSeries.at(-1);

  const institutional = gap.filter((r) => r.gap > 0).slice(0, 18);
  const public_ = gap.filter((r) => r.gap < 0).slice(0, 18);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-6">
        <h1 className="text-[22px] font-semibold tracking-tight">State vs Grassroots</h1>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          How official communication and public discourse distribute their
          vocabulary differently, over the last 30 days. Register is assigned
          from the <em>source</em> a document came from, never inferred from what
          it says — inferring it would presuppose the answer.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Headline */}
        <Card span={4} className="lg:col-span-4">
          <CardHeader title="Narrative gap" hint="Jensen-Shannon divergence, in bits" />
          <CardBody>
            {latestGap ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span className="tabular text-[34px] font-semibold leading-none" style={{ color: "var(--accent)" }}>
                    {latestGap.metric_value.toFixed(3)}
                  </span>
                  <SampleSize n={latestGap.sample_size} />
                </div>
                <p className="mt-3 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Symmetric and bounded in [0,1], so the figure is interpretable
                  without reference to the corpus it came from. 0 would mean the
                  two registers use vocabulary identically; 1 would mean they
                  share no words at all.
                </p>
                {gapSeries.length > 1 ? (
                  <div className="mt-4">
                    <p className="eyebrow mb-1.5">Last {gapSeries.length} days</p>
                    <Sparkline
                      values={gapSeries.map((p) => p.metric_value)}
                      label="Narrative gap over time"
                      width={280}
                      height={44}
                    />
                  </div>
                ) : null}
              </>
            ) : (
              <EmptyState
                tone="insufficient"
                title="Not computed"
                detail="Requires both registers present on the same day."
              />
            )}
          </CardBody>
        </Card>

        {/* Register comparison metrics */}
        <Card span={8} className="lg:col-span-8">
          <CardHeader
            title="Register comparison"
            hint="Reported as two separate series, never as a difference — see the note below"
          />
          <CardBody>
            <div className="grid gap-5 sm:grid-cols-2">
              <MetricPair
                title="Mean sentiment"
                stateSeries={(series.get(METRICS.SENTIMENT_STATE) ?? []).map((p) => p.metric_value)}
                grassrootsSeries={(series.get(METRICS.SENTIMENT_GRASSROOTS) ?? []).map((p) => p.metric_value)}
                format={(v) => v.toFixed(3)}
              />
              <MetricPair
                title="Lexical diversity"
                stateSeries={(series.get(METRICS.DIVERSITY_STATE) ?? []).map((p) => p.metric_value)}
                grassrootsSeries={(series.get(METRICS.DIVERSITY_GRASSROOTS) ?? []).map((p) => p.metric_value)}
                format={(v) => v.toFixed(3)}
              />
            </div>
            <p className="mt-4 text-[11.5px] leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
              Sentiment is shown per register and deliberately never subtracted.
              Official communication is <em>written</em> to sound positive, so
              state text reliably scores higher than public text about the
              identical event. That gap is a property of the register&rsquo;s
              conventions, not of anyone&rsquo;s feelings, and a single
              &ldquo;sentiment difference&rdquo; number would present it as the
              latter.
            </p>
          </CardBody>
        </Card>

        {/* Scatter */}
        <Card span={12} className="lg:col-span-12">
          <CardHeader
            title="Vocabulary by register"
            hint="Each point is a term. Distance below the diagonal is institutional vocabulary; above it, public vocabulary."
          />
          <CardBody>
            {gap.length > 0 ? (
              <NarrativeGapChart rows={gap} />
            ) : (
              <EmptyState
                tone="insufficient"
                title="No comparable terms"
                detail="Both registers must have contributed documents in the last 30 days, with terms occurring at least 4 times."
              />
            )}
          </CardBody>
        </Card>

        {/* Term lists */}
        <Card span={6} className="lg:col-span-6">
          <CardHeader
            title="Institutional vocabulary"
            hint="Used disproportionately by official sources"
          />
          <CardBody flush>
            {institutional.length > 0 ? (
              <TermTable rows={institutional} orientation="state" />
            ) : (
              <EmptyState title="None identified" />
            )}
          </CardBody>
        </Card>

        <Card span={6} className="lg:col-span-6">
          <CardHeader title="Public vocabulary" hint="Used disproportionately by grassroots sources" />
          <CardBody flush>
            {public_.length > 0 ? (
              <TermTable rows={public_} orientation="grassroots" />
            ) : (
              <EmptyState title="None identified" />
            )}
          </CardBody>
        </Card>

        {/* Crossings */}
        <Card span={6} className="lg:col-span-6">
          <CardHeader
            title="Crossings into official language"
            hint="Public coinages the institution later took up"
          />
          <CardBody flush>
            {adopted.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th>First seen in public</th>
                    <th>Appeared in official</th>
                    <th className="text-right">Lag</th>
                  </tr>
                </thead>
                <tbody>
                  {adopted.map((term) => {
                    const lag = Math.round(
                      (new Date(term.adopted_by_state_on!).getTime() -
                        new Date(term.first_detected_date).getTime()) /
                        86_400_000,
                    );
                    return (
                      <tr key={term.lexicon_id}>
                        <td className="font-medium">{term.term}</td>
                        <td className="tabular text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                          {term.first_detected_date}
                        </td>
                        <td className="tabular text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                          {term.adopted_by_state_on}
                        </td>
                        <td className="tabular text-right">
                          <Badge tone="accent">{lag}d</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <EmptyState
                title="No crossings recorded"
                detail="A term must be established as public vocabulary in one window and then appear in official communication at least 5 times in a later one."
              />
            )}
          </CardBody>
        </Card>

        {/* Lexicon */}
        <Card span={6} className="lg:col-span-6">
          <CardHeader
            title="Grassroots lexicon"
            hint="Ranked by distinctiveness weighted by volume"
          />
          <CardBody flush>
            {lexicon.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th className="text-right">Occurrences</th>
                    <th className="text-right">Score</th>
                    <th>First seen</th>
                  </tr>
                </thead>
                <tbody>
                  {lexicon.map((term) => (
                    <tr key={term.lexicon_id}>
                      <td className="font-medium">
                        {term.term}
                        {term.adopted_by_state_on ? (
                          <Badge tone="accent" title={`Adopted into official language on ${term.adopted_by_state_on}`}>
                            crossed
                          </Badge>
                        ) : null}
                      </td>
                      <td className="tabular text-right">{term.occurrence_count.toLocaleString()}</td>
                      <td className="tabular text-right">{term.popularity_score.toFixed(1)}</td>
                      <td className="tabular text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                        {term.first_detected_date}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="Lexicon empty" detail="Run the pipeline's lexicon stage." />
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function MetricPair({
  title,
  stateSeries,
  grassrootsSeries,
  format,
}: {
  title: string;
  stateSeries: number[];
  grassrootsSeries: number[];
  format: (value: number) => string;
}) {
  const latestState = stateSeries.at(-1);
  const latestGrassroots = grassrootsSeries.at(-1);

  return (
    <div>
      <p className="eyebrow mb-2">{title}</p>
      <div className="flex flex-col gap-2.5">
        <SeriesRow
          label="State"
          color="var(--register-state)"
          values={stateSeries}
          latest={latestState}
          format={format}
        />
        <SeriesRow
          label="Grassroots"
          color="var(--register-grassroots)"
          values={grassrootsSeries}
          latest={latestGrassroots}
          format={format}
        />
      </div>
    </div>
  );
}

function SeriesRow({
  label,
  color,
  values,
  latest,
  format,
}: {
  label: string;
  color: string;
  values: number[];
  latest: number | undefined;
  format: (value: number) => string;
}) {
  return (
    <div className="flex items-center gap-3">
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-sm"
        style={{ background: color }}
        aria-hidden
      />
      <span className="w-[74px] shrink-0 text-[12px]" style={{ color: "var(--text-secondary)" }}>
        {label}
      </span>
      <span className="tabular w-[52px] shrink-0 text-[13px] font-semibold">
        {latest !== undefined ? format(latest) : "—"}
      </span>
      {values.length > 1 ? (
        <Sparkline values={values} label={`${label} ${values.length} points`} color={color} width={110} height={22} />
      ) : null}
    </div>
  );
}

function TermTable({
  rows,
  orientation,
}: {
  rows: Array<{ term: string; state_weight: number; grassroots_weight: number; gap: number; state_count: number; grassroots_count: number }>;
  orientation: "state" | "grassroots";
}) {
  const color = orientation === "state" ? "var(--register-state)" : "var(--register-grassroots)";
  const maxGap = Math.max(...rows.map((r) => Math.abs(r.gap)), 0.001);

  return (
    <table className="data">
      <thead>
        <tr>
          <th>Term</th>
          <th className="text-right">State ‰</th>
          <th className="text-right">Public ‰</th>
          <th>Gap</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.term}>
            <td className="font-medium">{row.term}</td>
            <td className="tabular text-right text-[12px]" title={`${row.state_count} occurrences`}>
              {row.state_weight.toFixed(2)}
            </td>
            <td className="tabular text-right text-[12px]" title={`${row.grassroots_count} occurrences`}>
              {row.grassroots_weight.toFixed(2)}
            </td>
            <td className="w-[90px]">
              <div
                className="h-1.5 overflow-hidden rounded-full"
                style={{ background: "var(--surface-sunken)" }}
                aria-hidden
              >
                <div
                  className="h-full rounded-full"
                  style={{ width: `${(Math.abs(row.gap) / maxGap) * 100}%`, background: color }}
                />
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
