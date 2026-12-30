#!/usr/bin/env node
// ── Spec-Driven Harness contract audit (harness-contract-audit/1) ──────────
//
// Reports which blueprints declare a harness_contract (required capabilities,
// boundaries, legacy touchpoints, invariants), which open changes carry the
// matching harness-contract.yaml, and all preflight errors. With `--ledger`
// reuse declarations are checked against the real readiness in PG capability
// ledger (otherwise structural declaration only).
//
// Usage:
//   node scripts/tide-audit-contract.mjs [--root <dir>] [--blueprint <id>]
//                                        [--ledger] [--json]

import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { auditContractRepo } from "./lib/harness-contract-repo.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..");

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT, blueprint: null, json: false, ledger: false, strict: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--ledger") args.ledger = true;
    else if (a === "--strict") args.strict = true;
    else if (a === "--root") args.root = path.resolve(String(argv[++i] ?? ""));
    else if (a === "--blueprint") args.blueprint = String(argv[++i] ?? "").trim() || null;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

const HELP = "Usage: node scripts/tide-audit-contract.mjs [--root <dir>] [--blueprint <id>] [--ledger] [--strict] [--json]";

export async function runContractAuditCli(argv = []) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`tide-audit-contract: ${err.message}\n${HELP}`);
    return 2;
  }
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  let capabilities = null;
  let store = null;
  let ledgerNote = null;
  if (args.ledger) {
    try {
      const { createHarnessLayerStore } = await import("../lib/harness-layer-store.js");
      store = createHarnessLayerStore({ env: process.env });
      capabilities = await store.listCapabilities({ status: "ready", limit: 500 });
      ledgerNote = `PG ledger ready=${capabilities.length}`;
    } catch (err) {
      ledgerNote = `PG ledger unavailable: ${String(err?.message ?? err)}`;
      capabilities = null;
    }
  }
  try {
    const result = auditContractRepo(args.root, { blueprintId: args.blueprint, capabilities });
    if (ledgerNote) result.ledger = { checked: Boolean(capabilities), available: capabilities !== null, note: ledgerNote };
    result.ok = result.openFailures.length === 0 && (!args.ledger || capabilities !== null);
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
      return args.strict && !result.ok ? 1 : 0;
    }
    const s = result.summary;
    console.log(`Spec-Driven Harness 契约审计（${result.schema}）`);
    console.log(`范围：${args.blueprint ? `blueprint=${args.blueprint}` : "全仓"} · 蓝图 ${s.blueprints} · 故事 ${s.stories} · 有 harness_contract 的故事 ${s.contractStories}`);
    console.log(`要求能力（去重）${s.requiredCapabilitiesDistinct} · 遗留触点 ${s.legacyTouchpoints} · 不变量 ${s.invariants}`);
    console.log(`Change ${s.changes} · 带契约 ${s.changesWithContract} · open 需契约 ${s.openChanges} · open 门禁失败 ${s.openGateFailures} · 归档债务 ${s.archivedDebt} · ok=${result.ok}`);
    if (ledgerNote) console.log(`能力账本：${ledgerNote}`);
    if (result.openFailures.length) {
      console.log("\nopen change 契约失败：");
      for (const f of result.openFailures) {
        for (const e of f.errors) console.log(`- ${f.changeId}: ${e.code} ${e.message}`);
      }
    }
    if (result.storyContracts.length) {
      console.log("\n已声明 harness_contract 的故事：");
      for (const sc of result.storyContracts.slice(0, 30)) {
        console.log(`- [${sc.blueprintId}] ${sc.storyId} · 能力 ${sc.requiredCapabilities.length} · 遗留 ${sc.legacyTouchpoints.length} · 不变量 ${sc.invariants.length}`);
      }
    }
    return args.strict && !result.ok ? 1 : 0;
  } finally {
    try { await store?.close?.(); } catch { /* best-effort */ }
  }
}

const invokedDirectly = isScriptEntry("tide-audit-contract.mjs", import.meta.url);
if (invokedDirectly) {
  try {
    process.exitCode = await runContractAuditCli(process.argv.slice(2));
  } catch (err) {
    console.error(`tide-audit-contract: ${String(err?.message ?? err)}`);
    process.exitCode = 1;
  }
}