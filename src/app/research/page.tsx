/**
 * Research — who moves whose meaning.
 *
 * The research study's most recent published run (pipeline/study.py, written
 * up in docs/RESEARCH.md): for the nouns both registers use, whether officials
 * and the public use them the same way, whether either side leads the other's
 * changes in usage, and what happens to the gap when the state takes a word up.
 *
 * Every word is shown with each side's most common usage and an example that
 * side actually wrote, so a reader can disagree with the gap by reading the
 * sentences — the same principle as the drift page's collocate columns.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { KpiCard } from "@/components/ui/KpiCard";
import { PageExplainer, Term } from "@/components/ui/Explainer";
import { getConvergenceStudy } from "@/lib/queries";
import type { ConvergenceStudyWord, StudyUsageType } from "@/lib/db/types";

export const metadata = { title: "Research" };
export const dynamic = "force-dynamic";

/** Largest gaps shown, and words used alike. */
const TOP = 12;
const ALIKE = 8;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatP(p: number): string {
  return p < 0.001 ? "< 0.001" : p.toFixed(2);
}

function typeLabel(type: StudyUsageType): string {
  if (type.source !== "keywords") return type.label;
  return type.keywords.length > 0 ? type.keywords.slice(0, 3).join(" · ") : "no distinctive context";
}

/** The usage type a register uses most for this word. */
function dominant(word: ConvergenceStudyWord, register: "state" | "grassroots"): StudyUsageType | null {
  const key = register === "state" ? "state_share" : "public_share";
  let best: StudyUsageType | null = null;
  for (const type of word.usage_types) {
    if ((type[key] ?? 0) > ((best?.[key] as number | undefined) ?? -1)) best = type;
  }
  return best;
}

/** An example this register wrote, when the run recorded who wrote which. */
function exampleFrom(type: StudyUsageType, register: "state" | "grassroots"): string | null {
  if (!type.example_registers) return null;
  const index = type.example_registers.indexOf(register);
  if (index === -1) return null;
  const text = type.examples[index].replace(/\s+/g, " ").trim();
  return text.length > 170 ? `${text.slice(0, 167)}…` : text;
}

function UsageCell({ word, register }: { word: ConvergenceStudyWord; register: "state" | "grassroots" }) {
  const type = dominant(word, register);
  if (!type) return <span style={{ color: "var(--text-tertiary)" }}>—</span>;
  const share = register === "state" ? type.state_share : type.public_share;
  const example = exampleFrom(type, register);
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-medium">{typeLabel(type)}</span>
        <span className="tabular text-xs" style={{ color: "var(--text-tertiary)" }}>
          {Math.round(share * 100)}% of uses
        </span>
        {type.source !== "keywords" ? (
          <Badge tone="info" title="Named by an LLM because the keywords were ambiguous">
            {type.source}
          </Badge>
        ) : type.ambiguous ? (
          <Badge tone="neutral" title="The keywords do not clearly distinguish this usage type from another">
            unclear
          </Badge>
        ) : null}
      </div>
      {example ? (
        <p className="mt-1 text-xs leading-snug" style={{ color: "var(--text-secondary)" }}>
          &ldquo;{example}&rdquo;
        </p>
      ) : null}
    </div>
  );
}

function GapBar({ value }: { value: number }) {
  // A gap of 0.9 bits is as large as real words get.
  const width = Math.max(2, Math.min(100, (value / 0.9) * 100));
  return (
    <div className="mt-1 h-1.5 w-20 rounded-full" style={{ background: "var(--surface-sunken)" }} aria-hidden>
      <div className="h-1.5 rounded-full" style={{ width: `${width}%`, background: "var(--accent)" }} />
    </div>
  );
}

