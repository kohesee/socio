/**
 * Per-topic register comparison — "what do they call it, what do we call it".
 *
 * This replaces two side-by-side ranked lists that shared a layout and nothing
 * else. That arrangement implied a row-by-row correspondence it could not
 * deliver, and readers reasonably tried to pair `development expanded` with
 * `dry` and concluded the model was broken. The model was fine; the layout was
 * making a promise the data did not keep.
 *
 * Here the correspondence is real and it is at topic level. Both columns are
 * drawn from documents about the same subject, so the comparison reads across a
 * row as intended — the heading says which subject, and the two columns say how
 * each side talks about it.
 *
 * The claim is stated on the panel rather than left implicit: same subject, not
 * same word.
 */

import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

export interface RegisterComparisonTopic {
  topicId: string;
  topicName: string;
  stateTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
  grassrootsTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
}

export function RegisterComparison({ topics }: { topics: RegisterComparisonTopic[] }) {
  if (topics.length === 0) {
    return (
      <EmptyState
        tone="insufficient"
        title="No subject has enough of both registers yet"
        detail={
          <>
            A comparison needs a topic where officials and the public have each
            produced at least eight documents. Topics only one side discusses are
            a real finding, but they show up on the Topic Evolution page as a
            register imbalance, not here — there is nothing to compare.
          </>
        }
      />
    );
  }

  return (
    <div>
      <div
        className="grid grid-cols-[1fr_1fr] gap-px border-b sm:grid-cols-[minmax(140px,0.8fr)_1fr_1fr]"
        style={{ borderColor: "var(--border-default)", background: "var(--border-subtle)" }}
      >
        <div className="hidden px-4 py-2 sm:block" style={{ background: "var(--surface-raised)" }}>
          <span className="eyebrow">Subject</span>
        </div>
        <div className="px-4 py-2" style={{ background: "var(--surface-raised)" }}>
          <span className="eyebrow" style={{ color: "var(--register-state)" }}>
            Officials say
          </span>
        </div>
        <div className="px-4 py-2" style={{ background: "var(--surface-raised)" }}>
          <span className="eyebrow" style={{ color: "var(--register-grassroots)" }}>
            The public says
          </span>
        </div>
      </div>

      <ul>
        {topics.map((topic) => (
          <li
            key={topic.topicId}
            className="grid grid-cols-[1fr_1fr] gap-x-4 border-b px-4 py-3 last:border-b-0 sm:grid-cols-[minmax(140px,0.8fr)_1fr_1fr]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="col-span-2 mb-2 sm:col-span-1 sm:mb-0">
              <p className="text-[12.5px] font-semibold leading-snug">{topic.topicName}</p>
              <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                both registers
              </p>
            </div>

            <TermCloud terms={topic.stateTerms} color="var(--register-state)" background="var(--register-state-soft)" />
            <TermCloud
              terms={topic.grassrootsTerms}
              color="var(--register-grassroots)"
              background="var(--register-grassroots-soft)"
            />
          </li>
        ))}
      </ul>

      <p
        className="border-t px-4 py-2.5 text-[11.5px] leading-relaxed"
        style={{ borderColor: "var(--border-subtle)", color: "var(--text-tertiary)" }}
      >
        Read across a row, not down a column. The two sides describe the{" "}
        <strong>same subject</strong>; the words are not translations of each
        other. Terms characteristic of a register across most topics — the
        formulaic parts of bureaucratic and conversational writing — are excluded,
        so what remains is specific to this subject.
      </p>
    </div>
  );
}

function TermCloud({
  terms,
  color,
  background,
}: {
  terms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
  color: string;
  background: string;
}) {
  if (terms.length === 0) {
    return (
      <span className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>
        —
      </span>
    );
  }

  return (
    <div className="flex flex-wrap gap-1">
      {terms.map((entry) => (
        <span
          key={entry.term}
          className="rounded px-1.5 py-0.5 text-[12px]"
          style={{ background, color }}
          title={`${entry.occurrences} occurrences in this topic · distinctiveness z=${entry.distinctiveness.toFixed(1)}`}
        >
          {entry.term}
        </span>
      ))}
    </div>
  );
}

/**
 * The independent global rankings, presented so they cannot be misread as pairs.
 *
 * These are genuinely useful — "which words does each side favour overall" is a
 * different and coarser question than the per-topic comparison above — but they
 * carry no row correspondence. Stacking them vertically with their own headings
 * and an explicit disclaimer removes the affordance that caused the confusion.
 */
export function GlobalVocabularyList({
  title,
  subtitle,
  rows,
  orientation,
}: {
  title: string;
  subtitle: string;
  rows: Array<{ term: string; state_weight: number; grassroots_weight: number; gap: number; state_count: number; grassroots_count: number }>;
  orientation: "state" | "grassroots";
}) {
  const color = orientation === "state" ? "var(--register-state)" : "var(--register-grassroots)";
  const maxGap = Math.max(...rows.map((r) => Math.abs(r.gap)), 0.001);

  return (
    <div>
      <div className="px-4 pb-1 pt-3">
        <h3 className="text-[12.5px] font-semibold" style={{ color }}>
          {title}
        </h3>
        <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-tertiary)" }}>
          {subtitle}
        </p>
      </div>

      <ol className="px-4 pb-3 pt-1.5">
        {rows.slice(0, 12).map((row, index) => (
          <li key={row.term} className="flex items-center gap-2 py-1">
            <span
              className="tabular w-4 shrink-0 text-right text-[10.5px]"
              style={{ color: "var(--text-tertiary)" }}
            >
              {index + 1}
            </span>
            <span className="w-32 shrink-0 truncate text-[12.5px] font-medium">{row.term}</span>
            <span
              className="h-1.5 shrink-0 rounded-full"
              style={{ width: `${(Math.abs(row.gap) / maxGap) * 88}px`, background: color }}
              aria-hidden
            />
            <span
              className="tabular ml-auto shrink-0 text-[11px]"
              style={{ color: "var(--text-tertiary)" }}
              title={`${row.state_count} official / ${row.grassroots_count} public occurrences`}
            >
              {orientation === "state"
                ? `${row.state_weight.toFixed(1)}‰ vs ${row.grassroots_weight.toFixed(1)}‰`
                : `${row.grassroots_weight.toFixed(1)}‰ vs ${row.state_weight.toFixed(1)}‰`}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Small label used above the two global lists. */
export function IndependentRankingsNotice() {
  return (
    <div
      className="flex gap-2 border-b px-4 py-2.5"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)" }}
    >
      <Badge tone="neutral">independent</Badge>
      <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
        These are two separate rankings of the whole corpus. Position {""}
        <em>n</em> in one list has nothing to do with position <em>n</em> in the
        other — for a comparison that does read across, use the per-subject panel
        above.
      </p>
    </div>
  );
}
