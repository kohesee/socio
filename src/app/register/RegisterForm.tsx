"use client";

/**
 * Researcher registration.
 *
 * The account and its researcher_master row are created together by a trigger
 * on auth.users — see 20260920001400_self_registration.sql. This form therefore
 * makes exactly one call, and there is no window in which an auth user exists
 * without a profile.
 *
 * Name, institution and research area travel in `options.data`. That payload is
 * client-supplied and the trigger treats it as such: it reads only those three
 * descriptive fields and sets role and active status as literals, so nothing
 * typed here can grant privilege.
 *
 * Two outcomes need distinguishing after a successful call. When email
 * confirmation is off (the local stack's default) a session comes back and the
 * console is one redirect away. When it is on, there is no session and the user
 * has to go to their inbox — saying "check your email" in the first case, or
 * silently failing to redirect in the second, are both bad, so the response is
 * inspected rather than assumed.
 */

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";

/** Supabase's own floor. Stated up front rather than discovered on submit. */
const MIN_PASSWORD_LENGTH = 8;

export function RegisterForm() {
  const router = useRouter();

  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [researchArea, setResearchArea] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const [pending, setPending] = useState(false);

  // Checked during render so the mismatch shows as the user types the second
  // password, not after they submit.
  const passwordsDiffer = confirm.length > 0 && password !== confirm;
  const passwordTooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();

    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);

    try {
      const supabase = createClient();
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: {
            name: name.trim(),
            institution: institution.trim(),
            research_area: researchArea.trim(),
          },
        },
      });

      if (signUpError) {
        // Supabase returns a usable message here (weak password, invalid
        // address, rate limit). Unlike sign-in there is no enumeration concern
        // worth suppressing it for: the address is one the visitor just typed
        // as their own, and hiding "already registered" would leave them stuck.
        setError(signUpError.message);
        return;
      }

      if (data.session) {
        // Full reload rather than a client transition, so the proxy sees the new
        // session cookie and the server components render with it.
        router.push("/");
        router.refresh();
        return;
      }

      setAwaitingConfirmation(true);
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message.includes("configuration")
          ? "Supabase is not configured. See .env.example."
          : "Could not reach the authentication service.",
      );
    } finally {
      setPending(false);
    }
  }

  if (awaitingConfirmation) {
    return (
      <div className="flex flex-col gap-4">
        <p className="notice notice-success" role="status">
          Account created. Confirm the address at <strong>{email.trim()}</strong> to
          finish signing in.
        </p>
        <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          Your researcher profile already exists and is linked to this address.
          Nothing further is needed here.
        </p>
        <Link href="/login" className="btn btn-secondary">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="field">
        <label htmlFor="name" className="field-label">
          Full name
        </label>
        <input
          id="name"
          type="text"
          autoComplete="name"
          required
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="input"
          placeholder="Asha Menon"
        />
      </div>

      <div className="field">
        <label htmlFor="institution" className="field-label">
          Institution
        </label>
        <input
          id="institution"
          type="text"
          autoComplete="organization"
          required
          maxLength={160}
          value={institution}
          onChange={(event) => setInstitution(event.target.value)}
          className="input"
          placeholder="Department of Sociology, …"
        />
        <p className="field-hint">
          Colleagues at the same institution can see each other&rsquo;s validations.
        </p>
      </div>

      <div className="field">
        <label htmlFor="research-area" className="field-label">
          Research area{" "}
          <span style={{ color: "var(--text-tertiary)", fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="research-area"
          type="text"
          maxLength={200}
          value={researchArea}
          onChange={(event) => setResearchArea(event.target.value)}
          className="input"
          placeholder="Political discourse, urban governance…"
        />
      </div>

      <div className="field">
        <label htmlFor="email" className="field-label">
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="input"
          placeholder="you@institution.edu"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="field">
          <label htmlFor="password" className="field-label">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="input"
            aria-invalid={passwordTooShort || undefined}
            aria-describedby="password-hint"
          />
          <p className="field-hint" id="password-hint">
            {MIN_PASSWORD_LENGTH} characters or more.
          </p>
        </div>

        <div className="field">
          <label htmlFor="confirm" className="field-label">
            Confirm password
          </label>
          <input
            id="confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            className="input"
            aria-invalid={passwordsDiffer || undefined}
            aria-describedby={passwordsDiffer ? "confirm-error" : undefined}
          />
          {passwordsDiffer ? (
            <p className="field-hint" id="confirm-error" style={{ color: "var(--status-danger)" }}>
              Does not match.
            </p>
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending || passwordsDiffer || passwordTooShort}
        className="btn btn-primary mt-1"
      >
        {pending ? "Creating account…" : "Create account"}
      </button>

      <p className="text-2xs leading-relaxed" style={{ color: "var(--text-tertiary)" }}>
        Registering creates a researcher profile linked to this address. Actions
        you take on findings — validating, withdrawing, running an experiment —
        are recorded against it.
      </p>
    </form>
  );
}