function WordTable({ words }: { words: ConvergenceStudyWord[] }) {
  return (
    <table className="data">
      <thead>
        <tr>
          <th>Word</th>
          <th>Officials mostly use it for</th>
          <th>The public mostly uses it for</th>
          <th className="text-right" title="How differently the two registers spread their uses of the word across its usage types, beyond what sampling alone produces, in bits (0 = the same, 1 = no overlap)">
            Gap
          </th>
          <th className="text-right" title="Weeks, of those with enough occurrences on both sides, in which the gap was significant">
            Weeks
          </th>
        </tr>
      </thead>
      <tbody>
        {words.map((word) => (
          <tr key={word.term}>
            <td>
              <span className="text-md font-semibold">{word.term}</span>
              <div className="tabular text-xs" style={{ color: "var(--text-tertiary)" }}>
                {word.usage_type_count} usage types
              </div>
            </td>
            <td className="max-w-[340px]">
              <UsageCell word={word} register="state" />
            </td>
            <td className="max-w-[340px]">
              <UsageCell word={word} register="grassroots" />
            </td>
            <td className="tabular text-right">
              <span className="text-md font-semibold">{(word.gap_excess ?? 0).toFixed(2)}</span>
              <div className="flex justify-end">
                <GapBar value={word.gap_excess ?? 0} />
              </div>
            </td>
            <td className="tabular text-right">
              {word.weeks_significant} / {word.weeks}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function ResearchPage() {
  const study = await getConvergenceStudy();

  const explainer = (
    <PageExplainer
      question={
        <>
          When officials and the public use the same word, do they mean the same thing
          by it — and when their usage moves together, who moves first?
        </>
      }
      method={
        <>
          Every occurrence of a shared noun is read in its sentence by a multilingual{" "}
          <Term definition="multilingual-e5-large, which turns each occurrence of a word into a vector that depends on the words around it, so different uses of one word land in different places.">
            language model
          </Term>
          , with each register&rsquo;s writing style removed. A word&rsquo;s occurrences
          are grouped into <strong>usage types</strong>, and each side&rsquo;s mix of
          types is compared against a shuffled baseline.
        </>
      }
      readIt={
        <>
          The gap is how differently the two sides spread their uses of a word across
          its usage types, after subtracting what sampling alone produces: 0 is the
          same usage, 1 bit is none in common. The middle columns show each
          side&rsquo;s most common usage, with a sentence that side wrote.
        </>
      }
      caveat={
        <>
          Usage types are clusters, not dictionary senses, and the style removal is
          partial, so gaps are upper bounds. Reddit is not the whole public. The
          method, its validation and its limits are in docs/RESEARCH.md.
        </>
      }
    />
  );

  if (!study) {
    return (
      <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
        <header className="mb-4">
          <h1 className="text-xl font-semibold tracking-tight">Who moves whose meaning</h1>
        </header>
        {explainer}
        <Card>
          <CardBody>
            <EmptyState
              tone="insufficient"
              title="No study published"
              detail="The study runs over a corpus snapshot rather than as a pipeline stage. Run `npm run study` (about ten minutes on a GPU the first time) and it publishes here."
            />
          </CardBody>
        </Card>
      </div>
    );
  }

  const { run, words } = study;
  const gaps = words.map((w) => w.gap_excess).filter((g): g is number => g !== null);
  const medianGap = median(gaps);
  const direction = run.direction_test;
  const leader =
    direction.p_value >= 0.05 ? "Neither" : direction.mean_asymmetry > 0 ? "The public" : "Officials";
  const takeups = run.takeups;
  const alike = [...words]
    .filter((w) => w.gap_excess !== null)
    .sort((a, b) => (a.gap_excess ?? 0) - (b.gap_excess ?? 0))
    .slice(0, ALIKE);
  const takenUp = words
    .filter((w) => w.appropriation)
    .sort((a, b) => (a.appropriation!.week - b.appropriation!.week) || a.term.localeCompare(b.term));
  const probeBefore = run.ablation.register_probe_before as number | undefined;
  const probeAfter = run.ablation.register_probe_after_unseen_words as number | undefined;
  const pureAfter = run.ablation.register_pure_usage_types as number | undefined;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">Who moves whose meaning</h1>
        <p className="text-xs" style={{ color: "var(--text-tertiary)" }}>
          {run.label} · {run.corpus.documents.toLocaleString()} documents, {run.corpus.from} to{" "}
          {run.corpus.to} · published {run.created_at.slice(0, 10)}
        </p>
      </header>

      {explainer}

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Words used differently"
          value={`${run.significant_count} / ${run.word_count}`}
          context="shared nouns whose usage differs significantly between the registers (5% false discovery rate)"
        />
        <KpiCard
          label="Median gap"
          value={medianGap !== null ? `${medianGap.toFixed(2)} bits` : "—"}
          context="0 = the same usage, 1 = nothing in common"
          tone="neutral"
        />
        <KpiCard
          label="Who leads"
          value={leader}
          context={`time-reversal test over ${direction.n_terms} words, p = ${formatP(direction.p_value)}`}
          tone="neutral"
        />
        <KpiCard
          label="State take-ups"
          value={takeups?.events ?? 0}
          context={
            takeups && takeups.events > 0
              ? `gap narrowed on ${takeups.gap_narrowed ?? "?"}, widened on ${takeups.gap_widened ?? "?"}` +
                (takeups.p_value !== undefined ? ` (p = ${formatP(takeups.p_value)})` : "")
              : "weeks in which the state sharply took a word up"
          }
          tone="neutral"
        />
      </div>

      <div className="grid grid-cols-1 gap-4">
        <Card>
          <CardHeader
            title="Where the registers mean different things"
            hint={`The ${TOP} shared nouns with the largest gaps`}
          />
          <CardBody flush>
            <WordTable words={words.slice(0, TOP)} />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Words both sides use alike"
            hint="The smallest gaps — the check that a gap is not simply the difference in register renamed"
          />
          <CardBody flush>
            <WordTable words={alike} />
          </CardBody>
        </Card>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="When the state takes a word up"
              hint="A week in which a word appears in at least ten releases and three times its earlier share of them"
            />
            <CardBody flush>
              {takenUp.length === 0 ? (
                <div className="p-4">
                  <EmptyState tone="insufficient" title="No take-ups" detail="No word met the take-up threshold in this snapshot." />
                </div>
              ) : (
                <table className="data">
                  <thead>
                    <tr>
                      <th>Word</th>
                      <th className="text-right">Week</th>
                      <th className="text-right" title="Share of the week's releases using the word, against its mean share in earlier weeks">
                        Share of releases
                      </th>
                      <th className="text-right" title="The gap in the take-up week minus the word's gap in other weeks; negative means the state's usage moved toward the public's">
                        Gap change
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {takenUp.map((word) => {
                      const a = word.appropriation!;
                      const change = a.gap_change ?? a.narrowing ?? 0;
                      return (
                        <tr key={word.term}>
                          <td className="font-medium">{word.term}</td>
                          <td className="tabular text-right">{a.week + 1}</td>
                          <td className="tabular text-right">
                            {(a.state_prior_share * 100).toFixed(0)}% → {(a.state_share * 100).toFixed(0)}%
                          </td>
                          <td
                            className="tabular text-right"
                            style={{ color: change < 0 ? "var(--status-success)" : "var(--text-primary)" }}
                          >
                            {change > 0 ? "+" : ""}
                            {change.toFixed(2)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Why the style has to come out first" />
            <CardBody>
              <p className="text-sm leading-relaxed">
                A press release differs in style from a Reddit comment whatever word it
                uses, and the language model encodes that style. Before removal, a
                classifier could tell which register an occurrence came from with{" "}
                <strong className="tabular">
                  {probeBefore !== undefined ? `${Math.round(probeBefore * 100)}%` : "—"}
                </strong>{" "}
                balanced accuracy; after it, on words it had never seen,{" "}
                <strong className="tabular">
                  {probeAfter !== undefined ? `${Math.round(probeAfter * 100)}%` : "—"}
                </strong>{" "}
                (50% is chance).
              </p>
              <p className="mt-2 text-sm leading-relaxed">
                Without removal, half the usage types were simply &ldquo;how officials
                write&rdquo; and &ldquo;how Reddit writes&rdquo;; with it,{" "}
                <strong className="tabular">
                  {pureAfter !== undefined ? `${Math.round(pureAfter * 100)}%` : "—"}
                </strong>{" "}
                are more than 85% one register. Skipping the removal also produces an
                apparent lead in the direction test (p = 0.095) that is style, not usage.
              </p>
              <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
                The direction test is validated on simulated corpora where the truth is
                known: it rejects a true null about 5% of the time and detects a
                one-week lead in 96–100% of runs. Three simpler estimators failed that
                simulation and are documented in docs/RESEARCH.md.
              </p>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
