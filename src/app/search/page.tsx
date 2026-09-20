/**
 * Corpus search — the header's "Search narratives" box.
 *
 * Full-text search over the raw documents, with every result carrying its
 * source and a link to the original. This is the platform's context-preservation
 * control made usable: any aggregate a reader distrusts can be traced to the
 * documents it was computed from, and those documents can be read in full.
 */

import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { RegisterBadge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { searchCorpus } from "@/lib/queries";

export const metadata = { title: "Search" };
export const dynamic = "force-dynamic";

const CONTENT_TYPE_LABEL: Record<string, string> = {
  speech: "Speech",
  post: "Post",
  article: "Article",
  public_comment: "Comment",
  policy_document: "Policy document",
};

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const query = (q ?? "").trim();
  const results = query ? await searchCorpus(query, 60) : [];

  const byRegister = new Map<string, number>();
  for (const row of results) {
    byRegister.set(row.author_type, (byRegister.get(row.author_type) ?? 0) + 1);
  }

  return (
    <div className="mx-auto max-w-[1024px] px-4 py-6 sm:px-6">
      <header className="mb-5">
        <h1 className="text-[22px] font-semibold tracking-tight">
          {query ? `Results for “${query}”` : "Search the corpus"}
        </h1>
        {query ? (
          <p className="mt-1 flex flex-wrap items-center gap-x-3 text-[13px]" style={{ color: "var(--text-secondary)" }}>
            <span>
              {results.length} document{results.length === 1 ? "" : "s"}
            </span>
            {[...byRegister.entries()].map(([register, count]) => (
              <span key={register} className="flex items-center gap-1.5">
                <RegisterBadge register={register as never} />
                <span className="tabular text-[12px]" style={{ color: "var(--text-tertiary)" }}>
                  {count}
                </span>
              </span>
            ))}
          </p>
        ) : (
          <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
            Use the search box in the header. Results carry their source and a
            link to the original document.
          </p>
        )}
      </header>

      {query && results.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              title="No matches"
              detail={
                <>
                  Nothing in the corpus matches <strong>{query}</strong>. Search
                  uses Postgres websearch syntax — quoted phrases and{" "}
                  <code>or</code> / <code>-</code> operators work.
                </>
              }
            />
          </CardBody>
        </Card>
      ) : null}

      {results.length > 0 ? (
        <Card>
          <CardHeader title="Documents" hint="Ranked by relevance, then recency" />
          <CardBody flush>
            <ul>
              {results.map((row) => (
                <li
                  key={row.content_id}
                  className="border-b px-4 py-3.5 last:border-b-0"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <RegisterBadge register={row.author_type} />
                    <span className="text-[11.5px] font-medium" style={{ color: "var(--text-secondary)" }}>
                      {row.source_name}
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                      {CONTENT_TYPE_LABEL[row.content_type] ?? row.content_type} ·{" "}
                      {row.publish_date.slice(0, 10)}
                    </span>
                    {row.source_url ? (
                      <Link
                        href={row.source_url}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="text-[11px]"
                        title="Opens the original source in a new tab"
                      >
                        original ↗
                      </Link>
                    ) : null}
                  </div>
                  <p
                    className="mt-1.5 text-[13px] leading-relaxed"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {excerpt(row.content_text, query)}
                  </p>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

/**
 * A window of text around the first match.
 *
 * Centring the excerpt on the match rather than taking the first 300 characters
 * is what makes results scannable — the leading sentence of a policy document
 * is rarely the part that matched.
 */
function excerpt(text: string, query: string, radius = 180): string {
  const firstTerm = query.replace(/["']/g, "").split(/\s+/)[0]?.toLowerCase() ?? "";
  const position = firstTerm ? text.toLowerCase().indexOf(firstTerm) : -1;

  if (position === -1) {
    return text.length > radius * 2 ? `${text.slice(0, radius * 2).trimEnd()}…` : text;
  }

  const start = Math.max(0, position - radius);
  const end = Math.min(text.length, position + radius);

  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}
