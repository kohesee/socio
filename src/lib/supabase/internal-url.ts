/**
 * Shared configuration for the Supabase clients.
 */

/**
 * The cookie the session lives in.
 *
 * Pinned rather than derived. @supabase/ssr names the session cookie after the
 * Supabase URL's *hostname*, which is fine when everything agrees on one URL
 * and quietly wrong when they cannot — in a container the browser reaches the
 * gateway at `localhost` and the server reaches it at `gateway`, so the browser
 * wrote `sb-localhost-auth-token` while the server looked for
 * `sb-gateway-auth-token` and found nothing.
 *
 * The symptom was a registration that visibly succeeded, set a real cookie, and
 * bounced straight back to the sign-in page — with no error anywhere, because
 * from the server's point of view the request simply had no session.
 *
 * Naming it here makes the cookie independent of how any particular process
 * happens to address the API.
 */
export const AUTH_STORAGE_KEY = "sb-lde-auth";

/**
 * The Supabase origin to use from server-side code.
 *
 * A browser on the host reaches the gateway at `localhost:54331`; inside the
 * container `localhost` is the container itself. SUPABASE_INTERNAL_URL carries
 * the server's answer, and falls back to the public URL when unset — which is
 * every case where everything runs on one host, `npm run dev` included.
 */
export function supabaseInternalUrl(): string | undefined {
  return process.env.SUPABASE_INTERNAL_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
}
