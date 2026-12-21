#!/usr/bin/env node
// ── tide-commitment-chain: 可验证承诺链的只读影子读数（openspec: tide-commitment-chain-v0 1.2）──
//
// 用法：
//   node scripts/tide-commitment-chain.mjs --file <chain.json> [--json]
//   node scripts/tide-commitment-chain.mjs --change <change-id> [--json]
//
// 读一份 `tide-commitment/v0` 链文档（JSON），输出五段链 + missing + violations。
// `--file` 读任意路径；`--change` 按 openspec 根找
// openspec/changes/<change-id>/commitment.json（归档后在其 archive 目录），
// 并用 change 目录补全缺省的 change.id / change.specs（见 lib/commitment-chain-store.js）。
// 规则全在 `lib/commitment-chain.js`（纯函数）；本脚本只做读文件与打印。
// 只读：不写台账、不改任何文件、不 import 任何台账/数据库模块。
//
// 退出码：0 = ok（五段齐 + 无 violation）；1 = 缺环或违规；2 = 用法错误 / 读文件失败。
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { SCHEMA, lintChain } from "../lib/commitment-chain.js";
import { COMMITMENT_FILENAME, findCommitmentFile, readCommitmentChain } from "../lib/commitment-chain-store.js";

const USAGE =
  "用法: node scripts/tide-commitment-chain.mjs --file <chain.json> [--json]\n" +
  "      node scripts/tide-commitment-chain.mjs --change <change-id> [--json]\n";

function usageError(message) {
  process.stderr.write(`tide-commitment-chain: ${message}\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  let file = null;
  let change = null;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--file") {
      file = argv[i + 1];
      i += 1;
      if (!file) usageError("--file 缺少路径");
    } else if (arg.startsWith("--file=")) {
      file = arg.slice("--file=".length);
      if (!file) usageError("--file 缺少路径");
    } else if (arg === "--change") {
      change = argv[i + 1];
      i += 1;
      if (!change || String(change).startsWith("--")) usageError("--change 缺少 change id");
    } else if (arg.startsWith("--change=")) {
      change = arg.slice("--change=".length);
      if (!change) usageError("--change 缺少 change id");
    } else if (arg === "-h" || arg === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else {
      usageError(`未知参数: ${arg}`);
    }
  }
  if (file && change) usageError("--file 与 --change 只能给一个");
  if (!file && !change) usageError("缺少 --file <chain.json> 或 --change <change-id>");
  return { file, change: change ? String(change).trim() : null, json };
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** 只读投影：doc → 五段链 + missing + violations。 */
export function buildOutput(doc) {
  const res = lintChain(doc);
  const change =
    doc && typeof doc === "object" && doc.change && typeof doc.change === "object"
      ? doc.change
      : null;
  return {
    schema: SCHEMA,
    ok: res.ok,
    specs: change && Array.isArray(change.specs) ? change.specs : [],
    change,
    verifyConditions: asArray(doc?.verifyConditions),
    evidence: asArray(doc?.evidence),
    decisions: asArray(doc?.decisions),
    missing: res.missing,
    violations: res.violations,
  };
}

function renderText(out) {
  const lines = [];
  lines.push(`schema: ${out.schema}  ok: ${out.ok}`);
  lines.push(`change: ${out.change?.id ?? "(缺失)"}  state: ${out.change?.state ?? "-"}`);
  lines.push(`specs(${out.specs.length}): ${out.specs.join(", ") || "-"}`);
  lines.push(`verifyConditions: ${out.verifyConditions.length}`);
  lines.push(`evidence: ${out.evidence.length}`);
  lines.push(`decisions: ${out.decisions.length}`);
  if (out.missing.length > 0) {
    lines.push(`missing: ${out.missing.map((m) => `${m.ring}(${m.reason})`).join(", ")}`);
  }
  if (out.violations.length > 0) {
    lines.push("violations:");
    for (const x of out.violations) lines.push(`  - [${x.code}] ${x.path}: ${x.message}`);
  }
  return `${lines.join("\n")}\n`;
}

/** 读链文档：--file 直接读；--change 经 openspec 根找 commitment.json 并用目录补全。 */
function loadDoc({ file, change }) {
  if (file) {
    let raw;
    try {
      raw = readFileSync(file, "utf8");
    } catch (err) {
      usageError(`读不到文件 ${file}: ${err.message}`);
    }
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (err) {
      usageError(`JSON 解析失败 ${file}: ${err.message}`);
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      usageError("链文档必须是 JSON 对象");
    }
    return doc;
  }
  let found = null;
  try {
    found = findCommitmentFile(change);
  } catch (err) {
    usageError(`找不到 openspec 根: ${err.message}`);
  }
  if (!found) {
    usageError(`找不到 change 的 ${COMMITMENT_FILENAME}（未声明 tide-commitment/v0 链）: ${change}`);
  }
  try {
    return readCommitmentChain(found, change);
  } catch (err) {
    usageError(`读取 ${found} 失败: ${err.message}`);
  }
}

function main(argv) {
  const args = parseArgs(argv);
  const { json } = args;
  const doc = loadDoc(args);
  const out = buildOutput(doc);
  process.stdout.write(json ? `${JSON.stringify(out, null, 2)}\n` : renderText(out));
  process.exitCode = out.ok ? 0 : 1;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main(process.argv.slice(2));
}