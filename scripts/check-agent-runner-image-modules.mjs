#!/usr/bin/env node
// ── check-agent-runner-image-modules: agent-runner 镜像闭包闸 ───────────────
//
// WHY (2026-12-13 07:00, b7 实测): agent-runner/compose-acp.js static-imports
// ../claude/settings.js (tool-face module, ecca512e8), but the Dockerfile only
// COPYed /app/agent-runner — the runner role crashlooped in fd-prod with
// ERR_MODULE_NOT_FOUND (3 pods 0/1, masked by a concurrent disk-pressure
// recovery narrative). Same family as the facet COPY gate (11-21): a
// whitelist COPY line + a new cross-dir import = boot-time crash.
//
// 判据：从 agent-runner/index.js 出发生成相对 import 闭包；闭包内每个文件
// 的**顶层目录**（agent-runner/ claude/ lib/ server/ …）必须有一条从 builder
// COPY 到同名目录的 Dockerfile 行。整目录 COPY 是这台镜像的既有形态，所以
// 按目录判是诚实的窄判据（不是按单文件白名单）。
//
// Exit: 0 = 全覆；1 = 有目录未被 COPY；2 = 判不出（无 Dockerfile / 无入口）。

import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const ENTRY = "agent-runner/index.js";
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)[^'"]*from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;

function relativeImports(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (spec && spec.startsWith(".")) out.push(spec);
  }
  return out;
}

function closure(repo, entry, seen = new Set()) {
  const abs = path.resolve(repo, entry);
  if (seen.has(abs)) return seen;
  seen.add(abs);
  for (const spec of relativeImports(abs)) {
    const base = path.normalize(path.join(path.dirname(abs), spec));
    const candidates = [base, `${base}.js`, `${base}.mjs`, path.join(base, "index.js")].filter((c) => fs.existsSync(c) && fs.statSync(c).isFile());
    if (candidates[0]) closure(repo, path.relative(repo, candidates[0]), seen);
  }
  return seen;
}

/** What the Dockerfile COPYs from builder: whole top-level dirs + exact files. */
export function copiedFromBuilder(dockerfile) {
  const text = fs.readFileSync(dockerfile, "utf8");
  const dirs = new Set(); // /app/<dir> ./<dir>
  const files = new Set(); // /app/a/b.js ./a/b.js (narrow one-file copies)
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const d = /^COPY\s+(?:--\S+\s+)*--from=builder\s+\/app\/([A-Za-z0-9._-]+)\s+\.\/\1\s*$/.exec(line);
    if (d) { dirs.add(d[1]); continue; }
    const f = /^COPY\s+(?:--\S+\s+)*--from=builder\s+\/app\/([A-Za-z0-9._/-]+\.[A-Za-z0-9]+)\s+\.\/\S+\s*$/.exec(line);
    if (f) files.add(f[1]);
  }
  return { dirs, files };
}

function main() {
  const repoArg = process.argv.indexOf("--repo");
  const repo = repoArg > 0 ? path.resolve(process.argv[repoArg + 1]) : REPO;
  const dockerfile = path.join(repo, "Dockerfile");
  if (!fs.existsSync(dockerfile)) { console.log("UNDETERMINED: no Dockerfile"); return 2; }
  if (!fs.existsSync(path.join(repo, ENTRY))) { console.log(`UNDETERMINED: no ${ENTRY}`); return 2; }
  const closureFiles = [...closure(repo, ENTRY)];
  const { dirs, files: exact } = copiedFromBuilder(dockerfile);
  const missing = [];
  for (const f of closureFiles) {
    const relPath = path.relative(repo, f).split(path.sep).join("/");
    const top = relPath.includes("/") ? relPath.split("/")[0] : null; // root files ride other COPYs
    if (!top) continue;
    if (top === "node_modules") continue; // resolved at install time, not source
    if (dirs.has(top) || exact.has(relPath)) continue;
    missing.push(relPath);
  }
  if (missing.length) {
    console.log(`FAIL: ${missing.length} module(s) in agent-runner's import closure are not COPYed into the image:`);
    for (const m of missing) console.log(`  - ${m}`);
    console.log("  → add a whole-dir COPY (/app/<dir> ./<dir>) or an exact-file COPY, or the runner role crashloops on boot");
    return 1;
  }
  console.log(`OK: all ${closureFiles.length} modules in agent-runner/index.js's closure ship (${dirs.size} dir COPYs, ${exact.size} exact-file COPYs)`);
  return 0;
}

if (isEntrypoint(import.meta.url)) process.exit(main());
