/**
 * Route smoke test.
 *
 *   npm run smoke            against http://localhost:3000
 *   npm run smoke -- --base https://…
 *
 * Signs in with the development researcher account through the Supabase SDK,
 * then requests every route with that session and asserts each one renders and
 * contains the content it is supposed to. Catches the class of failure that
 * neither `tsc` nor `next build` can see: a server component that type-checks,
 * compiles, and then throws at request time because a query returned a shape it
 * did not expect.
 *
 * Content assertions rather than bare status codes, because a Next.js error
 * boundary returns 200 with an apology in the body. A test that only checks the
 * status would pass on every one of them.
 */

import { config as loadEnv } from "dotenv";
import { createServerClient } from "@supabase/ssr";
import { AUTH_STORAGE_KEY } from "@/lib/supabase/internal-url";
import { isAdmissiblePhrase } from "@/lib/nlp/phrases";
import { auditStylesheet } from "./palette-audit";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const BASE_URL = arg("base", "http://localhost:3000");
const EMAIL = arg("email", process.env.SMOKE_EMAIL ?? "researcher@vit.example");
const PASSWORD = arg("password", process.env.SMOKE_PASSWORD ?? "ethnography-local-dev");

interface RouteCheck {
  path: string;
  /** Strings that must all be present in the rendered HTML. */
  expect: string[];
  /** Strings that must NOT be present — error-boundary text, mostly. */
  reject?: string[];
}

const ROUTES: RouteCheck[] = [
  {
    path: "/",
    expect: ["Live Digital Ethnography", "Topic evolution", "Ethical controls", "Narrative gap"],
  },
  { path: "/streams", expect: ["Live Streams", "Stage log"] },
  { path: "/topics", expect: ["Topic Evolution", "How to read it"] },
  { path: "/drift", expect: ["Semantic Drift", "Appeared with", "Now appears with", "Beyond noise"] },
  {
    path: "/narrative-gap",
    expect: [
      "State vs Grassroots",
      // The per-subject comparison is the page's headline panel; its absence
      // would mean the align stage produced nothing and the page silently fell
      // back to the coarse global rankings.
      "What each side is actually saying",
      "Officials say",
      // The stated finding, not just the evidence. This panel twice shipped
      // showing word lists with no conclusion attached, so the assertion is on
      // a phrase that only appears when a contrast sentence rendered — the
      // vocabulary alone passing is the exact regression worth catching.
      "vocabulary on this subject",
    ],
  },
  { path: "/audit", expect: ["Research Audit"] },
  { path: "/search?q=water", expect: ["water"] },
];

/**
 * Next.js renders a runtime failure into the page rather than returning a 500,
 * so the status code alone cannot distinguish a working page from a crashed one.
 *
 * These markers are matched against the *rendered DOM* with the RSC flight
 * payload stripped out. That matters: Next inlines the not-found and error
 * route text into the flight payload of every page, so matching against the raw
 * response would flag every healthy page as broken.
 */
const ERROR_MARKERS = [
  "Application error: a",
  "a client-side exception has occurred",
  "Unhandled Runtime Error",
  "Internal Server Error",
];

/**
 * Strip `<script>` blocks to leave the server-rendered DOM.
 *
 * Content only present in the flight payload means SSR bailed out and the
 * browser will render it client-side instead — which usually indicates a query
 * threw during the server render. That is exactly the failure this test exists
 * to catch, so the assertions run against the DOM, not the whole response.
 */
function serverRenderedDom(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/g, "");
}

