#!/usr/bin/env node
/**
 * Replay retained differential-fuzz cases from contracts/fuzz_corpus/.
 *
 * Each *.jsonl record pins (contract package, seed, steps). The script
 * replays them via the engine's deterministic reproduction knobs:
 *
 *   FUZZ_SEED=<seed> FUZZ_STEPS=<steps> \
 *     cargo test --manifest-path contracts/Cargo.toml -p <pkg> test_diff_fuzz
 *
 * Exit code 0 when every retained case passes (or the corpus is empty),
 * 1 when any case still diverges or cannot be replayed.
 *
 * Usage:
 *   node scripts/replay-fuzz-corpus.mjs [--list] [--corpus <dir>]
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const corpusIdx = args.indexOf("--corpus");
const corpusDir =
  corpusIdx >= 0
    ? path.resolve(args[corpusIdx + 1])
    : path.join(repoRoot, "contracts", "fuzz_corpus");

function* iterCases(dir) {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort()) {
    const pkg = file.slice(0, -".jsonl".length);
    const seen = new Set();
    for (const [i, line] of readFileSync(path.join(dir, file), "utf8").split(/\r?\n/).entries()) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        console.error(`✗ ${file}:${i + 1} malformed JSON — skipped`);
        continue;
      }
      if (typeof rec.seed !== "number" || typeof rec.steps !== "number") {
        console.error(`✗ ${file}:${i + 1} missing seed/steps — skipped`);
        continue;
      }
      const key = `${rec.seed}:${rec.steps}`;
      if (seen.has(key)) continue; // duplicate retained records replay once
      seen.add(key);
      yield { pkg, seed: rec.seed, steps: rec.steps, divergence: rec.divergence ?? "", file, line: i + 1 };
    }
  }
}

const cases = [...iterCases(corpusDir)];

if (cases.length === 0) {
  console.log("No retained fuzz cases — nothing to replay.");
  process.exit(0);
}

console.log(`Retained fuzz cases: ${cases.length}`);
for (const c of cases) {
  console.log(`  ${c.pkg} seed=${c.seed} steps=${c.steps} (${c.file}:${c.line})`);
}
if (listOnly) process.exit(0);

let failures = 0;
for (const c of cases) {
  console.log(`\n▶ Replaying ${c.pkg} seed=${c.seed} steps=${c.steps}`);
  const res = spawnSync(
    "cargo",
    [
      "test",
      "--manifest-path",
      path.join("contracts", "Cargo.toml"),
      "-p",
      c.pkg,
      "test_diff_fuzz",
      "--",
      "--test-threads=1",
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, FUZZ_SEED: String(c.seed), FUZZ_STEPS: String(c.steps) },
      stdio: "inherit",
    }
  );
  if (res.error) {
    console.error(`✗ ${c.pkg}: failed to spawn cargo — ${res.error.message}`);
    failures++;
  } else if (res.status !== 0) {
    console.error(`✗ ${c.pkg} seed=${c.seed}: retained case still diverges`);
    failures++;
  } else {
    console.log(`✓ ${c.pkg} seed=${c.seed}: passed`);
  }
}

if (failures > 0) {
  console.error(`\n${failures}/${cases.length} retained fuzz case(s) still failing.`);
  process.exit(1);
}
console.log(`\nAll ${cases.length} retained fuzz case(s) pass.`);
