/**
 * Researcher registration.
 *
 * Pairs with /login and shares its frame. The account and the researcher_master
 * row are created together by a trigger on auth.users, so this page needs no
 * privileged write of its own — see 20260920001400_self_registration.sql.
 */

import Link from "next/link";
import { RegisterForm } from "./RegisterForm";
import { AuthLayout } from "@/components/shell/AuthLayout";

export const metadata = {
  title: { absolute: "Register · Live Digital Ethnography" },
};

export default function RegisterPage() {
  return (
    <AuthLayout
      title="Register as a researcher"
      subtitle="Create an account to read the analysis and sign off on findings."
      footer={
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          Already registered?{" "}
          <Link href="/login" className="font-medium">
            Sign in
          </Link>
        </p>
      }
    >
      <RegisterForm />
    </AuthLayout>
  );
}
