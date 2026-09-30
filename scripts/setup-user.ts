/**
 * Provision a researcher account.
 *
 *   npm run setup:user
 *   npm run setup:user -- --email you@vit.ac.in --password "…" --name "Your Name"
 *
 * Creates the account in auth.users and links it to a `researcher_master` row,
 * which is what the RLS policies actually check. Doing both in one command
 * matters: an account without a researcher row can sign in and then sees an
 * empty platform, which looks like a data problem and is not.
 *
 * Connects as the database owner (DATABASE_URL) — creating accounts is an
 * administrative operation.
 */

import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

import { randomBytes } from "node:crypto";
import { hashPassword } from "@/lib/auth/password";
import { db, pool } from "@/lib/db";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

/**
 * Default credentials for local development only.
 *
 * Printed on creation so they are never a secret hidden in a file. Against a
 * hosted project the command refuses to use them — see the guard in main().
 */
const LOCAL_DEFAULT_EMAIL = "researcher@vit.example";
const LOCAL_DEFAULT_PASSWORD = "ethnography-local-dev";

function isLocalDatabase(): boolean {
  const url = process.env.DATABASE_URL ?? "";
  return /@(127\.0\.0\.1|localhost|db)[:/]/.test(url);
}

async function main(): Promise<void> {
  const local = isLocalDatabase();

  const email = arg("email") ?? (local ? LOCAL_DEFAULT_EMAIL : undefined);
  const name = arg("name") ?? "Lead Researcher";
  const institution = arg("institution") ?? "VIT";
  const role = (arg("role") ?? "admin") as "researcher" | "reviewer" | "admin";

  if (!email) {
    console.error(
      "This does not look like a local database, so --email is required.\n" +
        "  npm run setup:user -- --email you@example.com --password '…' --name 'Your Name'",
    );
    process.exit(1);
  }

  let password = arg("password");
  if (!password) {
    if (local) {
      password = LOCAL_DEFAULT_PASSWORD;
    } else {
      // Never invent a weak default against a real project. A generated
      // password printed once is safer than a documented constant.
      password = randomBytes(18).toString("base64url");
      console.log(`Generated password: ${password}\n(Store it now — it is not saved anywhere.)\n`);
    }
  } else if (!local && password.length < 12) {
    console.error("Password must be at least 12 characters for a non-local database.");
    process.exit(1);
  }

  // ── Account ───────────────────────────────────────────────────────────────
  //
  // Re-running converges on a working login: an existing account gets the new
  // password rather than an error.
  const account = await db().one<{ id: string; created: boolean }>(
    `insert into auth.users (email, encrypted_password, raw_user_meta_data)
     values ($1, $2, $3::jsonb)
     on conflict (lower(email)) do update set encrypted_password = excluded.encrypted_password
     returning id, (xmax = 0) as created`,
    [email, await hashPassword(password), JSON.stringify({ name, institution })],
  );
  if (!account) throw new Error("could not create the account");
  console.log(account.created ? "Account created." : "Account already existed — password reset.");

  // ── Researcher row ────────────────────────────────────────────────────────
  //
  // The self-registration trigger links a new account to a researcher row; the
  // upsert here also sets the role, which that trigger deliberately never does.
  const researcher = await db().one<{ name: string; role: string }>(
    `insert into researcher_master (email, name, institution, role, auth_user_id, is_active)
     values ($1, $2, $3, $4, $5, true)
     on conflict (email) do update
       set name = excluded.name, institution = excluded.institution, role = excluded.role,
           auth_user_id = excluded.auth_user_id, is_active = true
     returning name, role`,
    [email, name, institution, role, account.id],
  );
  if (!researcher) throw new Error("could not link researcher row");

  console.log(`Researcher linked: ${researcher.name} (${researcher.role})\n`);
  console.log("─".repeat(56));
  console.log(`  URL       http://localhost:3000/login`);
  console.log(`  Email     ${email}`);
  console.log(`  Password  ${password}`);
  console.log("─".repeat(56));

  if (local) {
    console.log("\nLocal development credentials. Do not reuse them anywhere else.");
  }
}

main()
  .then(() => pool().end())
  .catch(async (error) => {
    console.error(error instanceof Error ? error.message : error);
    await pool().end().catch(() => {});
    process.exit(1);
  });
