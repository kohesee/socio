import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { Header } from "@/components/shell/Header";
import { MobileNav, Sidebar } from "@/components/shell/Sidebar";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser, isSimulationMode } from "@/lib/auth";
import { PATHNAME_HEADER, isPublicPath } from "@/lib/auth/session-cookie";

/**
 * Typefaces.
 *
 * Inter for the interface and JetBrains Mono for figures and identifiers.
 * Both are self-hosted by next/font at build time — no runtime request to a
 * third party, which matters here for two reasons beyond speed: a research
 * platform should not leak its readers to a font CDN, and a viva demonstration
 * should not depend on the venue's network.
 *
 * `display: "swap"` with next/font's generated fallback metrics means text is
 * readable immediately and does not reflow when the webfont arrives.
 */
const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Live Digital Ethnography",
    template: "%s · Live Digital Ethnography",
  },
  description:
    "Tracking state rhetoric against grassroots lexicons using streaming ingestion, dynamic topic modelling and diachronic semantic shift detection.",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser();

  // The proxy only checks that a session cookie exists. A cookie whose session
  // has expired or been signed out gets past it, and is caught here: on a
  // protected path with no verified user, go to sign-in rather than render an
  // analytical page with nothing in it.
  const pathname = (await headers()).get(PATHNAME_HEADER) ?? "/";
  if (!user && !isPublicPath(pathname)) {
    redirect(`/login?next=${encodeURIComponent(pathname)}`);
  }

  // The login and registration routes render their own full-page layout.
  if (!user) {
    return (
      <html lang="en" suppressHydrationWarning className={`${inter.variable} ${jetbrainsMono.variable}`}>
        <body>{children}</body>
      </html>
    );
  }

  const simulated = await isSimulationMode();

  return (
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${jetbrainsMono.variable}`}>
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
          <h1 className="text-lg font-semibold" style={{ color: "var(--text-primary)" }}>
            Account not registered
          </h1>
          <p className="mt-2 text-md leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {email ? <strong>{email}</strong> : "This account"} is signed in but has no
            researcher record, so the access policies return nothing for it. This
            is not a data problem — the platform has a corpus, you simply cannot
            see it yet.
          </p>
          <p className="mt-3 text-md leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            An administrator can register the account with:
          </p>
          <pre
            className="mt-2 overflow-x-auto rounded-md px-3 py-2 text-sm"
            style={{ background: "var(--surface-sunken)", color: "var(--text-secondary)" }}
          >
            npm run setup:user -- --email {email ?? "you@example.com"} --name &quot;Your Name&quot;
          </pre>
        </div>
      </div>
    </div>
  );
}
