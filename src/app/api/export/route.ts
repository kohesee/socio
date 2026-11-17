/**
 * GET /api/export — the platform's findings as an .xlsx workbook.
 *
 * Route handlers are outside the layout's session check, so this verifies the
 * session itself, as /api/live does. The workbook is built from the same
 * researcher-scoped queries as the pages, so row-level security decides what
 * is in it; an account with no researcher row is refused outright rather than
 * handed a workbook of empty sheets.
 */

import { getCurrentUser } from "@/lib/auth";
import { buildInsightsWorkbook } from "@/lib/export";

export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return new Response("Not signed in", { status: 401 });
  if (!user.researcher) return new Response("Account not registered as a researcher", { status: 403 });

  const workbook = await buildInsightsWorkbook(user.researcher.name);
  const buffer = await workbook.xlsx.writeBuffer();
  const date = new Date().toISOString().slice(0, 10);

  return new Response(buffer as ArrayBuffer, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="ethnography-insights-${date}.xlsx"`,
      // Findings about what one researcher may see; never cached for another.
      "cache-control": "private, no-store",
    },
  });
}
