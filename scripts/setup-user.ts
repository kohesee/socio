/**
 * Provision a researcher account.
 *
 *   npm run setup:user
 *   npm run setup:user -- --email you@vit.ac.in --password "…" --name "Your Name"
 *
 * Creates the Supabase Auth user and links it to a `researcher_master` row,
 * which is what the RLS policies actually check. Doing both in one command
 * matters: an auth user without a researcher row can sign in and then sees an
 * empty platform, which looks like a data problem and is not.
 *
 * Requires SUPABASE_SERVICE_ROLE_KEY — creating users is an admin operation.
 */

import { randomBytes } from "node:crypto";
import { config as loadEnv } from "dotenv";
import { createAdminClient } from "@/lib/supabase/admin";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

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

function isLocalSupabase(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  return url.includes("127.0.0.1") || url.includes("localhost");
}

async function main(): Promise<void> {
  const local = isLocalSupabase();

  const email = arg("email") ?? (local ? LOCAL_DEFAULT_EMAIL : undefined);
  const name = arg("name") ?? "Lead Researcher";
  const institution = arg("institution") ?? "VIT";
  const role = (arg("role") ?? "admin") as "researcher" | "reviewer" | "admin";

  if (!email) {
    console.error(
      "This looks like a hosted Supabase project, so --email is required.\n" +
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
    console.error("Password must be at least 12 characters for a hosted project.");
    process.exit(1);
  }

  const db = createAdminClient();

  // ── Auth user ─────────────────────────────────────────────────────────────
  let authUserId: string;

  const { data: created, error: createError } = await db.auth.admin.createUser({
    email,
    password,
    // Local development has no real inbox; skipping confirmation avoids sending
    // the operator to the mail catcher for a credential they just chose.
    email_confirm: true,
    user_metadata: { name },
  });

  if (createError) {
    // Already registered: find them and reset the password instead of failing.
    // Re-running this command should converge on a working login, not error.
    const { data: list, error: listError } = await db.auth.admin.listUsers({ perPage: 1000 });
    if (listError) throw new Error(`could not list users: ${listError.message}`);

    const existing = list.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (!existing) throw new Error(`could not create user: ${createError.message}`);

    const { error: updateError } = await db.auth.admin.updateUserById(existing.id, { password });
    if (updateError) throw new Error(`could not reset password: ${updateError.message}`);

    authUserId = existing.id;
    console.log(`Auth user already existed — password reset.`);
  } else {
    authUserId = created.user.id;
    console.log(`Auth user created.`);
  }

  // ── Researcher row ────────────────────────────────────────────────────────
  const { data: researcher, error: upsertError } = await db
    .from("researcher_master")
    .upsert(
      { email, name, institution, role, auth_user_id: authUserId, is_active: true },
      { onConflict: "email" },
    )
    .select("researcher_id, name, role")
    .single();

  if (upsertError) throw new Error(`could not link researcher row: ${upsertError.message}`);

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

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
