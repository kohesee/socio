/**
 * Run the research study (pipeline/study.py) over a corpus snapshot.
 *
 *   npm run study                              # data/corpus-real, published
 *   npm run study -- --max-terms 100          # a smaller run
 *   npm run study -- --no-publish             # files only, not the database
 *
 * A thin wrapper around `python -m pipeline.study`: it writes the project's
 * stopword list where the Python side can read it, so both halves filter the
 * same vocabulary, then hands over. See pipeline/study.py for what it reports.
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

// Published to the database for the dashboard's Research page unless asked not
// to, or unless there is no database to publish to.
const noPublish = args.indexOf("--no-publish");
if (noPublish !== -1) args.splice(noPublish, 1);
else if (process.env.DATABASE_URL && !args.includes("--publish")) args.push("--publish");

const stopwords = join(tmpdir(), `lde-stopwords-${process.pid}.json`);
writeFileSync(stopwords, JSON.stringify([...stopwordsFor("register-comparison")]));

// Not $PYTHON: that name is commonly set to something other than an
// interpreter (here, a Scripts directory).
const python = process.env.LDE_PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const result = spawnSync(python, ["-m", "pipeline.study", directory, "--stopwords", stopwords, ...args], {
  stdio: "inherit",
  env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONWARNINGS: "ignore" },
});
if (result.error) console.error(`could not run ${python}: ${result.error.message}`);
process.exit(result.status ?? 1);
