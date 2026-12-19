#!/usr/bin/env node
/**
 * Gate WebAssembly resource regressions per contract entrypoint.
 *
 * Compares the WASM artifacts of the current build against a baseline build
 * (e.g. the PR base branch) and fails when a contract:
 *
 *   - grows beyond the allowed tolerance (bytes and/or percent), or
 *   - loses an exported entrypoint (ABI break), or
 *   - changes its exported entrypoint set in a way flagged by --strict-abi.
 *
 * Entrypoints are the function exports in each contract's WASM export
 * section — the surface clients and the Soroban host invoke.
 *
 * Usage:
 *   node scripts/repo/check-wasm-budget.mjs \
 *     --current <dir-of-.wasm> --baseline <dir-of-.wasm> \
 *     [--max-growth-bytes N] [--max-growth-pct P] [--strict-abi] \
 *     [--budget contracts/wasm_budget.json] [--json <out>]
 *
 * Exit 0 = no regressions, 1 = regression detected, 2 = usage/io error.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// ─── args ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function argValue(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
const hasFlag = (f) => args.includes(f);

const currentDir = argValue("--current");
const baselineDir = argValue("--baseline");
const budgetFile = argValue("--budget");
const jsonOut = argValue("--json");
const strictAbi = hasFlag("--strict-abi");
let maxGrowthBytes = Number(argValue("--max-growth-bytes") ?? 2048);
let maxGrowthPct = Number(argValue("--max-growth-pct") ?? 1.0);

if (!currentDir || !baselineDir) {
  console.error(
    "Usage: check-wasm-budget.mjs --current <dir> --baseline <dir> " +
      "[--max-growth-bytes N] [--max-growth-pct P] [--strict-abi] [--budget file] [--json out]"
  );
  process.exit(2);
}
if (!fs.existsSync(currentDir) || !fs.existsSync(baselineDir)) {
  console.error(`Missing artifact dir: ${!fs.existsSync(currentDir) ? currentDir : baselineDir}`);
  process.exit(2);
}

// Optional absolute budget file may tighten (or set) the tolerance.
let budgetDefaults = {};
if (budgetFile && fs.existsSync(budgetFile)) {
  const budget = JSON.parse(fs.readFileSync(budgetFile, "utf8"));
  budgetDefaults = budget.defaults ?? {};
  maxGrowthBytes = budgetDefaults.maxGrowthBytes ?? maxGrowthBytes;
  maxGrowthPct = budgetDefaults.maxGrowthPct ?? maxGrowthPct;
}

// ─── minimal WASM export-section parser ──────────────────────────────────────
function readLeb128(buf, off) {
  let result = 0;
  let shift = 0;
  for (;;) {
    const b = buf[off++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 35) throw new Error("LEB128 overflow");
  }
  return [result >>> 0, off];
}

/**
 * Return sorted list of exported function names (the contract entrypoints).
 * Returns null if the file is not a parseable WASM module.
 */
export function wasmEntrypoints(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 8 || buf.readUInt32LE(0) !== 0x6d736100) return null; // \0asm
  let off = 8;
  const entrypoints = [];
  while (off < buf.length) {
    const sectionId = buf[off++];
    const [sectionSize, afterSize] = readLeb128(buf, off);
    off = afterSize;
    const sectionEnd = off + sectionSize;
    if (sectionId === 7) {
      // Export section: vec(export) of { name, kind, index }
      let p = off;
      const [count, p1] = readLeb128(buf, p);
      p = p1;
      for (let i = 0; i < count; i++) {
        const [nameLen, p2] = readLeb128(buf, p);
        p = p2;
        const name = buf.subarray(p, p + nameLen).toString("utf8");
        p += nameLen;
        const kind = buf[p++];
        const [, p3] = readLeb128(buf, p);
        p = p3;
        if (kind === 0) entrypoints.push(name); // 0 = function export
      }
      break;
    }
    off = sectionEnd;
  }
  return entrypoints.sort();
}

// ─── collect artifacts ───────────────────────────────────────────────────────
function collect(dir) {
  const out = new Map();
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".wasm")).sort()) {
    const contract = name.slice(0, -".wasm".length);
    const file = path.join(dir, name);
    out.set(contract, {
      bytes: fs.statSync(file).size,
      entrypoints: wasmEntrypoints(file) ?? [],
    });
  }
  return out;
}

