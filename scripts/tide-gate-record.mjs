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
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { readAcceptanceDecl } from "../lib/story-evidence-decl.js";
import { defaultGateReceiptsPath } from "./tide-blueprint.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RECEIPTS_SCHEMA = "tide-change-gates/2";

/**
 * Probe verdict markers (D8 probe convention):
 *   `pass <story>.<scenario>` — the scenario's assertions were made and held;
 *   `env_gated ...`           — this machine cannot make them (no engine).
 * Exported so the identity probe can test the classifier without running a
 * subprocess for every case.
 */
export const PASS_MARK = /(^|\n)[ \t]*pass[ \t]+[^\s.]+\.[^\s]+/;
export const GATED_MARK = /(^|\n)[ \t]*env_gated\b/;

/**
 * Classify one scenario run. INV-3 (不确定必须显式，never pass): a probe that
 * says `env_gated` never counts as pass, even when it exits 0 because the
 * acceptance command carried `--allow-env-gated`. Before this, an ungated
 * machine recorded `pass` and the board upgraded the story to verified.
 */
export function classifyOutcome({ ok, stdout } = {}) {
  const out = String(stdout ?? "");
  if (GATED_MARK.test(out)) return "env_gated";
  if (PASS_MARK.test(out)) return "pass";
  return ok ? "pass" : "fail";
}

/**
 * Which machine produced a receipt. A receipt without this cannot be audited
 * and cannot be merged with another machine's run of the same change.
 */
export function machineIdentity(env = process.env) {
  const host = String(env.TIDE_MACHINE_LABEL ?? os.hostname()).trim() || "unknown-host";
  return {
    id: `${host}/${process.platform}/${process.arch}`,
    host,
    label: env.TIDE_MACHINE_LABEL ? host : null,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  };
}

/** Store key: one receipt per (change, machine) — two machines coexist. */
export function receiptKey(receipt) {
  const changeId = String(receipt?.changeId ?? "").trim();
  const machine = String(receipt?.machine?.id ?? "").trim() || "(unknown-machine)";
  return `${changeId}|${machine}`;
}