async function main(): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set.");
    process.exit(1);
  }

  console.log(`Smoke testing ${BASE_URL} as ${EMAIL}\n`);

  // ── Sign in and capture the session ───────────────────────────────────────
  //
  // Signed in through @supabase/ssr itself, with an in-memory cookie jar, so the
  // cookies sent below are exactly the ones the library would set in a browser.
  // The previous version rebuilt the cookie by hand (`base64-` + standard
  // base64 of the session) and every route rejected it: the library encodes
  // base64url and chunks large values, and a hand-built imitation drifts from
  // that whenever the library changes.
  const jar = new Map<string, string>();
  const supabase = createServerClient(url, anonKey, {
    // The app's fixed storage key (see internal-url.ts). The default key is
    // derived from the URL host and is not the cookie the proxy reads.
    auth: { storageKey: AUTH_STORAGE_KEY },
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });

  const { data: auth, error: signInError } = await supabase.auth.signInWithPassword({
    email: EMAIL,
    password: PASSWORD,
  });

  if (signInError || !auth.session) {
    console.error(
      `Could not sign in: ${signInError?.message ?? "no session returned"}\n` +
        `Run \`npm run setup:user\` first.`,
    );
    process.exit(1);
  }

  // Driving the real middleware and the real RLS path, rather than a mocked
  // session that would exercise neither.
  const cookieName = [...jar.keys()].join(", ") || "(none set)";
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  // ── Check each route ──────────────────────────────────────────────────────
  let failures = 0;

  for (const route of ROUTES) {
    const target = `${BASE_URL}${route.path}`;

    try {
      const response = await fetch(target, {
        headers: { cookie, "user-agent": "lde-smoke-test" },
        redirect: "manual",
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location") ?? "?";
        console.log(`  FAIL  ${route.path.padEnd(24)} redirected to ${location}`);
        if (location.includes("/login")) {
          console.log(`        The session cookie was not accepted. Cookie name tried: ${cookieName}`);
        }
        failures++;
        continue;
      }

      if (!response.ok) {
        console.log(`  FAIL  ${route.path.padEnd(24)} HTTP ${response.status}`);
        failures++;
        continue;
      }

      const html = await response.text();
      const dom = serverRenderedDom(html);

      const errorMarker = ERROR_MARKERS.find((marker) => dom.includes(marker));
      if (errorMarker) {
        console.log(`  FAIL  ${route.path.padEnd(24)} rendered an error page ("${errorMarker}")`);
        failures++;
        continue;
      }

      const missing = route.expect.filter((needle) => !dom.includes(needle));
      if (missing.length > 0) {
        console.log(
          `  FAIL  ${route.path.padEnd(24)} missing expected content: ${missing.join(", ")}`,
        );
        failures++;
        continue;
      }

      const forbidden = (route.reject ?? []).filter((needle) => dom.includes(needle));
      if (forbidden.length > 0) {
        console.log(`  FAIL  ${route.path.padEnd(24)} contained: ${forbidden.join(", ")}`);
        failures++;
        continue;
      }

      console.log(
        `  ok    ${route.path.padEnd(24)} ${(dom.length / 1024).toFixed(0)} KB server-rendered`,
      );
    } catch (error) {
      console.log(
        `  FAIL  ${route.path.padEnd(24)} ${error instanceof Error ? error.message : String(error)}`,
      );
      failures++;
    }
  }

  // ── No analytical table may be readable without a session ────────────────
  //
  // The migration guards this structurally, but a policy can also be written
  // permissively by accident. This checks the actual HTTP surface with nothing
  // but the publishable key — which is what an attacker has, since it ships in
  // the browser bundle.
  //
  // `topic_register_vocabulary` is listed first because it shipped readable:
  // the policy was added and the ALTER that enables RLS was not, so the policy
  // had no effect and anonymous requests returned rows.
  const PROTECTED_TABLES = [
    "topic_register_vocabulary",
    "digital_content_master",
    "grassroot_lexicon_master",
    "semantic_shift_analysis",
    "topic_master",
    "cultural_knowledge_node",
    "researcher_master",
    "ingestion_queue",
    "digital_ethnography_analytics",
  ];

  for (const table of PROTECTED_TABLES) {
    const response = await fetch(
      `${url}/rest/v1/${table}?select=*&limit=1`,
      { headers: { apikey: anonKey } },
    );

    // A 401/403 is fine; so is 200 with an empty array, which is what RLS
    // produces for a role no policy admits.
    let leaked = false;
    if (response.ok) {
      const body = await response.json().catch(() => []);
      leaked = Array.isArray(body) && body.length > 0;
    }

    if (leaked) {
      console.log(`  FAIL  ${`anon read ${table}`.padEnd(24)} returned rows without a session`);
      failures++;
    } else {
      console.log(`  ok    ${`anon read ${table}`.padEnd(24)} refused`);
    }
  }

  // ── Unauthenticated access must be refused ────────────────────────────────
  const anonymous = await fetch(`${BASE_URL}/`, { redirect: "manual" });
  const redirectsToLogin =
    anonymous.status >= 300 &&
    anonymous.status < 400 &&
    (anonymous.headers.get("location") ?? "").includes("/login");

  if (redirectsToLogin) {
    console.log(`  ok    ${"/ (anonymous)".padEnd(24)} redirected to /login`);
  } else {
    console.log(`  FAIL  ${"/ (anonymous)".padEnd(24)} was not redirected to /login`);
    failures++;
  }

  // ── Phrase admissibility ────────────────────────────────────────
  //
  // Not an HTTP check, but the same job: every term in the reject list below
  // reached the knowledge graph as a named concept at some point, and each was
  // shown on the dashboard as though the platform believed it was a thing
  // people discuss. The rules excluding them are heuristics over word lists, so
  // they are exactly what regresses silently when the lists are next edited.
  //
  // The keep list matters as much as the reject list: `water supply` is one of
  // the most important terms in this corpus, and the obvious way to write the
  // adverb rule — reject anything ending in -ly — deletes it.
  const PHRASES_KEPT = [
    "water supply", "family card", "weekly rally", "daily wage", "muster roll",
    "water storage", "grievance module", "vocational centre", "bypass project",
    "assembly constituency", "early payment", "reply letter",
    "commercial vehicles", "toll plaza", "freight traffic",
    "occupancy certificate", "workforce readiness", "urban development",
    "highway corridor",
  ];
  const PHRASES_REJECTED = [
    "gateway differently", "account differently", "pressure differently",
    "detour adds", "adds forty", "buses skip", "autos refuse", "motor runs",
    "loops forever", "roll shows", "contact please", "cut without",
    "digging started", "carries freight", "plaza underwent", "congestion near",
    "letter mentions", "app crashes", "upload fails", "forty minutes",
    "third week",
  ];

  const lost = PHRASES_KEPT.filter((t) => !isAdmissiblePhrase(t));
  const admitted = PHRASES_REJECTED.filter((t) => isAdmissiblePhrase(t));

  if (lost.length === 0 && admitted.length === 0) {
    console.log(
      `  ok    ${"phrase rules".padEnd(24)} ${PHRASES_KEPT.length} kept, ${PHRASES_REJECTED.length} rejected`,
    );
  } else {
    for (const t of lost) {
      console.log(`  FAIL  ${"phrase rules".padEnd(24)} rejected a real phrase: ${t}`);
    }
    for (const t of admitted) {
      console.log(`  FAIL  ${"phrase rules".padEnd(24)} admitted a fragment: ${t}`);
    }
    failures += lost.length + admitted.length;
  }

  // ── Palette guarantees ────────────────────────────────────────
  //
  // The old stylesheet promised that the two register colours "differ in
  // lightness, so they survive greyscale printing". They differed by 1.7 L*,
  // which is invisible. Nothing was checking, so the sentence sat there being
  // wrong. Writing a fresh set of promises in a comment would repeat that, so
  // they are measured here instead — see scripts/palette-audit.ts.
  const paletteChecks = auditStylesheet();
  const paletteFailures = paletteChecks.filter((c) => !c.ok);

  if (paletteFailures.length === 0) {
    console.log(
      `  ok    ${"palette".padEnd(24)} ${paletteChecks.length} guarantees hold (contrast, dichromacy, greyscale)`,
    );
  } else {
    for (const check of paletteFailures) {
      console.log(`  FAIL  ${"palette".padEnd(24)} ${check.label} — ${check.detail}`);
    }
    failures += paletteFailures.length;
  }

  console.log(
    `\n${failures === 0 ? "All checks passed." : `${failures} check(s) failed.`}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
