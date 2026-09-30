/**
 * The session cookie's name, alone in a module so the proxy can import it
 * without pulling in the database driver.
 */
export const SESSION_COOKIE = "lde_session";

/** Request header the proxy uses to tell the layout which path is rendering. */
export const PATHNAME_HEADER = "x-lde-pathname";

/** Routes reachable without a session. */
export const PUBLIC_PATHS = ["/login", "/register"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
