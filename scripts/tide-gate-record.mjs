#!/usr/bin/env node
// Record a change-level gate receipt by ACTUALLY running its acceptance.yaml.
//
// `tide blueprint` reads gate verdicts from the old wave ledger (`task.gate*`
// events + `wave_reviews`). New workstream / sprint runs live in `~/.facet/sprint/*.json`
// and never write that ledger, so an implemented change with real, repeatable
// acceptance commands still showed "未判" on the board. This script closes the
// gap without inventing evidence: every `command-succeeds` scenario is executed
// in the repo, exit 0 = pass, anything else = fail; the receipt is written to
// `~/.facet/blueprint-gate-receipts.json` (TIDE_GATE_RECEIPTS overrides) and
// merged into the board's execution face by `tide-blueprint.mjs`.
//
// Usage:
//   node scripts/tide-gate-record.mjs --change ability-layer-evidence [--dry-run] [--json]
//     [--root <repo>] [--acceptance <file>] [--receipts <file>] [--timeout-ms <n>]

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { readAcceptanceDecl } from "../lib/story-evidence-decl.js";
import { defaultGateReceiptsPath } from "./tide-blueprint.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RECEIPTS_SCHEMA = "tide-change-gates/1";

function parseArgs(argv) {
  const out = { change: null, root: DEFAULT_ROOT, acceptance: null, receipts: defaultGateReceiptsPath(), timeoutMs: 600000, dryRun: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--change") out.change = argv[++i];
    else if (a === "--root") out.root = path.resolve(argv[++i]);
    else if (a === "--acceptance") out.acceptance = path.resolve(argv[++i]);
    else if (a === "--receipts") out.receipts = path.resolve(argv[++i]);
    else if (a === "--timeout-ms") out.timeoutMs = Math.max(1000, Number(argv[++i]) || 600000);
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

/** Run one acceptance scenario. Returns the normalized evidence item. */
export function runScenario(scenario, { root, timeoutMs = 600000 } = {}) {
  const at = new Date().toISOString();
  const kind = String(scenario.kind ?? "");
  if (kind !== "command-succeeds") {
    return { id: scenario.id, status: "fail", evidence: { at, kind, reason: `unsupported kind: ${kind || "(missing)"}` } };
  }
  const command = String(scenario.target ?? "");
  if (!command.trim()) {
    return { id: scenario.id, status: "fail", evidence: { at, kind, reason: "empty target command" } };
  }
  const run = spawnSync(command, { shell: true, cwd: root, encoding: "utf8", timeout: timeoutMs, env: { ...process.env, CI: process.env.CI ?? "1" } });
  const exitCode = run.status;
  const ok = exitCode === 0 && !run.error;
  const tail = (s) => String(s ?? "").trim().slice(-600);
  const evidence = { at: new Date().toISOString(), kind, exitCode, command };
  if (!ok) {
    if (run.error) evidence.error = String(run.error.message ?? run.error);
    if (run.signal) evidence.signal = run.signal;
    evidence.stderrTail = tail(run.stderr);
    evidence.stdoutTail = tail(run.stdout);
  }
  return { id: scenario.id, status: ok ? "pass" : "fail", evidence };
}

/** Execute every scenario in an acceptance.yaml and build a receipt (no write). */
export function recordChangeGates({ changeId, root = DEFAULT_ROOT, acceptancePath = null, timeoutMs = 600000 } = {}) {
  if (!changeId) throw new Error("changeId is required");
  const changeDir = path.join(root, "openspec", "changes", changeId);
  const file = acceptancePath ?? path.join(changeDir, "acceptance.yaml");
  if (!existsSync(file)) throw new Error(`acceptance.yaml not found: ${file}`);
  const decl = readAcceptanceDecl(path.dirname(file));
  if (!decl.ok) throw new Error(`invalid acceptance.yaml: ${JSON.stringify(decl.errors ?? [])}`);
  if (!decl.scenarios.length) throw new Error(`no scenarios declared in ${file}`);
  const items = decl.scenarios.map((sc) => runScenario(sc, { root, timeoutMs }));
  const passCount = items.filter((i) => i.status === "pass").length;
  const failCount = items.length - passCount;
  const settledAt = new Date().toISOString();
  return {
    changeId,
    repo: null,
    settledAt,
    verdict: failCount === 0 ? "pass" : "fail",
    checks: [{
      id: "acceptance",
      status: failCount === 0 ? "pass" : "fail",
      evidence: { items },
    }],
    source: {
      runner: "tide-gate-record",
      acceptancePath: path.relative(root, file) || file,
      scenarioCount: items.length,
      passCount,
      failCount,
      timeoutMs,
    },
  };
}

function writeReceipt(file, receipt) {
  let doc = { schema: RECEIPTS_SCHEMA, receipts: [] };
  if (existsSync(file)) {
    try {
      const cur = JSON.parse(readFileSync(file, "utf8"));
      const rows = Array.isArray(cur) ? cur : Array.isArray(cur?.receipts) ? cur.receipts : [];
      doc = { schema: RECEIPTS_SCHEMA, receipts: rows };
    } catch {
      doc = { schema: RECEIPTS_SCHEMA, receipts: [] };
    }
  }
  // One receipt per change id: newest run replaces the previous verdict.
  doc.receipts = doc.receipts.filter((r) => !(r && r.changeId === receipt.changeId));
  doc.receipts.push(receipt);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(tmp, file);
  return doc;
}

if (isScriptEntry("tide-gate-record.mjs", import.meta.url)) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(String(err.message ?? err));
    process.exit(2);
  }
  if (args.help || !args.change) {
    console.log("usage: node scripts/tide-gate-record.mjs --change <changeId> [--root <repo>] [--acceptance <file>] [--receipts <file>] [--timeout-ms <n>] [--dry-run] [--json]");
    process.exit(args.help ? 0 : 2);
  }
  try {
    const receipt = recordChangeGates({ changeId: args.change, root: args.root, acceptancePath: args.acceptance, timeoutMs: args.timeoutMs });
    if (!args.dryRun) writeReceipt(args.receipts, receipt);
    const summary = {
      ok: receipt.verdict === "pass",
      changeId: receipt.changeId,
      verdict: receipt.verdict,
      scenarios: receipt.source.scenarioCount,
      passed: receipt.source.passCount,
      failed: receipt.source.failCount,
      receipts: args.receipts,
      dryRun: args.dryRun,
      failures: receipt.checks[0].evidence.items.filter((i) => i.status !== "pass").map((i) => ({ id: i.id, ...i.evidence })),
    };
    if (args.json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`${receipt.verdict === "pass" ? "PASS" : "FAIL"} ${receipt.changeId}: ${receipt.source.passCount}/${receipt.source.scenarioCount} scenarios${args.dryRun ? " (dry-run, not written)" : ` → ${args.receipts}`}`);
      for (const f of summary.failures) console.log(`  ✗ ${f.id}: exit=${f.exitCode ?? "?"} ${f.error ?? f.reason ?? ""}`);
    }
    process.exit(receipt.verdict === "pass" ? 0 : 1);
  } catch (err) {
    console.error(`tide-gate-record: ${String(err.message ?? err)}`);
    process.exit(2);
  }
}
