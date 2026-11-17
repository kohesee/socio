"use client";

/**
 * Application header: identity, corpus search, simulation state, account.
 *
 * The mockup carries a "Microsoft" wordmark here. It is replaced with the
 * platform's own identity — this publishes findings about political language,
 * and badging it with an unrelated company's brand would misattribute who
 * stands behind those findings.
 *
 * The internal project code that used to sit in this slot is gone too. It meant
 * nothing to anyone outside the team and read as a build artefact left in the
 * product; the platform is named by what it does.
 */

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import Link from "next/link";
import { signOut } from "@/app/auth-actions";
import { Wordmark } from "./Wordmark";

export function Header({
  researcherName,
  isSimulated,
}: {
  researcherName: string | null;
  isSimulated: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");

  function onSearch(event: FormEvent) {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length === 0) return;
    router.push(`/search?q=${encodeURIComponent(trimmed)}`);
  }

  const initials = researcherName
    ? researcherName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join("")
    : "—";

  return (
    <header
      className="flex h-16 shrink-0 items-center gap-3 border-b px-5"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
    >
      <Link href="/" className="no-underline" aria-label="Live Digital Ethnography — dashboard">
        <Wordmark />
      </Link>

      {isSimulated ? (
        <span
          className="ml-1 hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs font-semibold md:inline-flex"
          style={{
            background: "var(--status-warning-subtle)",
            color: "var(--status-warning)",
            borderColor: "color-mix(in srgb, var(--status-warning) 22%, transparent)",
          }}
          title="The active sources are the bundled synthetic dataset, not real collection — see the README."
        >
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: "var(--status-warning)" }}
            aria-hidden
          />
          Simulated corpus
        </span>
      ) : null}

      <form onSubmit={onSearch} className="ml-auto flex items-center" role="search">
        <label htmlFor="corpus-search" className="sr-only">
          Search the corpus
        </label>
        <div className="relative">
          <svg
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="var(--text-tertiary)"
            strokeWidth="1.6"
            aria-hidden
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" strokeLinecap="round" />
          </svg>
          <input
            id="corpus-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search the corpus…"
            className="input w-44 pl-8 transition-[width] focus:w-72"
          />
        </div>
      </form>

      {/* A plain link, not a fetch: the browser sends the session cookie and
          saves the attachment itself. */}
      <a
        href="/api/export"
        className="btn btn-secondary flex items-center gap-1.5 text-xs no-underline"
        title="Download the topics, drift, register comparison and research findings as an Excel workbook"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <path d="M8 2v8m0 0 3-3m-3 3L5 7M3 12.5h10" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="hidden sm:inline">Export to Excel</span>
        <span className="sm:hidden">Export</span>
      </a>

      <div
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-2xs font-bold"
        style={{ background: "var(--accent-subtle)", color: "var(--accent)" }}
        title={researcherName ?? "Not signed in"}
      >
        {initials}
      </div>

      <form action={signOut}>
        <button type="submit" className="btn btn-secondary text-xs" title="End this session">
          Sign out
        </button>
      </form>
    </header>
  );
}
