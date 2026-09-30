"use client";

/**
 * Researcher registration.
 *
 * The account and its researcher_master row are created together by a trigger
 * on auth.users — see 20260920001400_self_registration.sql. This form therefore
 * makes exactly one call (the signUp server action), and there is no window in
 * which an account exists without a profile.
 *
 * Name, institution and research area are client-supplied and the trigger
 * treats them as such: it reads only those three descriptive fields and sets
 * role and active status itself, so nothing typed here can grant privilege.
 */

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { signUp } from "@/app/auth-actions";

/** The server enforces the same floor; stated up front rather than discovered on submit. */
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
      const result = await signUp({
        email,
        password,
        name,
        institution,
        researchArea,
      });

      if (!result.ok) {
        setError(result.message);
        return;
      }

      router.push(result.redirectTo ?? "/");
      router.refresh();
    } catch {
      setError("Could not reach the server. Is the database running?");
    } finally {
      setPending(false);
    }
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
