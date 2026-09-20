/**
 * Shared frame for the sign-in and registration screens.
 *
 * Both pages were going to be the same composition with different fields, and a
 * copy each is how the two drift apart — different heading sizes, different
 * card padding, one of them keeping a stale strapline. One frame, two forms.
 *
 * The right-hand panel is not decoration. Anyone reaching these screens is being
 * asked to create an account on a platform that analyses political speech, and
 * the three claims it makes about what that entails — what is collected, what
 * is recorded about their own use of it, what the analysis will and will not
 * assert — belong before the signup, not in a policy page behind it.
 */

import type { ReactNode } from "react";
import { Wordmark } from "./Wordmark";

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="flex min-h-screen" style={{ background: "var(--surface-base)" }}>
      {/* Form side. */}
      <div className="flex w-full flex-col justify-center px-5 py-10 sm:px-10 lg:w-[52%] lg:px-16">
        <div className="mx-auto w-full max-w-[400px]">
          <Wordmark size="lg" />

          <h1
            className="mt-9 text-xl font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            {title}
          </h1>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-secondary)" }}>
            {subtitle}
          </p>

          <div className="mt-7">{children}</div>

          {footer ? <div className="mt-6">{footer}</div> : null}
        </div>
      </div>

      {/* Context side. Hidden on narrow viewports, where it would push the form
          below the fold — the form is the task, this is the framing. */}
      <aside
        className="hidden w-[48%] flex-col justify-center border-l px-16 lg:flex"
        style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
      >
        <div className="max-w-[420px]">
          <p className="eyebrow">What this platform does</p>
          <p
            className="mt-3 text-lg font-medium leading-snug"
            style={{ color: "var(--text-primary)" }}
          >
            It measures the distance between how institutions describe events and
            how the public describes the same events.
          </p>

          <ul className="mt-8 flex flex-col gap-6">
            <Claim
              accent="var(--register-state)"
              title="Public sources only"
              body="Government communications, news, and public posts. A document counts as official or public because of where it came from, never because of how it reads."
            />
            <Claim
              accent="var(--register-grassroots)"
              title="Your use of it is logged"
              body="Validating a finding, running an experiment and withdrawing a judgement are each recorded against your account, with a timestamp, in an append-only audit trail."
            />
            <Claim
              accent="var(--register-shared)"
              title="Findings are stated, with their evidence"
              body="Every claim on screen carries the counts behind it and the number of documents it rests on. Where the data cannot support a conclusion, it says so."
            />
          </ul>
        </div>
      </aside>
    </main>
  );
}

function Claim({ accent, title, body }: { accent: string; title: string; body: string }) {
  return (
    <li className="flex gap-3.5">
      <span
        className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
        style={{ background: accent }}
        aria-hidden
      />
      <div>
        <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
          {title}
        </p>
        <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {body}
        </p>
      </div>
    </li>
  );
}
