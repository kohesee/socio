"use client";

/**
 * Application header: identity, corpus search, simulation banner, account.
 *
 * The mockup carries a "Microsoft" wordmark here. It is replaced with the
 * project's own identity — this platform publishes findings about political
 * language, and badging it with an unrelated company's brand would misattribute
 * who stands behind those findings.
 */

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import Link from "next/link";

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
      className="flex h-14 shrink-0 items-center gap-4 border-b px-4"
      style={{ borderColor: "var(--border-subtle)", background: "var(--surface-raised)" }}
    >
      <Link href="/" className="flex items-baseline gap-2.5 no-underline">
        <span className="text-[15px] font-bold tracking-tight" style={{ color: "var(--accent)" }}>
          VIT-IND-13
        </span>
        <span
          className="hidden text-[13px] font-semibold sm:inline"
          style={{ color: "var(--text-primary)" }}
        >
          Live Digital Ethnography
        </span>
      </Link>

      {isSimulated ? (
        <span
          className="hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold md:inline-flex"
          style={{ background: "var(--status-warning-subtle)", color: "var(--status-warning)" }}
          title="No Bright Data API key is configured. The corpus is the bundled synthetic dataset, not live collection — see the README."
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
        <input
          id="corpus-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search narratives…"
          className="w-40 rounded-md border px-3 py-1.5 text-[13px] outline-none transition-[width] focus:w-64"
          style={{
            borderColor: "var(--border-default)",
            background: "var(--surface-base)",
            color: "var(--text-primary)",
          }}
        />
      </form>

      <div
        className="flex h-8 w-8 items-center justify-center rounded-full text-[11px] font-bold"
        style={{ background: "var(--accent-subtle)", color: "var(--accent)" }}
        title={researcherName ?? "Not signed in"}
      >
        {initials}
      </div>
    </header>
  );
}
