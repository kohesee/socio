"use client";

/**
 * Alert list with acknowledgement.
 *
 * Acknowledging is a researcher action: it records who took responsibility for
 * having seen the event, and it is written to the audit log. That is why it is
 * an action rather than a local dismissal — an alert that anyone can make
 * disappear without trace is not an accountability mechanism.
 */

import { useState, useTransition } from "react";
import { acknowledgeAlert } from "@/app/actions";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import type { AlertSeverity, AlertTrigger, RealTimeAlert } from "@/lib/supabase/types";

const TRIGGER_LABEL: Record<AlertTrigger, string> = {
  sentiment_swing: "Sentiment swing",
  emerging_terminology: "New terminology",
  topic_explosion: "Topic surge",
  semantic_drift: "Semantic drift",
  narrative_divergence: "Register crossing",
  source_failure: "Source failure",
};

function toneFor(severity: AlertSeverity): "danger" | "warning" | "info" | "neutral" {
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "medium") return "warning";
  if (severity === "low") return "info";
  return "neutral";
}

export function AlertList({ alerts }: { alerts: RealTimeAlert[] }) {
  // Optimistic local state: acknowledging re-renders the row immediately rather
  // than waiting on a revalidation round trip.
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();

  if (alerts.length === 0) {
    return <EmptyState title="No alerts" detail="Nothing has crossed a threshold." />;
  }

  function onAcknowledge(alertId: string) {
    startTransition(async () => {
      const result = await acknowledgeAlert(alertId);
      if (result.ok) {
        setAcknowledged((previous) => new Set(previous).add(alertId));
      }
    });
  }

  return (
    <ul>
      {alerts.map((alert) => {
        const isAcknowledged = alert.acknowledged_at !== null || acknowledged.has(alert.alert_id);

        return (
          <li
            key={alert.alert_id}
            className="border-b px-4 py-3 last:border-b-0"
            style={{ borderColor: "var(--border-subtle)", opacity: isAcknowledged ? 0.55 : 1 }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={toneFor(alert.severity)}>{alert.severity}</Badge>
                  <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                    {TRIGGER_LABEL[alert.trigger_type] ?? alert.trigger_type}
                  </span>
                  <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                    · {new Date(alert.generated_date).toISOString().slice(0, 16).replace("T", " ")}
                  </span>
                </div>
                <p className="mt-1 text-[13px] font-medium">{alert.title}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {alert.description}
                </p>
              </div>

              <div className="shrink-0">
                {isAcknowledged ? (
                  <Badge tone="success">Acknowledged</Badge>
                ) : (
                  <button
                    type="button"
                    onClick={() => onAcknowledge(alert.alert_id)}
                    disabled={pending}
                    className="rounded-md border px-2 py-1 text-[11.5px] font-medium disabled:opacity-60"
                    style={{
                      borderColor: "var(--border-default)",
                      background: "var(--surface-base)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Acknowledge
                  </button>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
