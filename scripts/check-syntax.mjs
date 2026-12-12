#!/usr/bin/env node
// ── 语法门：每个运行时 JS/TS 入口必须能过 `node --check` ────────────────
//
//    node scripts/check-syntax.mjs
//
// 2026-12-05 事故：`gateway/index.js` 多了一个 `});`，语法错。它通过了当时
// 所有门禁、出了镜像、滚上生产 → platform CrashLoopBackOff → 全站不可用。
// 没有一道闸会「解析」这个文件：单测按需 import 具体模块，lint 只看风格，
// image.yml 的 smoke 在容器启动后才跑（那时已经晚了）。
//
// 语法错是最便宜就能抓到的错误，代价却是整站停摆。所以补这一道：把运行时
// 入口逐个交给 `node --check`。它只解析不执行，几秒跑完。

import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

/** 运行时入口与目录：与 check-committed-tree 的 RUNTIME_ROOTS 同口径。 */
const TARGETS = [
  "server.js",
  "gateway",
  "server",
  "lib",
  "supervisor",
  "bootstrap",
  "agent-runner",
  "services",
];
const EXT = new Set([".js", ".mjs", ".cjs"]);

async function walk(rel) {
  const abs = path.join(ROOT, rel);
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return [rel].filter((p) => EXT.has(path.extname(p))); // 单个文件
  }
  const out = [];
  for (const e of entries) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const next = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...(await walk(next)));
    else if (EXT.has(path.extname(e.name))) out.push(next);
  }
  return out;
}

const files = (await Promise.all(TARGETS.map((t) => walk(t)))).flat();
if (files.length === 0) {
  console.error("check-syntax: 没找到任何运行时文件——扫描根写错了？");
  process.exit(2);
}

const failures = [];
for (const file of files) {
  try {
    await run(process.execPath, ["--check", path.join(ROOT, file)]);
  } catch (err) {
    const msg = String(err.stderr || err.message || "")
      .split("\n")
      .slice(0, 6)
      .join("\n");
    failures.push({ file, msg });
  }
}

if (failures.length > 0) {
  console.error(`✗ ${failures.length}/${files.length} 个文件语法不合法：\n`);
  for (const f of failures) console.error(`${f.file}\n${f.msg}\n`);
  console.error("语法错会让镜像起不来——修完再提交。");
  process.exit(1);
}

console.log(`✓ ${files.length} 个运行时文件语法合法`);
