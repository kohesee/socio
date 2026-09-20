/**
 * Research Audit.
 *
 * The provenance view the spec's ethical controls require: which models produced
 * the findings, what the research team has signed off on, and who did what.
 *
 * Its job is to make the platform's claims checkable. A drift score is only as
 * good as the model version that produced it and the human who confirmed it,
 * and both of those are recorded rather than assumed.
 */

import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth";
import { PageExplainer } from "@/components/ui/Explainer";
import type { AiModel, Researcher } from "@/lib/supabase/types";

export const metadata = { title: "Research Audit" };
export const dynamic = "force-dynamic";

interface AuditEntry {
  audit_id: number;
  action: string;
  entity_table: string;
  entity_id: string | null;
  occurred_at: string;
  researcher_id: string | null;
}

export default async function AuditPage() {
  const supabase = await createClient();

  // Confirmed against rejected, over the shifts anyone actually adjudicated.
  const { data: reviewCounts } = await supabase
    .from("semantic_shift_analysis")
    .select("review_outcome")
    .not("review_outcome", "is", null);

  const confirmed = (reviewCounts ?? []).filter((r) => r.review_outcome === "confirmed").length;
  const reviewed = (reviewCounts ?? []).length;
  const user = await getCurrentUser();

  const [modelsResult, researchersResult, auditResult, validatedResult, runsResult] =
    await Promise.all([
      supabase.from("ai_model_master").select("*").order("model_type", { ascending: true }),
      supabase.from("researcher_master").select("*").order("name", { ascending: true }),
      supabase
        .from("research_audit_log")
        .select("*")
        .order("occurred_at", { ascending: false })
        .limit(50),
      supabase
        .from("semantic_shift_analysis")
        .select("shift_id, term, shift_score, detection_date, validated_at, researcher_master(name)")
        .not("validated_at", "is", null)
        .order("validated_at", { ascending: false })
        .limit(25),
      supabase
        .from("hypothesis_run")
        .select("*, research_hypothesis(statement, metric_a, metric_b, lag_days)")
        .order("ran_at", { ascending: false })
        .limit(25),
    ]);

  const models = (modelsResult.data ?? []) as AiModel[];
  const researchers = (researchersResult.data ?? []) as Researcher[];
  const audit = (auditResult.data ?? []) as AuditEntry[];
  // PostgREST returns embedded relations as arrays even for to-one
  // relationships, so these are read as arrays and flattened rather than being
  // asserted into the object shape the FK implies.
  const validated = ((validatedResult.data ?? []) as unknown as Array<{
    shift_id: string;
    term: string;
    shift_score: number;
    detection_date: string;
    validated_at: string;
    researcher_master: Array<{ name: string }> | { name: string } | null;
  }>).map((row) => ({
    ...row,
    validatedByName: firstOf(row.researcher_master)?.name ?? null,
  }));

  const runs = ((runsResult.data ?? []) as unknown as Array<{
    run_id: string;
    correlation: number;
    p_value: number | null;
    sample_size: number;
    window_start: string;
    window_end: string;
    ran_at: string;
    research_hypothesis:
      | Array<{ statement: string; metric_a: string; metric_b: string; lag_days: number }>
      | { statement: string; metric_a: string; metric_b: string; lag_days: number }
      | null;
  }>).map((row) => ({
    ...row,
    statement: firstOf(row.research_hypothesis)?.statement ?? null,
  }));

  const researcherNames = new Map(researchers.map((r) => [r.researcher_id, r.name]));

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6">
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">Research Audit</h1>
      </header>

      <PageExplainer
        question={<>Where did each finding come from, and who vouched for it?</>}
        method={
          <>
            Every analytical row in the database names the model version that
            produced it. Every researcher action — validating a shift,
            acknowledging an alert, running an experiment — is recorded against a
            named person.
          </>
        }
        readIt={
          <>
            An empty &ldquo;validated findings&rdquo; table is the expected
            starting state, not a fault: detections stay provisional until someone
            reads the underlying documents and signs off.
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Model registry */}
        <Card span={12} className="lg:col-span-12">
          <CardHeader
            title="Model registry"
            hint="Every analytical row in the database names the model version that produced it. Bumping a version creates a new row rather than mutating the old one, so historical results stay attached to the model that actually produced them."
          />
          <CardBody flush>
            {models.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Model</th>
                    <th>Algorithm</th>
                    <th>Version</th>
                    <th>Parameters</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((model) => (
                    <tr key={model.model_id}>
                      <td className="text-sm" style={{ color: "var(--text-tertiary)" }}>
                        {model.model_type.replace(/_/g, " ")}
                      </td>
                      <td className="font-medium">{model.model_name}</td>
                      <td className="max-w-[300px] text-sm" style={{ color: "var(--text-secondary)" }}>
                        {model.algorithm}
                      </td>
                      <td className="tabular text-sm">{model.version}</td>
                      <td className="max-w-[260px]">
                        <code className="text-xs" style={{ color: "var(--text-tertiary)" }}>
                          {Object.entries(model.parameters)
                            .slice(0, 3)
                            .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
                            .join(" ")}
                        </code>
                      </td>
                      <td>
                        {model.is_active ? (
                          <Badge tone="success">active</Badge>
                        ) : (
                          <Badge tone="neutral">superseded</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No models registered" detail="Models register themselves on first pipeline run." />
            )}
          </CardBody>
        </Card>

        {/* Validated findings */}
        <Card span={7} className="lg:col-span-7">
          <CardHeader
            title="Validated findings"
            // How often the detector is right, shown where reviewing happens
            // rather than as a figure on the dashboard. It is a fact about this
            // review queue — useful to whoever is working it, meaningless to
            // anyone else — and it only says anything once enough findings have
            // been adjudicated to divide by.
            hint={
              reviewed >= 10
                ? `${confirmed} of ${reviewed} reviewed shifts held up — ${Math.round((confirmed / reviewed) * 100)}% of what the detector flagged`
                : "Semantic shifts a researcher has read the evidence for and confirmed"
            }
          />
          <CardBody flush>
            {validated.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th className="text-right">Score</th>
                    <th>Detected</th>
                    <th>Validated by</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  {validated.map((row) => (
                    <tr key={row.shift_id}>
                      <td className="font-medium">{row.term}</td>
                      <td className="tabular text-right">{row.shift_score.toFixed(3)}</td>
                      <td className="tabular text-sm" style={{ color: "var(--text-tertiary)" }}>
                        {row.detection_date}
                      </td>
                      <td className="text-sm">{row.validatedByName ?? "—"}</td>
                      <td className="tabular text-sm" style={{ color: "var(--text-tertiary)" }}>
                        {row.validated_at.slice(0, 10)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState
                title="Nothing validated yet"
                detail="Detected shifts stay provisional until a researcher reviews them on the Semantic Drift page. That is the intended default, not an oversight."
              />
            )}
          </CardBody>
        </Card>

        {/* Research team */}
        <Card span={5} className="lg:col-span-5">
          <CardHeader title="Research team" hint={`${researchers.length} registered`} />
          <CardBody flush>
            {researchers.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Institution</th>
                    <th>Role</th>
                    <th>Account</th>
                  </tr>
                </thead>
                <tbody>
                  {researchers.map((researcher) => (
                    <tr key={researcher.researcher_id}>
                      <td>
                        <span className="font-medium">{researcher.name}</span>
                        {researcher.researcher_id === user?.researcher?.researcher_id ? (
                          <Badge tone="accent">you</Badge>
                        ) : null}
                        {researcher.research_area ? (
                          <div className="text-xs" style={{ color: "var(--text-tertiary)" }}>
                            {researcher.research_area}
                          </div>
                        ) : null}
                      </td>
                      <td className="text-sm" style={{ color: "var(--text-secondary)" }}>
                        {researcher.institution}
                      </td>
                      <td>
                        <Badge tone={researcher.role === "admin" ? "accent" : "neutral"}>
                          {researcher.role}
                        </Badge>
                      </td>
                      <td>
                        {researcher.auth_user_id ? (
                          <Badge tone="success">linked</Badge>
                        ) : (
                          <Badge tone="warning" title="No sign-in account is linked, so this researcher cannot access the platform yet.">
                            unlinked
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No researchers registered" />
            )}
          </CardBody>
        </Card>

        {/* Hypothesis runs */}
        <Card span={7} className="lg:col-span-7">
          <CardHeader
            title="Experiment log"
            hint="Append-only. A hypothesis cannot be quietly re-tested until it passes, because every attempt is on the record."
          />
          <CardBody flush>
            {runs.length > 0 ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Hypothesis</th>
                    <th className="text-right">r</th>
                    <th className="text-right">p</th>
                    <th className="text-right">n</th>
                    <th>Run</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.run_id}>
                      <td className="max-w-[300px] text-sm">
                        {run.statement ?? "—"}
                        <div className="mt-0.5 text-xs" style={{ color: "var(--text-tertiary)" }}>
                          {run.window_start} → {run.window_end}
                        </div>
                      </td>
                      <td className="tabular text-right font-semibold">{run.correlation.toFixed(3)}</td>
                      <td className="tabular text-right">
                        {run.p_value !== null ? run.p_value.toFixed(3) : "—"}
                      </td>
                      <td
                        className="tabular text-right"
                        style={{ color: run.sample_size < 10 ? "var(--status-warning)" : undefined }}
                      >
                        {run.sample_size}
                      </td>
                      <td className="tabular text-sm" style={{ color: "var(--text-tertiary)" }}>
                        {run.ran_at.slice(0, 16).replace("T", " ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No experiments run" detail="Run one from the hypothesis engine on the dashboard." />
            )}
          </CardBody>
        </Card>

        {/* Audit trail */}
        <Card span={5} className="lg:col-span-5">
          <CardHeader
            title="Activity trail"
            hint="Researcher actions. Admins see the whole team; everyone else sees their own."
          />
          <CardBody flush>
            {audit.length > 0 ? (
              <ul>
                {audit.map((entry) => (
                  <li
                    key={entry.audit_id}
                    className="flex items-baseline gap-2 border-b px-4 py-2 text-sm last:border-b-0"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <span className="tabular shrink-0 text-xs" style={{ color: "var(--text-tertiary)" }}>
                      {entry.occurred_at.slice(5, 16).replace("T", " ")}
                    </span>
                    <span className="font-medium">{entry.action.replace(/_/g, " ")}</span>
                    <span className="min-w-0 truncate" style={{ color: "var(--text-tertiary)" }}>
                      {entry.entity_table}
                    </span>
                    <span className="ml-auto shrink-0 text-xs" style={{ color: "var(--text-tertiary)" }}>
                      {entry.researcher_id ? researcherNames.get(entry.researcher_id) ?? "—" : "—"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                title="No activity recorded"
                detail="Validating a shift, acknowledging an alert or running an experiment writes an entry here."
              />
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

/** PostgREST embeds to-one relations as arrays; normalise to the single row. */
function firstOf<T>(value: T[] | T | null | undefined): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}
