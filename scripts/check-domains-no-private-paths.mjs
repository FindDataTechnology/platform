#!/usr/bin/env node
// domains.json 是公开载荷（dossier→sync→domains.json 流），私有仓路径一旦混入
// 只在切快照 scrubber 才拦（2026-12-07 v16 切快照被拦 = 已出坏尝试）。这个门
// 把它前移到提交态 CI：它必须拦在写 public/ 之前，而不是 publish 时。
// 判据域是「私有仓/内网路径字符族」，不是某个具体内容。

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SCAN_FILES = [
  "web/public/domains.json",
  "facet/web/public/domains.json",
];
// 命中即红的私有路径族：私有仓名、组织内网 URL、节点名、mesh IP、根路径前缀。
// 收紧再加项前先对 domains.json 现有内容跑一次 dry-run，别让门误伤。
export const PRIVATE_PATTERNS = [
  "fd-infra-deploy",
  "fd-craw-private",
  /gitee\.com\/FindDataTechnology/,
  /cheap-\d+/,
  /\b100\.64\.\d+\.\d+\b/,
  /paas\//,
];

function matches(text, pat) {
  const re = pat instanceof RegExp ? pat : new RegExp(pat);
  return text.match(re);
}

export function findPrivateHits(files, scanDir = REPO) {
  const hits = [];
  for (const rel of files) {
    const abs = path.join(scanDir, rel);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    for (const pat of PRIVATE_PATTERNS) {
      const m = matches(text, pat);
      if (m) hits.push({ file: rel, path: m[0], pattern: String(pat) });
    }
  }
  return hits;
}

function main() {
  const hits = findPrivateHits(SCAN_FILES);
  if (hits.length === 0) {
    console.log(`✓ domains.json 无私有仓路径（扫描 ${SCAN_FILES.length} 个文件）`);
    return;
  }
  console.error("✗ domains.json 泄露私有仓/内网路径 —— 公开载荷不得含：");
  for (const h of hits) console.error(`  ${h.file}  "${h.path}"  (匹配 ${h.pattern})`);
  process.exit(1);
}

if (isEntrypoint(import.meta.url)) main();