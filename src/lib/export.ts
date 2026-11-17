/**
 * The platform's findings as an Excel workbook — the "Export to Excel" button.
 *
 * One sheet per insight, each a flat table with a frozen, filterable header, so
 * a researcher can sort, chart or quote from it without the dashboard. Every
 * read goes through the same researcher-scoped queries the pages use, so the
 * workbook holds exactly what its reader is permitted to see, and nothing in it
 * can disagree with what the dashboard shows.
 *
 * Counts are per window, never summed across windows: windows are 7 days
 * stepping every 2, so a document falls in several and a sum would count it
 * three or four times. The "About" sheet says so, beside the other caveats a
 * number here needs.
 */

import ExcelJS from "exceljs";
import {
  getAlerts,
  getConvergenceStudy,
  getDashboardKpi,
  getLexicon,
  getNarrativeGap,
  getRegisterComparison,
  getSemanticDrift,
  getTopicEvolution,
} from "@/lib/queries";
import type { StudyUsageType } from "@/lib/db/types";

type Cell = string | number | Date | null;

interface Column {
  header: string;
  width: number;
  /** Excel number format, e.g. "0.000" or "yyyy-mm-dd". */
  format?: string;
}

const DATE = "yyyy-mm-dd";

/** A DATE column arrives as "YYYY-MM-DD"; Excel wants a date, not text. */
function day(value: string | null | undefined): Date | null {
  return value ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : null;
}

function round(value: number | null | undefined, places = 3): number | null {
  return value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Number(value.toFixed(places));
}

function addSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  columns: Column[],
  rows: Cell[][],
  emptyNote: string,
): void {
  const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = columns.map((column) => ({
    header: column.header,
    width: column.width,
    style: column.format ? { numFmt: column.format } : {},
  }));
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.alignment = { vertical: "middle", wrapText: true };

  if (rows.length === 0) {
    // An empty table with no explanation reads as a broken export.
    sheet.addRow([emptyNote]);
    return;
  }
  sheet.addRows(rows);
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

function usageLabel(type: StudyUsageType | null): string {
  if (!type) return "";
  if (type.source !== "keywords") return type.label;
  return type.keywords.length > 0 ? type.keywords.slice(0, 3).join(" · ") : "no distinctive context";
}

export async function buildInsightsWorkbook(generatedFor: string): Promise<ExcelJS.Workbook> {
  const [kpi, timeline, drift, gap, contrasts, lexicon, study, alerts] = await Promise.all([
    getDashboardKpi(),
    getTopicEvolution(20_000),
    getSemanticDrift(5_000),
    getNarrativeGap({ days: 30, minOccurrences: 4, limit: 1_000 }),
    getRegisterComparison(100),
    getLexicon(2_000),
    getConvergenceStudy(),
    getAlerts(1_000, false),
  ]);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Live Digital Ethnography";
  workbook.created = new Date();

  // ── About ─────────────────────────────────────────────────────────────────
  const about: Cell[][] = [
    ["Generated", new Date()],
    ["For", generatedFor],
    ["Documents in the corpus", kpi?.corpus_size ?? null],
    ["Active topics", kpi?.active_topics ?? null],
    ["Live sources", kpi?.live_sources ?? null],
    ["", ""],
    ["Sheet", "What it holds"],
    ["Topics", "One row per topic: leading terms, how long it has been observed, its size in the latest and peak windows, and how much of it is official."],
    ["Topic timeline", "One row per topic per window. Windows are 7 days stepping every 2, so they overlap: do not sum documents across windows."],
    ["Semantic drift", "Words whose surrounding vocabulary changed between two weeks by more than their own week-to-week noise. A high score is a lead to read, not proof of a change in meaning."],
    ["Register gap", "Per word, uses per 1,000 words in official text and in public text over the 30 days up to the latest data. Positive gap: an institutional word; negative: a public one."],
    ["Subject contrasts", "For each subject both registers discuss, the words each side uses for it, and the stated difference."],
    ["Emerging vocabulary", "Public coinages the lexicon stage tracks, and the date the state first used each, if it has."],
    ["Research words", "The research study: how differently officials and the public use each shared noun (gap in bits, 0 = the same, 1 = nothing in common), with each side's most common usage. See docs/RESEARCH.md."],
    ["Alerts", "Thresholds the pipeline saw crossed, and whether a researcher has acknowledged them."],
  ];
  if (study) {
    const direction = study.run.direction_test;
    about.splice(5, 0,
      ["Research study run", `${study.run.label}, published ${study.run.created_at.slice(0, 10)}`],
      ["Words used differently (FDR 5%)", `${study.run.significant_count} of ${study.run.word_count}`],
      ["Who leads (time-reversal test)", `${direction.p_value >= 0.05 ? "neither" : direction.mean_asymmetry > 0 ? "the public" : "officials"} (p = ${round(direction.p_value, 3)})`],
    );
  }
  const aboutSheet = workbook.addWorksheet("About");
  aboutSheet.columns = [{ width: 32 }, { width: 110 }];
  aboutSheet.addRows(about);
  aboutSheet.getColumn(1).font = { bold: true };
  aboutSheet.getColumn(2).alignment = { wrapText: true, vertical: "top" };
  aboutSheet.getCell("B1").numFmt = "yyyy-mm-dd hh:mm";

  // ── Topics and their timeline ─────────────────────────────────────────────
  const byTopic = new Map<string, typeof timeline>();
  for (const row of timeline) {
    const rows = byTopic.get(row.topic_id);
    if (rows) rows.push(row);
    else byTopic.set(row.topic_id, [row]);
  }
  const topics = [...byTopic.values()]
    .map((rows) => {
      const sorted = [...rows].sort((a, b) => a.time_period.localeCompare(b.time_period));
      const latest = sorted[sorted.length - 1];
      const state = rows.reduce((sum, r) => sum + r.state_frequency, 0);
      const publicDocs = rows.reduce((sum, r) => sum + r.grassroots_frequency, 0);
      return {
        peak: Math.max(...rows.map((r) => r.frequency)),
        cells: [
          latest.topic_name,
          (latest.top_terms ?? []).slice(0, 8).map((t) => t.term).join(", "),
          round(latest.coherence),
          rows.length,
          day(sorted[0].time_period),
          day(latest.time_period),
          latest.frequency,
          Math.max(...rows.map((r) => r.frequency)),
          state + publicDocs > 0 ? round(state / (state + publicDocs)) : null,
        ] as Cell[],
      };
    })
    // Largest first, by peak window: the last windows of a snapshot are
    // nearly empty, and sorting by the latest one put 25-document topics on top.
    .sort((a, b) => b.peak - a.peak);

  addSheet(workbook, "Topics", [
    { header: "Topic", width: 28 },
    { header: "Leading terms", width: 60 },
    { header: "Coherence (NPMI)", width: 12, format: "0.000" },
    { header: "Windows observed", width: 11 },
    { header: "First window", width: 13, format: DATE },
    { header: "Latest window", width: 13, format: DATE },
    { header: "Documents, latest window", width: 13 },
    { header: "Documents, peak window", width: 13 },
    { header: "Official share", width: 11, format: "0%" },
  ], topics.map((t) => t.cells), "No topics modelled yet. Run the worker's bootstrap.");

  addSheet(workbook, "Topic timeline", [
    { header: "Topic", width: 28 },
    { header: "Window start", width: 13, format: DATE },
    { header: "Documents", width: 11 },
    { header: "Official", width: 10 },
    { header: "Public", width: 10 },
    { header: "Growth vs previous window", width: 14, format: "0%" },
    { header: "Mean sentiment", width: 11, format: "0.000" },
  ], [...timeline]
    .sort((a, b) => a.topic_name.localeCompare(b.topic_name) || a.time_period.localeCompare(b.time_period))
    .map((r) => [
      r.topic_name, day(r.time_period), r.frequency, r.state_frequency, r.grassroots_frequency,
      round(r.growth_rate, 4), round(r.sentiment_trend),
    ]), "No topic timeline yet.");

  // ── Drift ─────────────────────────────────────────────────────────────────
  addSheet(workbook, "Semantic drift", [
    { header: "Word", width: 18 },
    { header: "Window ending", width: 13, format: DATE },
    { header: "Beyond noise", width: 11, format: "0.000" },
    { header: "Raw score", width: 10, format: "0.000" },
    { header: "Appeared with", width: 45 },
    { header: "Now appears with", width: 45 },
    { header: "Occurrences before", width: 11 },
    { header: "Occurrences after", width: 11 },
    { header: "Evidence", width: 10 },
    { header: "Researcher review", width: 12 },
  ], drift.map((r) => [
    r.term, day(r.detection_date), round(r.excess_score), round(r.shift_score),
    r.original_context ?? "", r.new_context ?? "", r.baseline_occurrences, r.current_occurrences,
    r.evidence_strength, r.review_outcome ?? "unreviewed",
  ]), "No drift detected yet.");

  // ── Register comparison ───────────────────────────────────────────────────
  addSheet(workbook, "Register gap", [
    { header: "Word", width: 20 },
    { header: "Official, per 1,000 words", width: 14, format: "0.000" },
    { header: "Public, per 1,000 words", width: 14, format: "0.000" },
    { header: "Gap (+ official, − public)", width: 14, format: "0.000" },
    { header: "Official uses", width: 11 },
    { header: "Public uses", width: 11 },
  ], gap.map((r) => [
    r.term, round(r.state_weight), round(r.grassroots_weight), round(r.gap), r.state_count, r.grassroots_count,
  ]), "No register comparison yet.");

  addSheet(workbook, "Subject contrasts", [
    { header: "Subject", width: 28 },
    { header: "Officials' words for it", width: 50 },
    { header: "The public's words for it", width: 50 },
    { header: "Stated difference", width: 70 },
    { header: "Official documents", width: 11 },
    { header: "Public documents", width: 11 },
  ], contrasts.map((c) => [
    c.topicName,
    c.stateTerms.map((t) => t.term).join(", "),
    c.grassrootsTerms.map((t) => t.term).join(", "),
    c.contrast?.summary ?? "",
    c.contrast?.stateDocuments ?? null,
    c.contrast?.grassrootsDocuments ?? null,
  ]), "No subject contrasts yet; the align stage writes these after the topic model.");

  addSheet(workbook, "Emerging vocabulary", [
    { header: "Term", width: 22 },
    { header: "First seen", width: 13, format: DATE },
    { header: "Last seen", width: 13, format: DATE },
    { header: "Popularity", width: 11, format: "0.000" },
    { header: "Occurrences", width: 11 },
    { header: "First used by the state", width: 14, format: DATE },
  ], lexicon.map((r) => [
    r.term, day(r.first_detected_date), day(r.last_seen_date), round(r.popularity_score),
    r.occurrence_count, day(r.adopted_by_state_on),
  ]), "No emerging vocabulary tracked yet.");

  // ── Research study ────────────────────────────────────────────────────────
  const dominant = (types: StudyUsageType[], key: "state_share" | "public_share") =>
    types.reduce<StudyUsageType | null>((best, t) => ((t[key] ?? 0) > ((best?.[key] as number) ?? -1) ? t : best), null);
  addSheet(workbook, "Research words", [
    { header: "Word", width: 18 },
    { header: "Gap (bits)", width: 10, format: "0.000" },
    { header: "q (FDR)", width: 10, format: "0.0000" },
    { header: "Different?", width: 10 },
    { header: "Weeks significant", width: 10 },
    { header: "Weeks", width: 8 },
    { header: "Usage types", width: 9 },
    { header: "Officials mostly use it for", width: 40 },
    { header: "Share of official uses", width: 11, format: "0%" },
    { header: "The public mostly uses it for", width: 40 },
    { header: "Share of public uses", width: 11, format: "0%" },
    { header: "State take-up week", width: 10 },
  ], (study?.words ?? []).map((w) => {
    const state = dominant(w.usage_types, "state_share");
    const publicType = dominant(w.usage_types, "public_share");
    return [
      w.term, round(w.gap_excess), round(w.q_gap, 4),
      w.q_gap !== null && w.q_gap < 0.05 ? "yes" : "no",
      w.weeks_significant, w.weeks, w.usage_type_count,
      usageLabel(state), round(state?.state_share), usageLabel(publicType), round(publicType?.public_share),
      w.appropriation ? w.appropriation.week + 1 : null,
    ];
  }), "No research study published. Run `npm run study`.");

  // ── Alerts ────────────────────────────────────────────────────────────────
  addSheet(workbook, "Alerts", [
    { header: "Raised", width: 17, format: "yyyy-mm-dd hh:mm" },
    { header: "Kind", width: 18 },
    { header: "Severity", width: 9 },
    { header: "Title", width: 40 },
    { header: "Detail", width: 70 },
    { header: "Acknowledged", width: 17, format: "yyyy-mm-dd hh:mm" },
  ], alerts.map((a) => [
    new Date(a.generated_date), a.trigger_type, a.severity, a.title, a.description,
    a.acknowledged_at ? new Date(a.acknowledged_at) : null,
  ]), "No alerts raised.");

  return workbook;
}
