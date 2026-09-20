/**
 * Per-subject register comparison.
 *
 * This panel has now been wrong twice, in two different ways, and both are
 * worth recording because they are easy to repeat.
 *
 * First it showed two independently-ranked vocabulary lists side by side under
 * identical headers. That implied a row-by-row correspondence it could not
 * deliver, and readers reasonably tried to pair "development expanded" with
 * "dry".
 *
 * Fixing the correspondence was not enough. Grouping by subject made the two
 * columns genuinely comparable — and a reader shown "monitoring, targets
 * achieved" beside "line dry, stays empty, tanker" still had no idea what the
 * difference *was* or what to do about it. Presenting evidence and calling it a
 * finding is exactly the failure this platform is supposed to avoid.
 *
 * So the finding leads. One sentence saying how the two registers differ on
 * this subject, the counts that justify it underneath, the vocabulary as
 * supporting evidence, and a link to the documents. Subjects are ordered by how
 * little vocabulary the two sides share, so the widest gap — the thing most
 * worth a researcher's attention — is first.
 *
 * Every word of the sentence is derived from counts (see nlp/register.ts).
 * Nothing is inferred about anyone's intent, and "no strong difference" is
 * reported as readily as a contrast.
 */

import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

export interface RegisterComparisonTopic {
  topicId: string;
  topicName: string;
  stateTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
  grassrootsTerms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
  contrast: {
    kind: "process-vs-experience" | "formal-vs-personal" | "similar" | "insufficient";
    summary: string;
    sharedTerms: number;
    totalTerms: number;
    stateDocuments: number;
    grassrootsDocuments: number;
  } | null;
}

export function RegisterComparison({ topics }: { topics: RegisterComparisonTopic[] }) {
  if (topics.length === 0) {
    return (
      <EmptyState
        tone="insufficient"
        title="No subject has enough of both registers yet"
        detail={
          <>
            A comparison needs a subject where officials and the public have each
            produced at least eight documents. Subjects only one side discusses
            are a real finding, but they appear on Topic Evolution as a register
            imbalance — there is nothing to compare here.
          </>
        }
      />
    );
  }

  return (
    <div>
      <ul>
        {topics.map((topic, index) => (
          <SubjectFinding key={topic.topicId} topic={topic} rank={index + 1} total={topics.length} />
        ))}
      </ul>

      <p
        className="border-t px-4 py-2.5 text-[11.5px] leading-relaxed"
        style={{ borderColor: "var(--border-subtle)", color: "var(--text-tertiary)" }}
      >
        Ordered by how little vocabulary the two sides share, widest gap first.
        Each sentence is derived from counts over the text — the number of
        process nouns, first-person pronouns and shared words — never from an
        interpretation of what anyone meant.
      </p>
    </div>
  );
}

function SubjectFinding({
  topic,
  rank,
  total,
}: {
  topic: RegisterComparisonTopic;
  rank: number;
  total: number;
}) {
  const contrast = topic.contrast;
  const documents = contrast ? contrast.stateDocuments + contrast.grassrootsDocuments : 0;

  // The leading term is the most reliable handle on what the subject is; the
  // rest of the label is context. Linking search to it is the shortest path
  // from a claim on screen to the text behind it.
  const searchTerm = topic.topicName.split(" · ")[0] ?? topic.topicName;

  return (
    <li className="border-b px-4 py-4 last:border-b-0" style={{ borderColor: "var(--border-subtle)" }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13.5px] font-semibold">{topic.topicName}</h3>
        <div className="flex items-center gap-2">
          {rank === 1 && total > 1 ? (
            <Badge tone="warning" title="The two registers share less vocabulary here than on any other subject.">
              widest gap
            </Badge>
          ) : null}
          <span className="tabular text-[11px]" style={{ color: "var(--text-tertiary)" }}>
            {documents} documents
          </span>
        </div>
      </div>

      {/* The finding. */}
      {contrast ? (
        <p
          className="mt-2 rounded-md px-3 py-2 text-[12.5px] leading-relaxed"
          style={{
            background: contrast.kind === "similar" ? "var(--surface-base)" : "var(--accent-subtle)",
            color: contrast.kind === "similar" ? "var(--text-secondary)" : "var(--accent)",
          }}
        >
          {contrast.summary}
        </p>
      ) : null}

      {/* The evidence. */}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Evidence
          label="Officials say"
          terms={topic.stateTerms}
          color="var(--register-state)"
          background="var(--register-state-soft)"
        />
        <Evidence
          label="The public says"
          terms={topic.grassrootsTerms}
          color="var(--register-grassroots)"
          background="var(--register-grassroots-soft)"
        />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        {contrast ? (
          <span className="tabular text-[11px]" style={{ color: "var(--text-tertiary)" }}>
            {contrast.sharedTerms} of {contrast.totalTerms} words shared ·{" "}
            {contrast.stateDocuments} official / {contrast.grassrootsDocuments} public
          </span>
        ) : (
          <span />
        )}
        <Link
          href={`/search?q=${encodeURIComponent(searchTerm)}`}
          className="text-[11.5px] font-medium"
        >
          Read the documents →
        </Link>
      </div>
    </li>
  );
}

function Evidence({
  label,
  terms,
  color,
  background,
}: {
  label: string;
  terms: Array<{ term: string; distinctiveness: number; occurrences: number }>;
  color: string;
  background: string;
}) {
  return (
    <div>
      <p className="eyebrow mb-1" style={{ color }}>
        {label}
      </p>
      {terms.length === 0 ? (
        <span className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>
          —
        </span>
      ) : (
        <div className="flex flex-wrap gap-1">
          {terms.slice(0, 6).map((entry) => (
            <span
              key={entry.term}
              className="rounded px-1.5 py-0.5 text-[12px]"
              style={{ background, color }}
              title={`${entry.occurrences} occurrences in this subject · distinctiveness z=${entry.distinctiveness.toFixed(1)}`}
            >
              {entry.term}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The independent global rankings, presented so they cannot be misread as pairs.
 *
 * "Which words does each side favour overall" is a coarser question than the
 * per-subject comparison above and is genuinely useful, but it carries no row
 * correspondence. Stacking the lists with their own headings and an explicit
 * disclaimer removes the affordance that caused the original confusion.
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

/** Label above the two global lists. */
export function IndependentRankingsNotice() {
  return (
    <div
      className="flex gap-2 border-b px-4 py-2.5"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-base)" }}
    >
      <Badge tone="neutral">independent</Badge>
      <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
        Two separate rankings of the whole corpus. Position <em>n</em> in one has
        nothing to do with position <em>n</em> in the other — for a comparison
        that reads across, use the per-subject panel above.
      </p>
    </div>
  );
}
