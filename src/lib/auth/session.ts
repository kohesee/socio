/**
 * Database sessions.
 *
 * The browser holds a random 256-bit token in an httpOnly cookie; the database
 * holds only its SHA-256. A copy of the sessions table therefore cannot be
 * replayed as a cookie, and signing out deletes the row, which ends the session
 * everywhere at once — something a signed stateless cookie cannot do.
 *
 * The proxy only checks that the cookie is present (an optimistic check, as
 * the Next.js authentication guide recommends); every server render verifies it
 * against this table through getCurrentUser().
 */

import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { SESSION_COOKIE } from "./session-cookie";

export { SESSION_COOKIE };

const SESSION_DAYS = 7;

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);

  await db().transaction(async (tx) => {
    // Housekeeping on sign-in rather than on a timer: expired rows are only
    // ever read by a lookup that already ignores them.
    await tx.query("delete from auth.sessions where user_id = $1 and expires_at < now()", [userId]);
    await tx.query(
      "insert into auth.sessions (token_hash, user_id, expires_at) values ($1, $2, $3)",
      [digest(token), userId, expiresAt.toISOString()],
    );
    await tx.query("update auth.users set last_sign_in_at = now() where id = $1", [userId]);
  });

  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    // Secure only in production: local development is plain http, and a
    // secure cookie on http://localhost is silently dropped by some browsers.
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

/** The account the request's session belongs to, or null. */
export async function sessionUserId(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const row = await db().one<{ user_id: string }>(
    "select user_id from auth.sessions where token_hash = $1 and expires_at > now()",
    [digest(token)],
  );
  return row?.user_id ?? null;
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await db().query("delete from auth.sessions where token_hash = $1", [digest(token)]);
  store.delete(SESSION_COOKIE);
}
