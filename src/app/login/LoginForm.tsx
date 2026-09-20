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
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="email" className="text-[12px] font-medium" style={{ color: "var(--text-secondary)" }}>
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="rounded-md border px-3 py-2 text-[13px] outline-none"
          style={{
            borderColor: "var(--border-default)",
            background: "var(--surface-base)",
            color: "var(--text-primary)",
          }}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="password" className="text-[12px] font-medium" style={{ color: "var(--text-secondary)" }}>
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="rounded-md border px-3 py-2 text-[13px] outline-none"
          style={{
            borderColor: "var(--border-default)",
            background: "var(--surface-base)",
            color: "var(--text-primary)",
          }}
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-md px-3 py-2 text-[12px]"
          style={{ background: "var(--status-danger-subtle)", color: "var(--status-danger)" }}
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="mt-1 rounded-md px-3 py-2 text-[13px] font-semibold transition-opacity disabled:opacity-60"
        style={{ background: "var(--accent)", color: "#ffffff" }}
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
