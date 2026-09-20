/**
 * Session refresh and route protection.
 *
 * Next.js 16 renamed this convention from `middleware` to `proxy`; the export
 * name and file name both follow it.
 *
 * Two jobs, and the order matters:
 *
 *  1. Refresh the Supabase session on every request. Server Components cannot
 *     set cookies, so without this the access token expires and every query
 *     silently starts returning nothing — which, under RLS, looks exactly like
 *     an empty corpus.
 *
 *  2. Send unauthenticated visitors to /login. Every analytical route is behind
 *     this. The corpus is political speech collected from public sources, and
 *     an open read path would turn a research instrument into a redistribution
 *     service for it.
 */

import { AUTH_STORAGE_KEY, supabaseInternalUrl } from "@/lib/supabase/internal-url";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/** Routes reachable without a session. */
const PUBLIC_PATHS = ["/login", "/register", "/auth"];

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const url = supabaseInternalUrl();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Without configuration there is no session to refresh and no way to
  // authenticate. Let the request through so the app can render its own
  // "not configured" message rather than redirect-looping to a login page that
  // cannot work either.
  if (!url || !anonKey) return response;

  const supabase = createServerClient(url, anonKey, {
    // Must match the browser client, or the server looks for a cookie
    // that nothing wrote. See AUTH_STORAGE_KEY.
    auth: { storageKey: AUTH_STORAGE_KEY },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // getUser() rather than getSession(): getSession reads the cookie without
  // verifying it, so it will happily report a user from a forged or stale
  // token. getUser round-trips to the auth server and validates.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );

  if (!user && !isPublic) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    // Carry the destination so the visitor lands where they were going.
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // A signed-in visitor has no use for either auth screen. Covering /register
  // as well as /login stops an authenticated user landing on a signup form that
  // would create a second account against the session they already have.
  if (user && (pathname === "/login" || pathname === "/register")) {
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = "/";
    homeUrl.search = "";
    return NextResponse.redirect(homeUrl);
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Everything except static assets and image optimisation. Running the auth
     * round-trip for every icon request would add latency to every page for no
     * security benefit.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
