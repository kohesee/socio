/**
 * Route protection.
 *
 * Next.js 16 renamed this convention from `middleware` to `proxy`; the export
 * name and file name both follow it.
 *
 * An optimistic check only, as the Next.js authentication guide advises: is
 * there a session cookie at all? Anonymous visitors go to /login before any
 * page renders. Whether the cookie names a live session is decided on the
 * server by getCurrentUser(), which reads the sessions table — the proxy does
 * not touch the database, so it stays cheap on every request, including
 * static ones.
 *
 * Every analytical route is behind this. The corpus is political speech
 * collected from public sources, and an open read path would turn a research
 * instrument into a redistribution service for it.
 */

import { NextResponse, type NextRequest } from "next/server";
import { PATHNAME_HEADER, SESSION_COOKIE, isPublicPath } from "@/lib/auth/session-cookie";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSession = request.cookies.has(SESSION_COOKIE);

  if (!hasSession && !isPublicPath(pathname)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // The path travels to the layout, which verifies the session against the
  // database and redirects if a cookie is present but no longer valid — the
  // case this optimistic check lets through.
  const headers = new Headers(request.headers);
  headers.set(PATHNAME_HEADER, pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
