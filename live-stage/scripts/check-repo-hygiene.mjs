#!/usr/bin/env node
// live-stage 仓内卫生检查 —— live-stage-repo-and-corpus 1.1 的验收命令
//
//   node live-stage/scripts/check-repo-hygiene.mjs
//
// A1 六层目录齐全且非空：server/ pages/ ability/ content/ scripts/ ops/
// A2 不含体积物与运行态：node_modules/、videos/、hall-sessions.json、
//    hall-leads.jsonl、*.bak、探针产物（*.jsonl / *.log / ._* / state.json …）
// A3 文本文件里不出现内网地址段字面值（100.64/10 段）
//
// 退出码：0 = 全过；1 = 有违例（逐条打印文件与行号）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const LAYERS = ["server", "pages", "ability", "content", "scripts", "ops"];
const FORBIDDEN_DIRS = new Set(["node_modules", "videos", "cache", "out", "chrome-profile"]);
const FORBIDDEN_FILES = new Set([
  "hall-sessions.json",
  "hall-leads.jsonl",
  "hall-config.json",
  "state.json",
  "danmaku.jsonl",
  "followups.jsonl",
]);
const TEXT_EXT = /\.(mjs|cjs|js|json|jsonl|md|html|htm|css|ps1|bat|cmd|sh|yml|yaml|txt)$/i;
// 内网地址段（100.64/10，Tailscale CGNAT 段）；RE 与注释都不写完整字面量，扫描不会自命中。
const INTRANET_RE = /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d/;

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      acc.push({ path: p, dir: true, name: entry.name });
      walk(p, acc);
    } else if (entry.isFile()) {
      acc.push({ path: p, dir: false, name: entry.name });
    }
  }
  return acc;
}

const entries = fs.existsSync(ROOT) ? walk(ROOT) : [];
const violations = [];

// ── A1 六层目录齐全且非空 ────────────────────────────────────────────────
for (const layer of LAYERS) {
  const dir = path.join(ROOT, layer);
  const hasFile =
    fs.existsSync(dir) && entries.some((e) => !e.dir && e.path.startsWith(dir + path.sep));
  if (!hasFile) violations.push(`A1 缺层或空层：live-stage/${layer}/`);
}

// ── A2 体积物与运行态不入仓 ──────────────────────────────────────────────
for (const e of entries) {
  const rel = path.relative(ROOT, e.path).split(path.sep).join("/");
  if (e.dir) {
    if (FORBIDDEN_DIRS.has(e.name)) violations.push(`A2 体积物/运行态目录：live-stage/${rel}/`);
    continue;
  }
  if (
    FORBIDDEN_FILES.has(e.name) ||
    e.name.endsWith(".jsonl") ||
    e.name.endsWith(".log") ||
    e.name.endsWith(".bak") ||
    e.name.startsWith("._")
  ) {
    violations.push(`A2 运行态/探针产物：live-stage/${rel}`);
  }
}

// ── A3 无内网地址字面值 ──────────────────────────────────────────────────
for (const e of entries) {
  if (e.dir || !TEXT_EXT.test(e.name)) continue;
  let text;
  try {
    text = fs.readFileSync(e.path, "utf8");
  } catch {
    continue;
  }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (INTRANET_RE.test(lines[i])) {
      const rel = path.relative(ROOT, e.path).split(path.sep).join("/");
      violations.push(`A3 内网地址字面值：live-stage/${rel}:${i + 1}`);
    }
  }
}

if (violations.length > 0) {
  for (const v of violations) console.error("✗ " + v);
  console.error(`✗ live-stage repo hygiene: ${violations.length} violation(s)`);
  process.exit(1);
}
const fileCount = entries.filter((e) => !e.dir).length;
console.log(`✓ live-stage repo hygiene ok（${fileCount} files，六层齐全，无体积物/运行态，无内网地址字面值）`);
