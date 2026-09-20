/**
 * Service-role Supabase client — the ingestion pipeline's identity.
 *
 * This client **bypasses every RLS policy**. That is deliberate and it is the
 * only thing in the system that does: the pipeline writes to tables no human
 * role may write to (the corpus, the topic model, the queue), and RLS exists to
 * stop browsers reaching those tables, not the worker.
 *
 * Two rules follow, and the guards below enforce the first of them:
 *
 *  1. It must never be constructed in code that can reach the browser. The
 *     service role key is a full-database credential; shipping it to a client
 *     bundle hands every visitor unrestricted read and write.
 *  2. It must never take a user-supplied filter without validating it first.
 *     With RLS out of the picture, an unchecked `eq()` on caller input is a
 *     direct read of the whole table.
 */

import { supabaseInternalUrl } from "@/lib/supabase/internal-url";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";

let cached: SupabaseClient | null = null;

export function createAdminClient(): SupabaseClient {
  // `window` existing means this module was bundled into client code. Fail loudly:
  // a silent fallback here would be the exact bug worth shouting about.
  if (typeof window !== "undefined") {
    throw new Error(
      "createAdminClient() was called in the browser. The service role key must never " +
        "reach client code — use createClient() from lib/supabase/client.ts instead.",
    );
  }

  if (cached) return cached;

  const url = supabaseInternalUrl();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Supabase admin client is missing configuration. Set NEXT_PUBLIC_SUPABASE_URL and " +
        "SUPABASE_SERVICE_ROLE_KEY — see .env.example. Local values are printed by `npm run db:start`.",
    );
  }

  cached = createSupabaseClient(url, serviceRoleKey, {
    auth: {
      // A machine identity has no session to persist or refresh.
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: { "x-application-name": "lde-pipeline" },
    },
  });

  return cached;
}

/** Test seam: drops the memoised client. */
export function resetAdminClient(): void {
  cached = null;
}
