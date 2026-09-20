/**
 * Semantic Drift.
 *
 * Words whose surrounding vocabulary changed between windows, each shown with
 * the collocate evidence and the validation control.
 *
 * This is the page with the highest potential to mislead, so it carries the
 * most explanation. A number saying a word "changed meaning by 0.79" is an
 * extraordinarily strong claim to make on a statistic, and the interface has to
 * put the reader in a position to disagree with it — hence the collocates, the
 * sample sizes, the evidence grading, and the fact that nothing is marked
 * validated until a human says so.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { DriftTable } from "@/components/DriftTable";
import { getSemanticDrift } from "@/lib/queries";
import { getCurrentUser } from "@/lib/auth";

export const metadata = { title: "Semantic Drift" };
export const dynamic = "force-dynamic";

export default async function DriftPage() {
  const [rows, user] = await Promise.all([getSemanticDrift(120), getCurrentUser()]);

  const byDate = new Map<string, typeof rows>();
  for (const row of rows) {
    const bucket = byDate.get(row.detection_date);
    if (bucket) bucket.push(row);
    else byDate.set(row.detection_date, [row]);
  }

  const dates = [...byDate.keys()].sort().reverse();
  const validated = rows.filter((r) => r.is_validated).length;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-6">
        <h1 className="text-[22px] font-semibold tracking-tight">Semantic Drift</h1>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          Terms whose surrounding vocabulary changed between consecutive weekly
          windows. Each window&rsquo;s corpus is embedded independently, the two
          spaces are aligned by orthogonal Procrustes, and a term&rsquo;s drift
          is how far its position shifted relative to the words around it.
        </p>
      </header>

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardBody>
            <p className="eyebrow">Detections</p>
            <p className="tabular mt-1 text-[24px] font-semibold leading-none">{rows.length}</p>
            <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-tertiary)" }}>
              across {dates.length} comparison windows
            </p>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <p className="eyebrow">Validated</p>
            <p
              className="tabular mt-1 text-[24px] font-semibold leading-none"
              style={{ color: validated > 0 ? "var(--status-success)" : "var(--text-primary)" }}
            >
              {validated}
            </p>
            <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-tertiary)" }}>
              read and confirmed by a researcher
            </p>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <p className="eyebrow">Method</p>
            <p className="mt-1 text-[13px] font-medium">Local neighbourhood measure</p>
            <p className="mt-1.5 text-[11.5px] leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
              Hamilton, Leskovec &amp; Jurafsky (2016). Compares a term&rsquo;s
              similarity to its neighbours across windows, which is robust to the
              frequency effects that dominate a raw vector comparison.
            </p>
          </CardBody>
        </Card>
      </div>

      {rows.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              tone="insufficient"
              title="No drift detected"
              detail="Detection needs two consecutive complete windows with at least 40 documents each, at least 50 terms shared between them to fit the alignment, and a term seen at least 10 times in both. When any of those fails, the pipeline declines to produce a number rather than producing an unreliable one."
            />
          </CardBody>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {dates.map((date) => {
            const group = byDate.get(date)!;
            return (
              <Card key={date}>
                <CardHeader
                  title={`Window ending ${date}`}
                  hint={`${group.length} terms above the drift threshold, compared against the preceding week`}
                  action={
                    <Badge tone="neutral">
                      {group.filter((r) => r.evidence_strength === "strong").length} strongly evidenced
                    </Badge>
                  }
                />
                <CardBody flush>
                  <DriftTable rows={group} canValidate={Boolean(user?.researcher)} />
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="mt-4">
        <CardHeader title="How to read these results" />
        <CardBody>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="text-[12.5px] font-semibold">What the score is</h3>
              <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                The cosine distance between two vectors of &ldquo;how similar is
                this term to each of its neighbours&rdquo;, one computed in each
                window. A score near 0 means the term kept the same company; near
                1 means its neighbours changed almost entirely.
              </p>
            </div>
            <div>
              <h3 className="text-[12.5px] font-semibold">What it is not</h3>
              <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                Evidence that a word&rsquo;s dictionary meaning changed. A term
                can score highly because the <em>topic</em> it appears in shifted
                — a word tied to one news event will look like it drifted when
                the event ends. Distinguishing the two requires reading the
                documents, which is what validation records.
              </p>
            </div>
            <div>
              <h3 className="text-[12.5px] font-semibold">Why sample size is shown</h3>
              <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                A term seen twelve times has a vector determined by twelve
                contexts. Drawing twelve more moves it substantially for reasons
                that have nothing to do with meaning. Fewer than 30 combined
                occurrences is graded low evidence and should not be reported as
                a finding.
              </p>
            </div>
            <div>
              <h3 className="text-[12.5px] font-semibold">Why validation matters</h3>
              <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                Every row here is provisional until a researcher has read the
                underlying documents and signed off. The platform detects
                candidates; it does not assert that a meaning changed. Validation
                is recorded against a named researcher in the audit log.
              </p>
            </div>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
