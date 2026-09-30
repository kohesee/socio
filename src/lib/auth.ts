/**
 * Server-side identity helpers.
 *
 * `getCurrentResearcher()` resolves the signed-in auth user to their row in
 * `researcher_master`. That row — not the auth user — is what the RLS policies
 * key on, so a visitor who has an account but no researcher record can sign in
 * and will then correctly see nothing. The distinction is deliberate: having an
 * email address is not the same as being authorised to read a corpus of
 * political speech.
 */

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Researcher } from "@/lib/supabase/types";

export interface CurrentUser {
  authUserId: string;
  email: string | null;
  researcher: Researcher | null;
}

/**
 * Memoised per request by React's `cache`, so the half-dozen components that
 * need the current user in one render share a single round trip.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const supabase = await createClient();

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) return null;

  const { data: researcher } = await supabase
    .from("researcher_master")
    .select("*")
    .eq("auth_user_id", user.id)
    .maybeSingle();

  return {
    authUserId: user.id,
    email: user.email ?? null,
    researcher: (researcher as Researcher | null) ?? null,
  };
});

/** Whether Bright Data is configured; drives the "simulated corpus" banner. */
export async function isSimulationMode(): Promise<boolean> {
  // Decided by what is being observed, not by whether a Bright Data key is set.
  // Real sources (PIB, Reddit) need no key, so "no key" stopped meaning
  // "synthetic" — and the banner went on telling researchers that eight weeks
  // of real text was invented. Synthetic sources are the ones on the reserved
  // .invalid TLD; if any of them is active, the corpus is simulated.
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("data_source_master")
    .select("source_id", { count: "exact", head: true })
    .eq("status", "active")
    .like("endpoint", "%.invalid%");
  if (error) return false;
  return (count ?? 0) > 0;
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

    const supabase = await createClient();
    await supabase.from("research_audit_log").insert({
      researcher_id: user.researcher.researcher_id,
      action,
      entity_table: entityTable,
      entity_id: entityId,
      detail,
    });
  } catch {
    // Intentionally silent — see above.
  }
}