const current = collect(currentDir);
const baseline = collect(baselineDir);

// ─── compare ─────────────────────────────────────────────────────────────────
const violations = [];
const warnings = [];
const rows = [];

const contracts = new Set([...current.keys(), ...baseline.keys()]);
for (const contract of [...contracts].sort()) {
  const cur = current.get(contract);
  const base = baseline.get(contract);

  if (!cur) {
    warnings.push(`${contract}: present in baseline but missing from current build (removed?)`);
    rows.push({ contract, status: "removed", baselineBytes: base.bytes, currentBytes: null });
    continue;
  }
  if (!base) {
    warnings.push(`${contract}: new contract not present in baseline (${cur.bytes} bytes)`);
    rows.push({ contract, status: "added", baselineBytes: null, currentBytes: cur.bytes });
    continue;
  }

  const delta = cur.bytes - base.bytes;
  const deltaPct = base.bytes === 0 ? 0 : (delta / base.bytes) * 100;
  const allowedBytes = Math.max(maxGrowthBytes, (base.bytes * maxGrowthPct) / 100);

  const removedEntrypoints = base.entrypoints.filter((e) => !cur.entrypoints.includes(e));
  const addedEntrypoints = cur.entrypoints.filter((e) => !base.entrypoints.includes(e));

  let status = "ok";
  if (delta > allowedBytes) {
    status = "size-regression";
    violations.push(
      `${contract}: WASM grew ${delta} bytes (${deltaPct.toFixed(2)}%) ` +
        `from ${base.bytes} to ${cur.bytes}; allowed +${Math.floor(allowedBytes)} bytes`
    );
  }
  if (removedEntrypoints.length > 0) {
    status = "entrypoint-removed";
    violations.push(
      `${contract}: removed entrypoint(s): ${removedEntrypoints.join(", ")}`
    );
  }
  if (strictAbi && addedEntrypoints.length > 0) {
    status = "entrypoint-added";
    violations.push(
      `${contract}: --strict-abi: new entrypoint(s): ${addedEntrypoints.join(", ")}`
    );
  }
  if (addedEntrypoints.length > 0 && status === "ok") {
    warnings.push(`${contract}: added entrypoint(s): ${addedEntrypoints.join(", ")}`);
  }

  rows.push({
    contract,
    status,
    baselineBytes: base.bytes,
    currentBytes: cur.bytes,
    deltaBytes: delta,
    deltaPct: Number(deltaPct.toFixed(3)),
    baselineEntrypoints: base.entrypoints.length,
    currentEntrypoints: cur.entrypoints.length,
    removedEntrypoints,
    addedEntrypoints,
  });
}

// ─── report ──────────────────────────────────────────────────────────────────
console.log("\n=== WASM resource gate (per contract entrypoint) ===");
console.log(
  `Tolerance: +${maxGrowthBytes} bytes or +${maxGrowthPct}% (whichever is larger)\n`
);
console.log(
  "Contract".padEnd(24) +
    "Baseline".padStart(10) +
    "Current".padStart(10) +
    "Delta".padStart(10) +
    "  Entrypoints"
);
for (const r of rows) {
  const ep =
    r.baselineEntrypoints != null
      ? `${r.baselineEntrypoints}→${r.currentEntrypoints}`
      : "-";
  console.log(
    r.contract.padEnd(24) +
      String(r.baselineBytes ?? "-").padStart(10) +
      String(r.currentBytes ?? "-").padStart(10) +
      (r.deltaBytes != null ? `${r.deltaBytes >= 0 ? "+" : ""}${r.deltaBytes}` : "-").padStart(10) +
      `  ${ep}  [${r.status}]`
  );
}
for (const w of warnings) console.log(`⚠ ${w}`);
for (const v of violations) console.log(`✗ ${v}`);

if (jsonOut) {
  fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
  fs.writeFileSync(
    jsonOut,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        tolerance: { maxGrowthBytes, maxGrowthPct },
        rows,
        violations,
        warnings,
      },
      null,
      2
    )
  );
}

if (violations.length > 0) {
  console.error(`\n${violations.length} WASM resource regression(s) detected.`);
  process.exit(1);
}
console.log(`\nNo WASM resource regressions (${rows.length} contract(s) checked).`);
