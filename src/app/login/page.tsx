/**
 * Sign-in.
 *
 * Email and password rather than magic links: a viva demonstration cannot
 * depend on reaching an inbox, and the local Supabase stack's mail catcher is
 * one more moving part to explain. `npm run setup:user` provisions the seeded
 * account; anyone else registers at /register.
 */

import { Suspense } from "react";
import Link from "next/link";
import { LoginForm } from "./LoginForm";
import { AuthLayout } from "@/components/shell/AuthLayout";

export const metadata = {
  // `absolute` opts out of the root layout's "%s · Live Digital Ethnography"
  // template, which would otherwise render the suffix twice.
  title: { absolute: "Sign in · Live Digital Ethnography" },
};

export default function LoginPage() {
  return (
    <AuthLayout
      title="Sign in"
      subtitle="Continue to the research console."
      footer={
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          No account yet?{" "}
          <Link href="/register" className="font-medium">
            Register as a researcher
          </Link>
        </p>
      }
    >
      <Suspense fallback={<div className="h-52" />}>
        <LoginForm />
      </Suspense>
    </AuthLayout>
  );
}
