/**
 * Alerts, written by several stages.
 *
 * One insert for a batch, so a stage raising twenty alerts makes one round trip.
 * A failed alert write is logged and swallowed: an alert is a notification
 * about a finding that is already stored, and losing it must not fail the
 * stage that produced the finding.
 */

import type { AlertSeverity, AlertTrigger } from "@/lib/db/types";
import type { PipelineContext } from "./context";

export interface AlertInput {
  trigger_type: AlertTrigger;
  title: string;
  description: string;
  severity?: AlertSeverity;
  subject_term?: string | null;
  topic_id?: string | null;
  source_id?: string | null;
  metric_value?: number | null;
}

export async function raiseAlerts(context: PipelineContext, alerts: AlertInput[]): Promise<void> {
  if (alerts.length === 0) return;

  try {
    await context.db.query(
      `insert into real_time_alert
         (trigger_type, title, description, severity, subject_term, topic_id, source_id, metric_value,
        generated_date)
       select x.trigger_type::alert_trigger, x.title, x.description,
              coalesce(x.severity, 'info')::alert_severity,
              x.subject_term, x.topic_id, x.source_id, x.metric_value,
              coalesce($2::timestamptz, now())
       from jsonb_to_recordset($1::jsonb) as x(
         trigger_type text, title text, description text, severity text,
         subject_term text, topic_id uuid, source_id uuid, metric_value double precision)`,
      [JSON.stringify(alerts), context.alertsAsOf?.toISOString() ?? null],
    );
  } catch (error) {
    context.log(`[alerts] write failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
