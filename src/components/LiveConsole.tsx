"use client";

/**
 * Pipeline activity console — the mockup's black terminal panel.
 *
 * Subscribes to /api/live, a server-sent event stream fed by Postgres
 * LISTEN/NOTIFY on `stream_processing_log`, so stage completions appear as they
 * happen rather than on refresh.
 *
 * Pushed rather than polled because the event rate is bursty: nothing for
 * twenty seconds, then six stages completing within a second. Polling fast
 * enough to catch the burst would mean querying constantly through the quiet
 * stretches.
 *
 * The subscription degrades silently to the server-rendered rows if the stream
 * is unavailable — the panel is a live view of a log that is also queryable,
 * and a connection error is not worth an error state on the dashboard.
 * EventSource reconnects on its own after a dropped connection.
 */

import { useEffect, useRef, useState } from "react";
import type { LiveStreamRow, StreamStatus } from "@/lib/db/types";

/**
 * Stage colours, from the theme.
 *
 * These were GitHub Primer's hex values, hardcoded — #3fb950, #58a6ff,
 * #f85149 — alongside #0d1117 for the background. They survived the palette
 * rewrite that removed exactly those tokens from globals.css, because nothing
 * was searching components for literal colours, only the stylesheet.
 *
 * The cost was not only inconsistency: with the background pinned to a dark hex
 * and the text to a light one, this panel rendered as a black box in light mode
 * regardless of the theme around it.
 */
const STATUS_COLOR: Record<StreamStatus, string> = {
  succeeded: "var(--status-success)",
  running: "var(--accent)",
  queued: "var(--text-tertiary)",
  skipped: "var(--text-tertiary)",
  failed: "var(--status-danger)",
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
    const source = new EventSource("/api/live");

    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (event) => {
      const row = JSON.parse(event.data) as LiveStreamRow;
      setRows((previous) => {
        // Guard against a race between the server render and the first live
        // event delivering the same row twice.
        if (previous.some((r) => r.stream_id === row.stream_id)) return previous;
        return [row, ...previous].slice(0, maxRows);
      });
    };

    return () => source.close();
  }, [maxRows]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex items-center justify-between border-b px-3 py-1.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <span className="eyebrow">Stage log</span>
        <span className="flex items-center gap-1.5 text-2xs" style={{ color: "var(--text-tertiary)" }}>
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
        // Fills whatever height the card has rather than stopping at a fixed
        // 300px. The card stretches to its grid row, so a capped log left a
        // third of the panel empty next to the taller card beside it.
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5"
        style={{
          background: "var(--surface-sunken)",
          fontFamily: "var(--font-mono)",
          fontSize: "var(--text-2xs)",
        }}
        role="log"
        aria-live="polite"
        aria-label="Pipeline stage log"
      >
        {rows.length === 0 ? (
          <p style={{ color: "var(--text-tertiary)" }}>waiting for pipeline activity…</p>
        ) : (
          rows.map((row) => (
            <div key={row.stream_id} className="flex gap-2 py-0.5 leading-relaxed">
              <span style={{ color: "var(--text-tertiary)" }}>{formatTime(row.started_at)}</span>
              <span style={{ color: STATUS_COLOR[row.status] ?? "var(--text-tertiary)" }}>
                {STAGE_LABEL[row.stage] ?? row.stage}
              </span>
              <span style={{ color: "var(--text-secondary)" }} className="min-w-0 flex-1 break-words">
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