function parseArgs(argv) {
  const out = { change: null, root: DEFAULT_ROOT, acceptance: null, receipts: defaultGateReceiptsPath(), timeoutMs: 600000, dryRun: false, json: false, importFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--change") out.change = argv[++i];
    else if (a === "--import") out.importFile = path.resolve(argv[++i]);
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
  const status = run.error ? "fail" : classifyOutcome({ ok, stdout: run.stdout });
  const evidence = { at: new Date().toISOString(), kind, exitCode, command, gate: status };
  // stdout is kept for every outcome: an env_gated run has to be auditable
  // ("this machine said it had no engine"), not just a green exit code.
  evidence.stdoutTail = tail(run.stdout);
  if (status === "fail") {
    if (run.error) evidence.error = String(run.error.message ?? run.error);
    if (run.signal) evidence.signal = run.signal;
    evidence.stderrTail = tail(run.stderr);
  }
  return { id: scenario.id, status, evidence };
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
  const gatedCount = items.filter((i) => i.status === "env_gated").length;
  const failCount = items.filter((i) => i.status === "fail").length;
  const settledAt = new Date().toISOString();
  // Three outcomes, not two: a scenario that could not be run on this machine
  // is `env_gated`, never a pass — and a change with any gate stays gated even
  // if its other scenarios passed here.
  const verdict = failCount > 0 ? "fail" : gatedCount > 0 ? "env_gated" : "pass";
  return {
    changeId,
    repo: null,
    machine: machineIdentity(),
    settledAt,
    verdict,
    checks: [{
      id: "acceptance",
      status: verdict,
      evidence: { items },
    }],
    source: {
      runner: "tide-gate-record",
      acceptancePath: path.relative(root, file) || file,
      scenarioCount: items.length,
      passCount,
      gatedCount,
      failCount,
      markedCount: items.filter((i) => PASS_MARK.test(String(i.evidence?.stdoutTail ?? ""))).length,
      timeoutMs,
    },
  };
}

export function readReceiptDoc(file) {
  let doc = { schema: RECEIPTS_SCHEMA, receipts: [] };
  if (!existsSync(file)) return doc;
  try {
    const cur = JSON.parse(readFileSync(file, "utf8"));
    const rows = Array.isArray(cur) ? cur : Array.isArray(cur?.receipts) ? cur.receipts : [];
    return { schema: RECEIPTS_SCHEMA, receipts: rows.filter((r) => r && String(r.changeId ?? "").trim()) };
  } catch {
    return doc;
  }
}

/**
 * Merge one receipt into a store document. The identity is (change, machine):
 * a re-run on the same machine replaces its own row (newest wins, so a
 * regression is recorded), while another machine's verdict for the same change
 * is kept side by side — the board then ranks pass > env_gated_pending.
 */
export function mergeReceiptDoc(doc, receipt) {
  const key = receiptKey(receipt);
  const changeId = String(receipt?.changeId ?? "").trim();
  const rows = (Array.isArray(doc?.receipts) ? doc.receipts : []).filter((r) => {
    if (receiptKey(r) === key) return false;
    // Pre-identity rows (schema /1: no machine) for the same change are
    // superseded by an attributed run — keeping them would let the old
    // env_gated-as-pass verdict outrank the honest one.
    const legacy = !String(r?.machine?.id ?? "").trim();
    if (legacy && String(r?.changeId ?? "").trim() === changeId) return false;
    return true;
  });
  rows.push(receipt);
  return { schema: RECEIPTS_SCHEMA, receipts: rows };
}

/** Copy another machine's receipts into this store (same key rule). */
export function importReceipts(file, storeFile = defaultGateReceiptsPath()) {
  if (!existsSync(file)) throw new Error(`receipts file not found: ${file}`);
  const foreign = readReceiptDoc(file);
  const rows = foreign.receipts;
  if (!rows.length) throw new Error(`no receipts in ${file}`);
  let doc = readReceiptDoc(storeFile);
  const imported = [];
  for (const row of rows) {
    const machine = String(row?.machine?.id ?? "").trim();
    if (!machine) throw new Error(`receipt ${row.changeId}: no machine identity — refusing to import an unattributable verdict`);
    const raw = String(row.verdict ?? "").toLowerCase();
    if (!["pass", "env_gated", "env_gated_pending", "fail", "block"].includes(raw)) throw new Error(`receipt ${row.changeId}: unknown verdict ${row.verdict}`);
    doc = mergeReceiptDoc(doc, row);
    imported.push({ changeId: String(row.changeId).trim(), machine, verdict: raw, settledAt: row.settledAt ?? null });
  }
  mkdirSync(path.dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(tmp, storeFile);
  return { store: storeFile, imported, total: doc.receipts.length };
}

function writeReceipt(file, receipt) {
  const doc = mergeReceiptDoc(readReceiptDoc(file), receipt);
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
  if (args.help || (!args.change && !args.importFile)) {
    console.log("usage: node scripts/tide-gate-record.mjs --change <changeId> [--root <repo>] [--acceptance <file>] [--receipts <file>] [--timeout-ms <n>] [--dry-run] [--json]");
    console.log("       node scripts/tide-gate-record.mjs --import <receipts.json> [--receipts <store>] [--json]");
    process.exit(args.help ? 0 : 2);
  }
  if (args.importFile) {
    try {
      const res = importReceipts(args.importFile, args.receipts);
      if (args.json) console.log(JSON.stringify({ ok: true, ...res }, null, 2));
      else {
        console.log(`IMPORTED ${res.imported.length} receipt(s) → ${res.store} (store now ${res.total})`);
        for (const r of res.imported) console.log(`  · ${r.changeId} ${r.verdict} @ ${r.machine}`);
      }
      process.exit(0);
    } catch (err) {
      console.error(`tide-gate-record --import: ${String(err.message ?? err)}`);
      process.exit(2);
    }
  }
  try {
    const receipt = recordChangeGates({ changeId: args.change, root: args.root, acceptancePath: args.acceptance, timeoutMs: args.timeoutMs });
    if (!args.dryRun) writeReceipt(args.receipts, receipt);
    const summary = {
      ok: receipt.verdict === "pass",
      changeId: receipt.changeId,
      verdict: receipt.verdict,
      machine: receipt.machine?.id ?? null,
      scenarios: receipt.source.scenarioCount,
      passed: receipt.source.passCount,
      gated: receipt.source.gatedCount ?? 0,
      failed: receipt.source.failCount,
      marked: receipt.source.markedCount ?? null,
      receipts: args.receipts,
      dryRun: args.dryRun,
      failures: receipt.checks[0].evidence.items.filter((i) => i.status !== "pass").map((i) => ({ id: i.id, status: i.status, ...i.evidence })),
    };
    if (args.json) console.log(JSON.stringify(summary, null, 2));
    else {
      const label = receipt.verdict === "pass" ? "PASS" : receipt.verdict === "env_gated" ? "GATED" : "FAIL";
      console.log(`${label} ${receipt.changeId}: ${receipt.source.passCount}/${receipt.source.scenarioCount} pass${summary.gated ? `, ${summary.gated} env_gated` : ""}${summary.failed ? `, ${summary.failed} fail` : ""} @ ${summary.machine}${args.dryRun ? " (dry-run, not written)" : ` → ${args.receipts}`}`);
      for (const f of summary.failures) console.log(`  ${f.status === "env_gated" ? "⏸" : "✗"} ${f.id}: ${f.status === "env_gated" ? "本机无引擎，需在有引擎的机器上跑" : `exit=${f.exitCode ?? "?"} ${f.error ?? f.reason ?? ""}`}`);
    }
    process.exit(receipt.verdict === "pass" ? 0 : 1);
  } catch (err) {
    console.error(`tide-gate-record: ${String(err.message ?? err)}`);
    process.exit(2);
  }
}
