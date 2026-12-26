#!/usr/bin/env node
// ── BDD acceptance coverage audit (story-acceptance-audit/1) ────────────────
//
// Answers two separate questions without conflating them:
//   1. DECLARED coverage: blueprint story scenarios ↔ acceptance.yaml
//      declarations across all changes (the gateable evidence contract).
//   2. EVIDENCE coverage: left to storyVerdict / /api/tide/stories; this audit
//      never pretends a declaration is an executed probe.
//
// Usage:
//   node scripts/tide-audit-acceptance.mjs [--root <dir>] [--blueprint <id>]
//                                          [--json] [--limit N]
//
// Exit: 0 report produced; 1 usage/read failure.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { auditAcceptanceRepo } from "./lib/story-acceptance-repo.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..");

function pct(ratio) {
  return (Number(ratio || 0) * 100).toFixed(1) + "%";
}

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT, blueprint: null, json: false, limit: 20 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--root") args.root = path.resolve(String(argv[++i] ?? ""));
    else if (a === "--blueprint") args.blueprint = String(argv[++i] ?? "").trim() || null;
    else if (a === "--limit") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error("--limit must be a positive integer");
      args.limit = n;
    } else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

const HELP = `Usage: node scripts/tide-audit-acceptance.mjs [--root <dir>] [--blueprint <id>] [--json] [--limit N]`;

export function runAuditCli(argv = []) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`tide-audit-acceptance: ${err.message}\n${HELP}`);
    return 2;
  }
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  const result = auditAcceptanceRepo(args.root, { blueprintId: args.blueprint });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  const s = result.summary;
  const c = s.changes;
  console.log(`BDD 验收覆盖审计（${result.schema}）`);
  console.log(`范围：${args.blueprint ? `blueprint=${args.blueprint}` : "全仓"} · 蓝图 ${s.blueprints} · 故事 ${s.stories} · 场景 ${s.scenarios}`);
  console.log(`场景声明覆盖：${s.declared}/${s.scenarios}（${pct(s.coverageRatio)}）· 完整覆盖故事 ${s.storiesFullyDeclared}/${s.stories} · 缺声明场景 ${s.missing}`);
  console.log(`Change：${c.total}（有声明 ${c.withDeclarations} / 无声明 ${c.withoutDeclarations} / 声明无效 ${c.declarationInvalid}）· open ${c.open}（缺声明 ${c.openMissingDeclarations} / 门禁失败 ${c.openGateFailures}）· 归档含故事但缺声明 ${c.archivedWithStoriesMissingDeclarations}`);
  const status = Object.entries(s.byDeclaredStatus || {}).map(([k, v]) => `${k}=${v}`).join(" · ");
  if (status) console.log(`故事声明状态：${status}`);

  if (args.blueprint) {
    const bp = result.byBlueprint[0];
    if (bp) console.log(`蓝图覆盖：${bp.blueprint} · 故事 ${bp.stories} · 场景 ${bp.declared}/${bp.scenarios}（${pct(bp.coverageRatio)}）· 完整覆盖故事 ${bp.storiesFullyDeclared}/${bp.stories}`);
    console.log(`\n缺声明故事（前 ${Math.min(args.limit, result.missingStories.length)} / ${result.missingStories.length}）：`);
    for (const row of result.missingStories.slice(0, args.limit)) {
      console.log(`- ${row.storyId}「${row.title ?? ""}」：${row.scenarioDeclared}/${row.scenarioTotal} 缺 ${row.missingScenarios.join(", ")}`);
    }
  } else {
    const worst = result.byBlueprint
      .filter((bp) => bp.missing > 0)
      .slice()
      .sort((a, b) => b.missing - a.missing || a.blueprint.localeCompare(b.blueprint))
      .slice(0, 12);
    if (worst.length) {
      console.log("\n缺声明最多的蓝图（前 12）：");
      for (const bp of worst) console.log(`- ${bp.blueprint}：${bp.declared}/${bp.scenarios}（${pct(bp.coverageRatio)}）缺 ${bp.missing} 场景 / ${bp.missingStories} 故事`);
    }
    console.log(`\n缺声明故事（前 ${Math.min(args.limit, result.missingStories.length)} / ${result.missingStories.length}）：`);
    for (const row of result.missingStories.slice(0, args.limit)) {
      console.log(`- [${row.blueprint}] ${row.storyId}：${row.scenarioDeclared}/${row.scenarioTotal} 缺 ${row.missingScenarios.join(", ")}`);
    }
  }
  return 0;
}

const invokedDirectly = isScriptEntry("tide-audit-acceptance.mjs", import.meta.url);
if (invokedDirectly) {
  try {
    process.exitCode = runAuditCli(process.argv.slice(2));
  } catch (err) {
    console.error(`tide-audit-acceptance: ${String(err?.message ?? err)}`);
    process.exitCode = 1;
  }
}