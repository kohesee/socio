/**
 * Card primitives.
 *
 * `hint` exists because most panels in this product need a caveat next to the
 * title — a sample size, a window, a note that a number is provisional. Making
 * that a first-class slot rather than something each panel improvises keeps the
 * qualifications visible instead of buried in a tooltip.
 */

import type { ReactNode } from "react";

export function Card({
  children,
  className = "",
  span,
}: {
  children: ReactNode;
  className?: string;
  /** Column span within the 12-column dashboard grid. */
  span?: number;
}) {
  return (
    <section
      className={`card ${className}`}
      style={span ? { gridColumn: `span ${span} / span ${span}` } : undefined}
    >
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="card-header">
      <div className="min-w-0">
        <h2 className="card-title">{title}</h2>
        {hint ? (
          <p className="mt-0.5 text-[11.5px] leading-snug" style={{ color: "var(--text-tertiary)" }}>
            {hint}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

export function CardBody({
  children,
  className = "",
  flush,
}: {
  children: ReactNode;
  className?: string;
  /** Remove padding, for tables that should meet the card edge. */
  flush?: boolean;
}) {
  return <div className={`${flush ? "" : "card-body"} ${className}`}>{children}</div>;
}
