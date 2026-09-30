"use server";

/**
 * Sign-in, registration and sign-out.
 *
 * Server actions, so passwords go from the form to this code over the page's
 * own connection and never to a third-party auth service. Accounts live in
 * auth.users; creating one fires the self-registration trigger, which creates
 * the linked researcher_master row in the same transaction — there is no
 * window in which an account exists without a profile.
 */

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { createSession, destroySession } from "@/lib/auth/session";

export interface AuthResult {
  ok: boolean;
  message: string;
  /** Where to go on success. The form navigates, so the new cookie is sent. */
  redirectTo?: string;
}

/** Not exported: a "use server" module may export only async functions. */
const MIN_PASSWORD_LENGTH = 8;

/** Only same-site paths, so `?next=` cannot bounce a signed-in user off-site. */
function safeNext(next: string | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export async function signIn(email: string, password: string, next?: string): Promise<AuthResult> {
  const account = await db().one<{ id: string; encrypted_password: string }>(
    "select id, encrypted_password from auth.users where lower(email) = lower($1)",
    [email.trim()],
  );

  // One message for both "no such account" and "wrong password": telling an
  // anonymous visitor which addresses are registered researchers is an
  // enumeration oracle there is no reason to provide. The hash is still
  // computed for an unknown address so the two cases take similar time.
  const valid = account
    ? await verifyPassword(password, account.encrypted_password)
    : (await verifyPassword(password, await hashPassword("timing-equaliser")), false);

  if (!account || !valid) return { ok: false, message: "Those credentials were not accepted." };

  await createSession(account.id);
  return { ok: true, message: "Signed in.", redirectTo: safeNext(next) };
}

export async function signUp(input: {
  email: string;
  password: string;
  name: string;
  institution: string;
  researchArea: string;
}): Promise<AuthResult> {
  const email = input.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, message: "That does not look like an email address." };
  }
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, message: `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.` };
  }

  // Name, institution and research area are client-supplied and the trigger
  // treats them as such: it reads only these descriptive fields and sets role
  // and active status itself, so nothing typed here can grant privilege.
  let userId: string;
  try {
    const created = await db().one<{ id: string }>(
      `insert into auth.users (email, encrypted_password, raw_user_meta_data)
       values ($1, $2, $3::jsonb)
       returning id`,
      [
        email,
        await hashPassword(input.password),
        JSON.stringify({
          name: input.name.trim(),
          institution: input.institution.trim(),
          research_area: input.researchArea.trim(),
        }),
      ],
    );
    userId = created!.id;
  } catch (error) {
    // Unlike sign-in there is no enumeration concern worth hiding this for:
    // the address is one the visitor just typed as their own.
    if (error instanceof Error && /auth_users_email_idx|duplicate key/.test(error.message)) {
      return { ok: false, message: "An account with that email already exists. Sign in instead." };
    }
    return { ok: false, message: "Could not create the account." };
  }

  await createSession(userId);
  return { ok: true, message: "Account created.", redirectTo: "/" };
}

export async function signOut(): Promise<void> {
  await destroySession();
  redirect("/login");
}
