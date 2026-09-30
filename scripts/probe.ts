/**
 * Run the analytical core over a corpus snapshot, without the database.
 *
 *   npm run probe                              # data/corpus-real
 *   npm run probe -- data/corpus --skip drift  # the synthetic corpus
 *
 * A thin wrapper around `python -m pipeline.probe`: it writes the project's
 * stopword list where the Python side can read it, so both halves filter the
 * same vocabulary, then hands over. See pipeline/probe.py for what it reports.
 */

import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopwordsFor } from "@/lib/nlp/stopwords";

const args = process.argv.slice(2);
const directory = args[0] && !args[0].startsWith("--") ? args.shift()! : "data/corpus-real";

const stopwords = join(tmpdir(), `lde-stopwords-${process.pid}.json`);
writeFileSync(stopwords, JSON.stringify([...stopwordsFor("register-comparison")]));

// Not $PYTHON: that name is commonly set to something other than an
// interpreter (here, a Scripts directory).
const python = process.env.LDE_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const result = spawnSync(python, ["-m", "pipeline.probe", directory, "--stopwords", stopwords, ...args], {
  stdio: "inherit",
  env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONWARNINGS: "ignore" },
});
if (result.error) console.error(`could not run ${python}: ${result.error.message}`);
process.exit(result.status ?? 1);
