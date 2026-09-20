/**
 * Status and register badges.
 *
 * `register` is the one that matters: it renders the state / grassroots / press
 * distinction with the same colours the charts use, so a reader who has learnt
 * the mapping in one place carries it everywhere.
 */

import type { ReactNode } from "react";
import type { AuthorType } from "@/lib/supabase/types";

type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

const TONE_STYLES: Record<Tone, { background: string; color: string; border: string }> = {
  neutral: { background: "var(--surface-sunken)", color: "var(--text-secondary)", border: "var(--border-default)" },
  accent: { background: "var(--accent-subtle)", color: "var(--accent)", border: "var(--accent-border)" },
  success: { background: "var(--status-success-subtle)", color: "var(--status-success)", border: "transparent" },
  warning: { background: "var(--status-warning-subtle)", color: "var(--status-warning)", border: "transparent" },
  danger: { background: "var(--status-danger-subtle)", color: "var(--status-danger)", border: "transparent" },
  info: { background: "var(--status-info-subtle)", color: "var(--status-info)", border: "transparent" },
};

export function Badge({
  children,
  tone = "neutral",
  title,
}: {
  children: ReactNode;
  tone?: Tone;
  title?: string;
}) {
  const style = TONE_STYLES[tone];
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap"
      style={{ background: style.background, color: style.color, border: `1px solid ${style.border}` }}
    >
      {children}
    </span>
  );
}

const REGISTER_LABEL: Record<AuthorType, string> = {
  state: "State",
  grassroots: "Grassroots",
  press: "Press",
  unknown: "Unattributed",
};

const REGISTER_STYLE: Record<AuthorType, { background: string; color: string }> = {
  state: { background: "var(--register-state-soft)", color: "var(--register-state)" },
  grassroots: { background: "var(--register-grassroots-soft)", color: "var(--register-grassroots)" },
  press: { background: "var(--register-press-soft)", color: "var(--register-press)" },
  unknown: { background: "var(--surface-sunken)", color: "var(--text-tertiary)" },
};

export function RegisterBadge({ register }: { register: AuthorType }) {
  const style = REGISTER_STYLE[register];
  return (
    <span
      className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap"
      style={style}
    >
      {REGISTER_LABEL[register]}
    </span>
  );
}
