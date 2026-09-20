/**
 * Drift diagnostics.
 *
 * Prints the full drift ranking for the two most recent complete windows, plus
 * the nearest neighbours of a named term in each. Use it to check that a known
 * shift is being detected, and to see what the detector thinks a term means
 * before and after.
 *
 *   npx tsx scripts/diagnose-drift.ts gateway
 */

import { config as loadEnv } from "dotenv";
import { alignEmbeddings, embedWindow, measureDrift, nearestNeighbours } from "@/lib/nlp/embeddings";
import { sentences, tokenStrings } from "@/lib/nlp/tokenize";
import { stopwordsFor } from "@/lib/nlp/stopwords";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadConfig, toDateString, windowEnd, windowStart } from "@/lib/pipeline/context";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

async function loadWindow(
  db: ReturnType<typeof createAdminClient>,
  start: Date,
  end: Date,
): Promise<{ sentences: string[][]; documents: number }> {
  const stopwords = stopwordsFor("register-comparison");
  const out: string[][] = [];
  let documents = 0;

  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db
      .from("digital_content_master")
      .select("content_text")
      .gte("publish_date", start.toISOString())
      .lt("publish_date", end.toISOString())
      .not("processed_at", "is", null)
      .range(offset, offset + 999);

    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;

    for (const row of data) {
      documents++;
      for (const sentence of sentences(row.content_text)) {
        const tokens = tokenStrings(sentence, { extraStopwords: stopwords });
        if (tokens.length >= 3) out.push(tokens);
      }
    }
    if (data.length < 1000) break;
  }

  return { sentences: out, documents };
}

async function main(): Promise<void> {
  const target = process.argv[2] ?? "gateway";
  const db = createAdminClient();
  const config = loadConfig();
  const { windowDays } = config;

  const live = windowStart(new Date(), windowDays);
  const currentStart = new Date(live.getTime() - windowDays * 86_400_000);
  const currentEnd = windowEnd(currentStart, windowDays);
  const baselineStart = new Date(currentStart.getTime() - windowDays * 86_400_000);

  console.log(`baseline window : ${toDateString(baselineStart)} → ${toDateString(currentStart)}`);
  console.log(`current window  : ${toDateString(currentStart)} → ${toDateString(currentEnd)}\n`);

  const [baselineText, currentText] = await Promise.all([
    loadWindow(db, baselineStart, currentStart),
    loadWindow(db, currentStart, currentEnd),
  ]);

  console.log(
    `baseline: ${baselineText.documents} documents, ${baselineText.sentences.length} sentences`,
  );
  console.log(
    `current : ${currentText.documents} documents, ${currentText.sentences.length} sentences\n`,
  );

  const minCount = Math.max(3, Math.floor(config.minDriftOccurrences / 2));

  const baseline = embedWindow(baselineText.sentences, baselineStart, currentStart, { minCount });
  const current = embedWindow(currentText.sentences, currentStart, currentEnd, { minCount });

  console.log(`baseline vocabulary: ${baseline.terms.length} terms`);
  console.log(`current vocabulary : ${current.terms.length} terms`);

  const shared = current.terms.filter((t) => baseline.index.has(t));
  console.log(`shared anchors     : ${shared.length}\n`);

  const aligned = alignEmbeddings(baseline, current);
  const measurements = measureDrift(baseline, aligned, config.minDriftOccurrences);

  console.log(`── Top 20 drifting terms ${"─".repeat(40)}`);
  for (const [rank, m] of measurements.slice(0, 20).entries()) {
    const marker = m.term === target ? " ←" : "";
    console.log(
      `${String(rank + 1).padStart(3)}. ${m.term.padEnd(24)} ` +
        `${m.score.toFixed(4)}   ${String(m.baselineCount).padStart(4)} → ` +
        `${String(m.currentCount).padStart(4)}${marker}`,
    );
  }

  const targetRank = measurements.findIndex((m) => m.term === target);
  console.log(`\n── "${target}" ${"─".repeat(52)}`);

  if (targetRank === -1) {
    const inBaseline = baseline.counts.get(target) ?? 0;
    const inCurrent = aligned.counts.get(target) ?? 0;
    console.log(
      `not ranked. baseline occurrences ${inBaseline}, current ${inCurrent} ` +
        `(threshold ${config.minDriftOccurrences} in both).`,
    );
  } else {
    const m = measurements[targetRank];
    console.log(
      `rank ${targetRank + 1} of ${measurements.length} · score ${m.score.toFixed(4)} · ` +
        `${m.baselineCount} → ${m.currentCount} occurrences`,
    );
  }

  console.log(`\nbaseline neighbours:`);
  for (const n of nearestNeighbours(baseline, target, 10)) {
    console.log(`  ${n.similarity.toFixed(3)}  ${n.term}`);
  }

  console.log(`\ncurrent neighbours:`);
  for (const n of nearestNeighbours(aligned, target, 10)) {
    console.log(`  ${n.similarity.toFixed(3)}  ${n.term}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
