/**
 * Page and panel explainers.
 *
 * This platform measures things most readers have never had to think about —
 * distributional divergence between registers, diachronic embedding drift — and
 * the first version of this UI put those measurements on screen with a title and
 * a number and left the reader to work out what they were looking at. They
 * could not, and that is a design failure rather than a reader failure.
 *
 * Every analytical view now opens with three fixed slots:
 *
 *   Question  — the plain-language question this page answers.
 *   Method    — how it is computed, in one sentence, without jargon.
 *   Read it   — what a high or low value actually means on screen.
 *
 * The slots are fixed so they become predictable: after the second page a
 * reader knows where to look. `caveat` is separate and styled differently
 * because "this number can mislead you in the following way" is not the same
 * kind of statement as "this is how it works", and collapsing them into one
 * paragraph lets the caveat be skimmed past.
 */

import type { ReactNode } from "react";

export function PageExplainer({
  question,
  method,
  readIt,
  caveat,
}: {
  question: ReactNode;
  method: ReactNode;
  readIt: ReactNode;
  caveat?: ReactNode;
}) {
  return (
    <section
      className="mb-5 overflow-hidden rounded-lg border"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
      aria-label="What this page shows"
    >
      <div className="grid gap-px sm:grid-cols-3" style={{ background: "var(--border-subtle)" }}>
        <Slot label="The question" background="var(--surface-raised)">
          {question}
        </Slot>
        <Slot label="How it's measured" background="var(--surface-raised)">
          {method}
        </Slot>
        <Slot label="How to read it" background="var(--surface-raised)">
          {readIt}
        </Slot>
      </div>

      {caveat ? (
        <div
          className="flex gap-2 px-4 py-2.5"
          style={{ background: "var(--status-warning-subtle)" }}
        >
          <span
            className="mt-px shrink-0 text-[11px] font-bold"
            style={{ color: "var(--status-warning)" }}
            aria-hidden
          >
            !
          </span>
          <p className="text-[12px] leading-relaxed" style={{ color: "var(--status-warning)" }}>
            {caveat}
          </p>
        </div>
      ) : null}
    </section>
  );
}

function Slot({
  label,
  background,
  children,
}: {
  label: string;
  background: string;
  children: ReactNode;
}) {
  return (
    <div className="px-4 py-3" style={{ background }}>
      <p className="eyebrow mb-1">{label}</p>
      <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
        {children}
      </p>
    </div>
  );
}

/**
 * A one-line explanation attached to a single panel.
 *
 * For panels whose meaning is not obvious from the title but which do not
 * warrant the full three-slot treatment.
 */
export function PanelNote({ children }: { children: ReactNode }) {
  return (
    <p
      className="border-b px-4 py-2 text-[11.5px] leading-relaxed"
      style={{ borderColor: "var(--border-subtle)", color: "var(--text-tertiary)" }}
    >
      {children}
    </p>
  );
}

/**
 * A term the reader is unlikely to know, with its definition available on hover
 * and — crucially — also in the text.
 *
 * A tooltip alone hides the definition from anyone reading on a touch screen,
 * printing the page, or using a screen reader that does not announce `title`.
 * The dotted underline signals that an explanation exists; the `title` gives the
 * long form; and every page that uses one also spells the term out in its
 * explainer.
 */
export function Term({ children, definition }: { children: ReactNode; definition: string }) {
  return (
    <abbr
      title={definition}
      className="cursor-help no-underline"
      style={{
        borderBottom: "1px dotted var(--text-tertiary)",
        textDecoration: "none",
      }}
    >
      {children}
    </abbr>
  );
}
