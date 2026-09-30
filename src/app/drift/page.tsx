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
import { PageExplainer, Term } from "@/components/ui/Explainer";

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
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">Semantic Drift</h1>
      </header>

      <PageExplainer
        question={<>Which words are being used differently now than they were a week ago?</>}
        method={
          <>
            Each window gets its own{" "}
            <Term definition="A vector space where a word's position is determined by the words that appear near it, so words used in similar contexts land near each other.">
              word-embedding space
            </Term>
            . The two spaces are rotated onto each other, then a word is scored by
            how much <strong>the company it keeps</strong> has changed.
          </>
        }
        readIt={
          <>
            The two middle columns are the evidence: the words it used to appear
            beside, and the words it appears beside now. The score is how much further
            its neighbours changed between the two weeks than between two halves of
            the same week — every word wobbles a little, and only movement beyond
            that wobble counts. Above about 0.4 the change is large. If the two
            lists look similar, distrust the score.
          </>
        }
        caveat={
          <>
            A high score is <strong>not</strong> proof a word changed meaning. A
            word tied to one news story looks like it drifted when the story ends.
            Separating genuine semantic change from topical churn needs a human to
            read the documents — which is what the Validate button records.
          </>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardBody>
            <p className="eyebrow">Detections</p>
            <p className="tabular mt-1 text-2xl font-semibold leading-none">{rows.length}</p>
            <p className="mt-1.5 text-xs" style={{ color: "var(--text-tertiary)" }}>
              across {dates.length} comparison windows
            </p>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <p className="eyebrow">Validated</p>
            <p
              className="tabular mt-1 text-2xl font-semibold leading-none"
              style={{ color: validated > 0 ? "var(--status-success)" : "var(--text-primary)" }}
            >
              {validated}
            </p>
            <p className="mt-1.5 text-xs" style={{ color: "var(--text-tertiary)" }}>
              read and confirmed by a researcher
            </p>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <p className="eyebrow">Method</p>
            <p className="mt-1 text-md font-medium">Local neighbourhood measure</p>
            <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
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
                  hint={`${group.length} terms that moved beyond their own noise floor, compared against the preceding week`}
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
              <h3 className="text-sm font-semibold">What the score is</h3>
              <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                The cosine distance between two vectors of &ldquo;how similar is
                this term to each of its neighbours&rdquo;, one computed in each
                window. A score near 0 means the term kept the same company; near
                1 means its neighbours changed almost entirely.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold">What it is not</h3>
              <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                Evidence that a word&rsquo;s dictionary meaning changed. A term
                can score highly because the <em>topic</em> it appears in shifted
                — a word tied to one news event will look like it drifted when
                the event ends. Distinguishing the two requires reading the
                documents, which is what validation records.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold">Why sample size is shown</h3>
              <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                A term seen twelve times has a vector determined by twelve
                contexts. Drawing twelve more moves it substantially for reasons
                that have nothing to do with meaning. Fewer than 30 combined
                occurrences is graded low evidence and should not be reported as
                a finding.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold">Why validation matters</h3>
              <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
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
