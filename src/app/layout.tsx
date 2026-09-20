import type { Metadata } from "next";
import "./globals.css";
import { Header } from "@/components/shell/Header";
import { MobileNav, Sidebar } from "@/components/shell/Sidebar";
import { getCurrentUser, isSimulationMode } from "@/lib/auth";

export const metadata: Metadata = {
  title: {
    default: "Live Digital Ethnography",
    template: "%s · Live Digital Ethnography",
  },
  description:
    "VIT-IND-13 — tracking state rhetoric against grassroots lexicons using streaming ingestion, dynamic topic modelling and diachronic semantic shift detection.",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser();
  const simulated = isSimulationMode();

  // The login route renders its own full-page layout. Detecting it by the
  // absence of a user rather than by pathname keeps this a Server Component —
  // reading the pathname here would force the whole shell to the client.
  if (!user) {
    return (
      <html lang="en" suppressHydrationWarning>
        <body>{children}</body>
      </html>
    );
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <div className="flex h-screen flex-col">
          <Header
            researcherName={user.researcher?.name ?? user.email}
            isSimulated={simulated}
          />
          <MobileNav />
          <div className="flex min-h-0 flex-1">
            <Sidebar />
            <main className="min-w-0 flex-1 overflow-y-auto">
              {user.researcher ? (
                children
              ) : (
                <NotRegistered email={user.email} />
              )}
            </main>
          </div>
        </div>
      </body>
    </html>
  );
}

/**
 * A signed-in account with no researcher record.
 *
 * Under RLS this user can read nothing, so every panel would render empty. An
 * empty dashboard reads as "the pipeline has collected nothing", which is a
 * very different and much more alarming conclusion than the truth.
 */
function NotRegistered({ email }: { email: string | null }) {
  return (
    <div className="mx-auto max-w-lg px-6 py-16">
      <div className="card">
        <div className="card-body">
          <h1 className="text-[16px] font-semibold" style={{ color: "var(--text-primary)" }}>
            Account not registered
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {email ? <strong>{email}</strong> : "This account"} is signed in but has no
            researcher record, so the access policies return nothing for it. This
            is not a data problem — the platform has a corpus, you simply cannot
            see it yet.
          </p>
          <p className="mt-3 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            An administrator can register the account with:
          </p>
          <pre
            className="mt-2 overflow-x-auto rounded-md px-3 py-2 text-[12px]"
            style={{ background: "var(--surface-sunken)", color: "var(--text-secondary)" }}
          >
            npm run setup:user -- --email {email ?? "you@example.com"} --name &quot;Your Name&quot;
          </pre>
        </div>
      </div>
    </div>
  );
}
