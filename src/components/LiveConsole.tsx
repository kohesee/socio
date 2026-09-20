"use client";

/**
 * Pipeline activity console — the mockup's black terminal panel.
 *
 * Subscribes to Postgres changes on `stream_processing_log` through Supabase
 * Realtime, so stage completions appear as they happen rather than on refresh.
 *
 * Realtime rather than polling because the event rate is bursty: nothing for
 * twenty seconds, then six stages completing within a second. Polling fast
 * enough to catch the burst would mean querying constantly through the quiet
 * stretches.
 *
 * The subscription degrades silently to the server-rendered rows if Realtime is
 * unavailable — the panel is a live view of a log that is also queryable, and a
 * connection error is not worth an error state on the dashboard.
 */

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { LiveStreamRow, StreamStatus } from "@/lib/supabase/types";

const STATUS_COLOR: Record<StreamStatus, string> = {
  succeeded: "#3fb950",
  running: "#58a6ff",
  queued: "#8b949e",
  skipped: "#8b949e",
  failed: "#f85149",
};

const STAGE_LABEL: Record<string, string> = {
  collect: "collect",
  nlp: "analyse",
  topics: "topics",
  lexicon: "lexicon",
  drift: "drift",
  metrics: "metrics",
};

export function LiveConsole({
  initialRows,
  maxRows = 40,
}: {
  initialRows: LiveStreamRow[];
  maxRows?: number;
}) {
  const [rows, setRows] = useState<LiveStreamRow[]>(initialRows);
  const [connected, setConnected] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const supabase = createClient();

    const channel = supabase
      .channel("stream-log")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "stream_processing_log" },
        (payload) => {
          const row = payload.new as LiveStreamRow;
          setRows((previous) => {
            // Guard against a race between the server render and the first
            // realtime event delivering the same row twice.
            if (previous.some((r) => r.stream_id === row.stream_id)) return previous;
            return [row, ...previous].slice(0, maxRows);
          });
        },
      )
      .subscribe((status) => {
        setConnected(status === "SUBSCRIBED");
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [maxRows]);

  return (
    <div>
      <div
        className="flex items-center justify-between border-b px-3 py-1.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <span className="eyebrow">Stage log</span>
        <span className="flex items-center gap-1.5 text-[10.5px]" style={{ color: "var(--text-tertiary)" }}>
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: connected ? "var(--status-success)" : "var(--border-strong)" }}
            aria-hidden
          />
          {connected ? "live" : "static"}
        </span>
      </div>

      <div
        ref={scrollRef}
        className="max-h-[300px] overflow-y-auto px-3 py-2.5"
        style={{ background: "#0d1117", fontFamily: "var(--font-mono)", fontSize: "11.5px" }}
        role="log"
        aria-live="polite"
        aria-label="Pipeline stage log"
      >
        {rows.length === 0 ? (
          <p style={{ color: "#8b949e" }}>waiting for pipeline activity…</p>
        ) : (
          rows.map((row) => (
            <div key={row.stream_id} className="flex gap-2 py-0.5 leading-relaxed">
              <span style={{ color: "#6e7681" }}>{formatTime(row.started_at)}</span>
              <span style={{ color: STATUS_COLOR[row.status] ?? "#8b949e" }}>
                {STAGE_LABEL[row.stage] ?? row.stage}
              </span>
              <span style={{ color: "#c9d1d9" }} className="min-w-0 flex-1 break-words">
                {describe(row)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function formatTime(timestamp: string): string {
  return new Date(timestamp).toISOString().slice(11, 19);
}

/**
 * One line of log text.
 *
 * Skipped stages get their reason rather than a bare "skipped" — "skipped" with
 * no explanation reads as a malfunction, when it usually means the stage
 * correctly declined to compute something on insufficient data.
 */
function describe(row: LiveStreamRow): string {
  if (row.status === "failed") {
    return row.message ? `failed — ${row.message}` : "failed";
  }
  if (row.status === "skipped") {
    return row.message ?? "nothing to do";
  }

  const parts = [`${row.records_processed} processed`];
  if (row.records_failed > 0) parts.push(`${row.records_failed} failed`);
  if (row.processing_time > 0) parts.push(`${row.processing_time.toFixed(2)}s`);
  if (row.message) parts.push(row.message);
  return parts.join(" · ");
}
