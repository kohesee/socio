/**
 * Server-side identity helpers.
 *
 * `getCurrentUser()` resolves the request's session to an account and that
 * account's row in `researcher_master`. The researcher row — not the account —
 * is what the RLS policies key on, so a visitor with an account but no
 * researcher record can sign in and will then correctly see nothing. Having an
 * email address is not the same as being authorised to read a corpus of
 * political speech.
 */

import { cache } from "react";
import { type Db, asAccount, db } from "@/lib/db";
import type { Researcher } from "@/lib/db/types";
import { sessionUserId } from "./session";

export interface CurrentUser {
  authUserId: string;
  email: string | null;
  researcher: Researcher | null;
}

/**
 * Memoised per request by React's `cache`, so the half-dozen components that
 * need the current user in one render share a single lookup.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const userId = await sessionUserId();
  if (!userId) return null;

  const row = await db().one<{ email: string; researcher: Researcher | null }>(
    `select u.email, to_jsonb(r) as researcher
     from auth.users u
     left join researcher_master r on r.auth_user_id = u.id
     where u.id = $1`,
    [userId],
  );
  if (!row) return null;

  return { authUserId: userId, email: row.email, researcher: row.researcher };
});

/**
 * The database as the signed-in researcher, under row-level security.
 *
 * Everything the dashboard reads goes through this, so the RLS policies — not
 * the page code — decide what a researcher may see. Null when nobody is signed
 * in, which callers treat as "nothing to show".
 */
export async function researcherDb(): Promise<Db | null> {
  const user = await getCurrentUser();
  return user ? asAccount(user.authUserId) : null;
}

/** Whether the active sources are the synthetic fixture; drives the banner. */
export async function isSimulationMode(): Promise<boolean> {
  // Decided by what is being observed, not by whether a Bright Data key is set.
  // Real sources (PIB, Reddit) need no key, so "no key" stopped meaning
  // "synthetic". Synthetic sources are the ones on the reserved .invalid TLD;
  // if any of them is active, the corpus is simulated.
  const database = await researcherDb();
  if (!database) return false;
  try {
    const row = await database.one<{ n: number }>(
      "select count(*) as n from data_source_master where status = 'active' and endpoint like '%.invalid%'",
    );
    return (row?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Record a researcher action in the audit log.
 *
 * Failures are swallowed. The audit log matters, but losing one row must not
 * abort the action being audited — a validation that fails because its own
 * logging failed is a worse outcome than a gap in the trail, and the gap is
 * visible in the log itself.
 */
export async function recordAudit(
  action: string,
  entityTable: string,
  entityId: string | null,
  detail: Record<string, unknown> = {},
): Promise<void> {
  try {
    const user = await getCurrentUser();
    if (!user?.researcher) return;

    await asAccount(user.authUserId).query(
      `insert into research_audit_log (researcher_id, action, entity_table, entity_id, detail)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [user.researcher.researcher_id, action, entityTable, entityId, JSON.stringify(detail)],
    );
  } catch {
    // Intentionally silent — see above.
  }
}
