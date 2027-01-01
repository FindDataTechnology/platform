#!/usr/bin/env node
// Domain orchestration solution CLI.
//
// Usage:
//   node scripts/domain-orchestration.mjs verify --all [--strict] [--json] [--repo <dir>]
//   node scripts/domain-orchestration.mjs verify --domain <id> [--strict] [--json] [--repo <dir>]
//   node scripts/domain-orchestration.mjs plan   --domain <id> [--max-slots N] [--json] [--repo <dir>]
//   node scripts/domain-orchestration.mjs bindings [--json] [--repo <dir>]
//
// Exit codes: 0 clean, 1 gaps, 2 usage error.

import path from "node:path";
import {
  evaluateAllDomains,
  evaluateDomainOrchestration,
  loadOrchestrationBindings,
  planDomainOrchestration,
  renderOrchestrationReport,
} from "../lib/domain-orchestration.js";

function parseArgs(argv) {
  const out = { command: argv[0], json: false, strict: false };
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--strict") out.strict = true;
    else if (a === "--all") out.all = true;
    else if (a === "--domain" || a === "--repo" || a === "--max-slots") out[a.slice(2)] = argv[++i];
    else throw new Error(`未知参数：${a}`);
  }
  return out;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exit(2); }
  const root = path.resolve(args.repo || process.cwd());
  const fail = (code = 1) => process.exit(args.strict ? code : 0);

  if (args.command === "verify") {
    if (args.all) {
      const report = evaluateAllDomains({ root });
      if (args.json) console.log(JSON.stringify(report, null, 2));
      else console.log(renderOrchestrationReport(report));
      if (!report.manifestOk || report.gap > 0) fail();
      return;
    }
    if (args.domain) {
      const report = evaluateDomainOrchestration(args.domain, { root });
      if (args.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`${report.domain}: ${report.ok ? "OK" : "GAP"} (${report.pin})`);
        for (const c of report.checks) console.log(`  ${c.ok ? "✔" : "✘"} ${c.id}: ${c.detail}`);
      }
      if (!report.ok) fail();
      return;
    }
    console.error("verify 需要 --all 或 --domain <id>");
    process.exit(2);
  }
  if (args.command === "plan") {
    if (!args.domain) { console.error("plan 需要 --domain <id>"); process.exit(2); }
    const plan = planDomainOrchestration(args.domain, { root, maxSlots: args["max-slots"] });
    console.log(args.json ? JSON.stringify(plan, null, 2)
      : `编排计划 ${plan.domain}：${plan.packetCount} 包 / 上限 ${plan.maxSlots} 槽，缺口 ${plan.gaps.join(", ") || "无"}`);
    if (!plan.ok && args.strict) fail();
    return;
  }
  if (args.command === "bindings") {
    const bindings = loadOrchestrationBindings({ root });
    if (args.json) console.log(JSON.stringify(bindings, null, 2));
    else console.log(`验证绑定：${bindings.ok ? "OK" : "GAP"} ${bindings.bindings.length} 条 / ${bindings.fragments.length} 分片，错误 ${bindings.errors.length}`);
    if (!bindings.ok) fail();
    return;
  }
  console.error("未知命令，支持 verify / plan / bindings");
  process.exit(2);
}

main();
