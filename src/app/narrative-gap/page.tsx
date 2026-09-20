/**
 * State vs Grassroots — the platform's central comparison.
 *
 * Restructured around one principle: a reader should be able to answer "what am
 * I looking at" from the page itself, without having read the methods document.
 *
 * The page now leads with the comparison that actually reads across a row — per
 * subject, how each side describes it — and demotes the global rankings to a
 * clearly-labelled secondary panel. The previous layout put two independent
 * ranked lists side by side under identical headers, which implied a pairing it
 * could not deliver.
 *
 * The scatter plot is gone. It was the right chart for a corpus where most terms
 * are used by both registers to differing degrees; on this one nearly every term
 * is exclusive to one side, so every point sat on an axis and the labels
 * collided into an unreadable smear. A chart that only works on data the
 * platform does not have is worse than no chart.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, SampleSize } from "@/components/ui/EmptyState";
import { PageExplainer, Term } from "@/components/ui/Explainer";
import {
  GlobalVocabularyList,
  IndependentRankingsNotice,
  RegisterComparison,
} from "@/components/RegisterComparison";
import { Sparkline } from "@/components/charts/primitives";
import {
  getAdoptedTerms,
  getAnalyticsSeries,
  getLexicon,
  getNarrativeGap,
  getRegisterComparison,
} from "@/lib/queries";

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
  const [comparison, gap, lexicon, adopted, series] = await Promise.all([
    getRegisterComparison(12),
    getNarrativeGap({ days: 30, minOccurrences: 4, limit: 150 }),
    getLexicon(40),
    getAdoptedTerms(20),
    getAnalyticsSeries(Object.values(METRICS), 30),
  ]);

  const gapSeries = series.get(METRICS.NARRATIVE_GAP) ?? [];
  const latestGap = gapSeries.at(-1);

  const institutional = gap.filter((r) => r.gap > 0);
  const publicVocabulary = gap.filter((r) => r.gap < 0);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-4">
        <h1 className="text-[22px] font-semibold tracking-tight">State vs Grassroots</h1>
      </header>

      <PageExplainer
        question={
          <>
            When officials and the public discuss the <strong>same subject</strong>,
            do they use the same words — and if not, what does each side say instead?
          </>
        }
        method={
          <>
            Documents are grouped into subjects by the topic model. Within each
            subject, the vocabulary each register uses more than the other is
            ranked by{" "}
            <Term definition="Log-odds ratio with an informative Dirichlet prior: how much more one group uses a word than the other, divided by the uncertainty in that estimate. A z-score.">
              distinctiveness
            </Term>
            .
          </>
        }
        readIt={
          <>
            Each row states what the difference <strong>is</strong> on that
            subject, with the counts behind it. The words underneath are the
            evidence for the sentence, not a translation table. The single gap
            score is the whole-corpus version — 0 is identical vocabulary, 1 is
            nothing shared.
          </>
        }
        caveat={
          <>
            Sentiment is shown per register and never subtracted. Official
            communication is written to sound positive, so state text reliably
            outscores public text about the identical event — that difference is a
            property of bureaucratic prose, not of how anyone feels.
          </>
        }
      />

      {/* ── The comparison that reads across ────────────────────────────── */}
      <Card className="mb-4">
        <CardHeader
          title="What each side is actually saying"
          hint="One subject per row, widest vocabulary gap first. The sentence is the finding; the words below it are the evidence."
          action={<Badge tone="accent">{comparison.length} subjects</Badge>}
        />
        <CardBody flush>
          <RegisterComparison topics={comparison} />
        </CardBody>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Headline metric */}
        <Card span={4} className="lg:col-span-4">
          <CardHeader title="Narrative gap" hint="One number for the whole corpus" />
          <CardBody>
            {latestGap ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span
                    className="tabular text-[34px] font-semibold leading-none"
                    style={{ color: "var(--accent)" }}
                  >
                    {latestGap.metric_value.toFixed(3)}
                  </span>
                  <SampleSize n={latestGap.sample_size} />
                </div>

                <div
                  className="mt-3 h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--surface-sunken)" }}
                  aria-hidden
                >
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${latestGap.metric_value * 100}%`, background: "var(--accent)" }}
                  />
                </div>
                <div
                  className="mt-1 flex justify-between text-[10.5px]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  <span>0 · identical vocabulary</span>
                  <span>1 · nothing shared</span>
                </div>

                <p className="mt-3 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  <Term definition="Jensen-Shannon divergence: a symmetric, bounded measure of how different two probability distributions are. Unlike KL divergence it is finite even when one side never uses a word the other does.">
                    Jensen-Shannon divergence
                  </Term>{" "}
                  between the two registers&rsquo; word distributions, over unigrams.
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
                detail="Requires both registers to have published on the same day."
              />
            )}
          </CardBody>
        </Card>

        {/* Register metrics */}
        <Card span={8} className="lg:col-span-8">
          <CardHeader
            title="Register characteristics"
            hint="Two separate series — see the caveat above on why they are never differenced"
          />
          <CardBody>
            <div className="grid gap-5 sm:grid-cols-2">
              <MetricPair
                title="Mean sentiment"
                explanation="How positive the wording is. Not how anyone feels."
                stateSeries={(series.get(METRICS.SENTIMENT_STATE) ?? []).map((p) => p.metric_value)}
                grassrootsSeries={(series.get(METRICS.SENTIMENT_GRASSROOTS) ?? []).map((p) => p.metric_value)}
              />
              <MetricPair
                title="Lexical diversity"
                explanation="Distinct words per 200. Higher means a wider vocabulary."
                stateSeries={(series.get(METRICS.DIVERSITY_STATE) ?? []).map((p) => p.metric_value)}
                grassrootsSeries={(series.get(METRICS.DIVERSITY_GRASSROOTS) ?? []).map((p) => p.metric_value)}
              />
            </div>
          </CardBody>
        </Card>

        {/* Crossings */}
        <Card span={6} className="lg:col-span-6">
          <CardHeader
            title="Words that crossed over"
            hint="Coined by the public, later taken up in official communication"
          />
          <CardBody flush>
            {adopted.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th>First used publicly</th>
                    <th>First used officially</th>
                    <th className="text-right">Took</th>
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
                          <Badge tone="accent">{lag} days</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <EmptyState
                title="No crossings recorded"
                detail="A term must be established as public vocabulary in one window and then appear in official communication at least five times in a later one."
              />
            )}
          </CardBody>
        </Card>

        {/* Lexicon */}
        <Card span={6} className="lg:col-span-6">
          <CardHeader
            title="Emerging public vocabulary"
            hint="Words the public uses that official communication does not"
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
                  {lexicon.slice(0, 14).map((term) => (
                    <tr key={term.lexicon_id}>
                      <td className="font-medium">
                        {term.term}
                        {term.adopted_by_state_on ? (
                          <Badge tone="accent" title={`Taken up officially on ${term.adopted_by_state_on}`}>
                            crossed over
                          </Badge>
                        ) : null}
                      </td>
                      <td className="tabular text-right">{term.occurrence_count.toLocaleString()}</td>
                      <td
                        className="tabular text-right"
                        title="Distinctiveness multiplied by log volume — a term needs both to rank."
                      >
                        {term.popularity_score.toFixed(1)}
                      </td>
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

        {/* Global rankings, explicitly labelled as independent */}
        <Card span={12} className="lg:col-span-12">
          <CardHeader
            title="Overall vocabulary preference"
            hint="A coarser view: which words each side favours across the whole corpus, ignoring subject"
          />
          <CardBody flush>
            <IndependentRankingsNotice />
            {institutional.length > 0 || publicVocabulary.length > 0 ? (
              <div
                className="grid gap-px sm:grid-cols-2"
                style={{ background: "var(--border-subtle)" }}
              >
                <div style={{ background: "var(--surface-raised)" }}>
                  <GlobalVocabularyList
                    title="Officials use these more"
                    subtitle="Ranked by how much more, per thousand words"
                    rows={institutional}
                    orientation="state"
                  />
                </div>
                <div style={{ background: "var(--surface-raised)" }}>
                  <GlobalVocabularyList
                    title="The public uses these more"
                    subtitle="Ranked independently of the list beside it"
                    rows={publicVocabulary}
                    orientation="grassroots"
                  />
                </div>
              </div>
            ) : (
              <EmptyState
                tone="insufficient"
                title="No comparable terms"
                detail="Both registers must have contributed documents in the last 30 days."
              />
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function MetricPair({
  title,
  explanation,
  stateSeries,
  grassrootsSeries,
}: {
  title: string;
  explanation: string;
  stateSeries: number[];
  grassrootsSeries: number[];
}) {
  return (
    <div>
      <p className="eyebrow">{title}</p>
      <p className="mb-2 mt-0.5 text-[11px]" style={{ color: "var(--text-tertiary)" }}>
        {explanation}
      </p>
      <div className="flex flex-col gap-2.5">
        <SeriesRow label="Officials" color="var(--register-state)" values={stateSeries} />
        <SeriesRow label="The public" color="var(--register-grassroots)" values={grassrootsSeries} />
      </div>
    </div>
  );
}

function SeriesRow({
  label,
  color,
  values,
}: {
  label: string;
  color: string;
  values: number[];
}) {
  const latest = values.at(-1);

  return (
    <div className="flex items-center gap-3">
      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} aria-hidden />
      <span className="w-[74px] shrink-0 text-[12px]" style={{ color: "var(--text-secondary)" }}>
        {label}
      </span>
      <span className="tabular w-[52px] shrink-0 text-[13px] font-semibold">
        {latest !== undefined ? latest.toFixed(3) : "—"}
      </span>
      {values.length > 1 ? (
        <Sparkline
          values={values}
          label={`${label}, ${values.length} points`}
          color={color}
          width={110}
          height={22}
        />
      ) : null}
    </div>
  );
}
