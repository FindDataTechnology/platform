#!/usr/bin/env node
// Tide 验证补挂审计 CLI（us-tide-verification-historical-backfill A1）。
// 用法：
//   node scripts/tide-verification-audit.mjs --out verification/backfill-report.md
//   node scripts/tide-verification-audit.mjs --json
//   node scripts/tide-verification-audit.mjs --json-out verification-artifacts/verification-backfill/summary.json --out ...
// 历史未覆盖仅作账本报告，不在这里失败；但清单缺失 / 不可解析 / 悬空绑定 fail-closed。

import fs from "node:fs";
import path from "node:path";
import {
  buildVerificationAudit,
  renderVerificationAuditMarkdown,
} from "../lib/tide-verification-audit.js";

function parseArgs(argv) {
  const args = {
    workspace: process.cwd(),
    manifest: "verification/verification.yaml",
    blueprints: "product-blueprints",
    out: "verification/backfill-report.md",
    json: false,
    jsonOut: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--out=") args.out = "";
    else if (a.startsWith("--out=")) args.out = a.slice("--out=".length);
    else if (a === "--json-out") args.jsonOut = argv[++i] ?? null;
    else if (a.startsWith("--json-out=")) args.jsonOut = a.slice("--json-out=".length);
    else if (a === "--workspace") args.workspace = argv[++i] ?? args.workspace;
    else if (a.startsWith("--workspace=")) args.workspace = a.slice("--workspace=".length);
    else if (a === "--manifest") args.manifest = argv[++i] ?? args.manifest;
    else if (a.startsWith("--manifest=")) args.manifest = a.slice("--manifest=".length);
    else if (a === "--blueprints") args.blueprints = argv[++i] ?? args.blueprints;
    else if (a.startsWith("--blueprints=")) args.blueprints = a.slice("--blueprints=".length);
    else throw Object.assign(new Error(`unknown argument: ${a}`), { code: "INVALID_ARGUMENT" });
  }
  return args;
}

function writeFileEnsured(file, content) {
  const abs = path.resolve(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[tide-verification-audit] ${err.code ?? "ERROR"}: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log("Usage: node scripts/tide-verification-audit.mjs [--out <report.md>] [--json] [--json-out <summary.json>] [--workspace <dir>] [--manifest <file>] [--blueprints <dir>]");
    return;
  }
  let audit;
  try {
    audit = buildVerificationAudit({
      workspace: args.workspace,
      manifestPath: args.manifest,
      blueprintDir: args.blueprints,
    });
  } catch (err) {
    // 清单缺失/不可解析是硬错误：不允许把没有账本的情况审计成「零缺口」。
    console.error(`[tide-verification-audit] fail-closed ${err.code ?? "ERROR"}: ${err.message}`);
    process.exit(1);
  }

  if (args.out) {
    writeFileEnsured(args.out, `${renderVerificationAuditMarkdown(audit).replace(/\n+$/, "")}\n`);
  }
  if (args.jsonOut) {
    writeFileEnsured(args.jsonOut, `${JSON.stringify(audit, null, 2)}\n`);
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
  } else {
    const s = audit.summary;
    console.log(`verification audit: ${s.stories} stories / ${s.acceptanceScenarios} scenarios; bound ${s.boundStories} stories / ${s.boundScenarios} scenarios; referenced tests ${s.referencedTestFiles}; candidate tests ${s.candidateTestFiles} (unreferenced ${s.unreferencedCandidateTestFiles})`);
    if (args.out) console.log(`report: ${args.out}`);
    if (args.jsonOut) console.log(`json: ${args.jsonOut}`);
  }
  if (!audit.ok) {
    console.error(`[tide-verification-audit] fail-closed: ${audit.errors.length} structural error(s); see report`);
    process.exit(1);
  }
}

main();
