/**
 * Sign-in.
 *
 * Email and password rather than magic links: a viva demonstration cannot
 * depend on reaching an inbox, and the local Supabase stack's mail catcher is
 * one more moving part to explain. `npm run setup:user` provisions the account.
 */

import { Suspense } from "react";
import { LoginForm } from "./LoginForm";

export const metadata = {
  // `absolute` opts out of the root layout's "%s · Live Digital Ethnography"
  // template, which would otherwise render the suffix twice.
  title: { absolute: "Sign in · Live Digital Ethnography" },
};

export default function LoginPage() {
  return (
    <main
      className="flex min-h-screen items-center justify-center px-4 py-12"
      style={{ background: "var(--surface-base)" }}
    >
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <p className="text-[15px] font-bold tracking-tight" style={{ color: "var(--accent)" }}>
            VIT-IND-13
          </p>
          <h1 className="mt-1 text-[20px] font-semibold" style={{ color: "var(--text-primary)" }}>
            Live Digital Ethnography
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Tracking state rhetoric against grassroots lexicons.
          </p>
        </div>

        <div className="card">
          <div className="card-body">
            <Suspense fallback={<div className="h-48" />}>
              <LoginForm />
            </Suspense>
          </div>
        </div>

        <p
          className="mt-4 text-center text-[11.5px] leading-relaxed"
          style={{ color: "var(--text-tertiary)" }}
        >
          Access is limited to registered researchers. The corpus contains
          political speech collected from public sources and is not
          redistributed.
        </p>
      </div>
    </main>
  );
}
