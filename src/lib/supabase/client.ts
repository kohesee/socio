/**
 * Browser-side Supabase client.
 *
 * Carries the anon key and the signed-in user's session, so every query it
 * makes is subject to the RLS policies in migration 13. Client components use
 * this for realtime subscriptions; one-shot reads are better done on the server
 * where they can be cached.
 */

import { createBrowserClient } from "@supabase/ssr";
import { AUTH_STORAGE_KEY } from "./internal-url";

export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      "Supabase browser client is missing configuration. Set NEXT_PUBLIC_SUPABASE_URL " +
        "and NEXT_PUBLIC_SUPABASE_ANON_KEY — see .env.example.",
    );
  }

  return createBrowserClient(url, anonKey, {
    auth: { storageKey: AUTH_STORAGE_KEY },
  });
}
