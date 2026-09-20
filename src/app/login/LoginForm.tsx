"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next") ?? "/";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);

    try {
      const supabase = createClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInError) {
        // Deliberately not distinguishing "no such account" from "wrong
        // password": telling an anonymous visitor which emails are registered
        // researchers is an enumeration oracle we have no reason to provide.
        setError("Those credentials were not accepted.");
        return;
      }

      // Full reload rather than a client transition, so the middleware sees the
      // new session cookie and the server components re-render with it.
      router.push(next);
      router.refresh();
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

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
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

      <div className="field">
        <label htmlFor="password" className="field-label">
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="input"
        />
      </div>

      {error ? (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      ) : null}

      <button type="submit" disabled={pending} className="btn btn-primary mt-1">
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
