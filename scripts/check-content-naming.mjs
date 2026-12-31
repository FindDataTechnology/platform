#!/usr/bin/env node
// check-content-naming — 对外文案口径检查（openspec: content-naming-discipline / S-cp-naming-discipline）。
//
//   node scripts/check-content-naming.mjs --dir <目录>            # 扫目录下 *.md
//   node scripts/check-content-naming.mjs <文件.md> [文件.md...]  # 扫指定文件
//   node scripts/check-content-naming.mjs --self-test            # 跑自带必红负例（证明检查器会响）
//   可选 --json
//
// 退出码：0 = 口径干净（或 --self-test 命中负例）；1 = 有违规；2 = 用法/读盘错误或自检失灵。

import { checkNamingFiles, listMarkdownFiles, runNamingSelfTest } from "../lib/content-naming-check.js";

function parseArgs(argv) {
  const out = { dir: null, files: [], json: false, selfTest: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dir") {
      out.dir = argv[i + 1] ?? null;
      i += 1;
    } else if (a === "--json") out.json = true;
    else if (a === "--self-test") out.selfTest = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else if (!a.startsWith("--")) out.files.push(a);
  }
  return out;
}

function printReport(result) {
  const lines = [];
  lines.push(`${result.schema}  result=${String(result.verdict).toUpperCase()}  rules_version=${result.rules_version}`);
  lines.push(`files_scanned=${result.files_scanned}  violations=${result.violations.length}`);
  for (const v of result.violations) {
    lines.push(`[${v.rule}] ${v.source}:${v.line}  「${v.literal}」  ${v.label}`);
    lines.push(`  原句: ${v.sentence}`);
    lines.push(`  合规替代: ${v.replacement}`);
  }
  return lines.join("\n");
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stderr.write(
    "用法: node scripts/check-content-naming.mjs --dir <目录> | <文件...> | --self-test [--json]\n",
  );
  process.exit(0);
}

try {
  if (args.selfTest) {
    const r = runNamingSelfTest();
    process.stdout.write(
      args.json
        ? `${JSON.stringify(r, null, 2)}\n`
        : `${r.schema}  self_test=${r.self_test}  fired_rule=${r.fired_rule}  samples=${r.samples}\n`,
    );
    process.exit(0);
  }
  const files = [...args.files];
  if (args.dir) files.push(...listMarkdownFiles(args.dir));
  if (files.length === 0) {
    process.stderr.write("用法: node scripts/check-content-naming.mjs --dir <目录> | <文件...> | --self-test [--json]\n");
    process.exit(2);
  }
  const result = checkNamingFiles(files);
  process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${printReport(result)}\n`);
  process.exit(result.verdict === "pass" ? 0 : 1);
} catch (err) {
  process.stderr.write(`check-content-naming: ${err.code ?? "ERROR"} — ${err.message}\n`);
  process.exit(2);
}
