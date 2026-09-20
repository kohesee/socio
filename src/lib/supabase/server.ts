/**
 * Server-side Supabase client for React Server Components, route handlers and
 * server actions.
 *
 * Reads and writes the auth cookies so the session survives navigation. Still
 * the anon key, so RLS still applies — this is a *user-scoped* client, not an
 * escalated one. For pipeline writes, use `createAdminClient` instead.
 */

import { AUTH_STORAGE_KEY, supabaseInternalUrl } from "@/lib/supabase/internal-url";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export async function createClient() {
  const url = supabaseInternalUrl();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      "Supabase server client is missing configuration. Set NEXT_PUBLIC_SUPABASE_URL " +
        "and NEXT_PUBLIC_SUPABASE_ANON_KEY — see .env.example.",
    );
  }

  const cookieStore = await cookies();

  return createServerClient(url, anonKey, {
    // Must match the browser client, or the server looks for a cookie
    // that nothing wrote. See AUTH_STORAGE_KEY.
    auth: { storageKey: AUTH_STORAGE_KEY },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components cannot set cookies. The middleware refreshes the
          // session instead, so swallowing this is correct rather than merely
          // convenient.
        }
      },
    },
  });
}
