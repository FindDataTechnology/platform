#!/usr/bin/env node
// ── 探针：done 卡的白名单代码文件必须最终在 main（2026-12-16 普查产物）──
//
// 病（今晚第 4-5 次实撞）：collector 只搬部分文件（change 目录、被 import 的
// lib 丢在 lane 分支）、或交付根本没提交（留在 lane worktree 的脏状态里），
// 卡的台账状态却是 done。下游表现千奇百怪：CI MODULE_NOT_FOUND（mirror 的
// split-facet-repo）、verify 永远红、另一个 change 的判据引用缺失文件。
//
// 判据：对每张 done 卡，取 card.source.tide.files（白名单），代码类文件
// （scripts/ lib/ server/ facet/ e2e/ test/ web/ packages/ 前缀且非 .md）
// 必须在 gitee/main 存在。
//   退出码 0 = 全部在｜1 = 有缺失（逐条具名 + 告知从哪抢救）｜2 = 判不出
//
// 用法：node scripts/probe-delivered-files-in-main.mjs [--json] [--limit N]

import { execFileSync } from "node:child_process";
import path from "node:path";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DB = process.env.TIDE_DB || path.join(process.env.HOME ?? "", ".facet", "tide.db");

const CODE_PREFIXES = ["scripts/", "lib/", "server/", "facet/", "e2e/", "test/", "web/", "packages/", "agent-runner/", "mcp/"];

function inMain(file) {
  try {
    execFileSync("git", ["-C", REPO, "cat-file", "-e", `gitee/main:${file}`], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

function main() {
  let rows;
  try {
    const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, "SELECT change_id || char(9) || card FROM task_ledger WHERE status='done'"], {
      encoding: "utf8", timeout: 30_000, maxBuffer: 64 << 20,
    });
    rows = out.split("\n").filter(Boolean);
  } catch (e) {
    console.error(`probe-delivered-files: 台账读不出（${e?.message ?? e}）— 判不出`);
    return 2;
  }
  const missing = new Map(); // file → Set(changeId)
  let checked = 0;
  for (const row of rows) {
    const [changeId, cardJson] = row.split("\t");
    let files = [];
    try {
      files = JSON.parse(cardJson ?? "{}")?.source?.tide?.files ?? [];
    } catch { continue; }
    for (const f of files) {
      if (typeof f !== "string" || !f || f.endsWith("/") || f.endsWith(".md")) continue;
      if (!CODE_PREFIXES.some((p) => f.startsWith(p))) continue;
      checked += 1;
      if (!inMain(f)) {
        if (!missing.has(f)) missing.set(f, new Set());
        missing.get(f).add(changeId);
      }
    }
  }
  const entries = [...missing.entries()].map(([file, changes]) => ({ file, changes: [...changes].sort() }));
  if (asJson) {
    console.log(JSON.stringify({ checked, missing: entries }, null, 1));
    return entries.length ? 1 : 0;
  }
  console.log(`probe-delivered-files: 检查 ${checked} 个白名单代码文件（done 卡），main 缺失 ${entries.length} 个`);
  for (const e of entries) console.log(`  ✗ ${e.file}  ← ${e.changes.join(", ")}`);
  if (entries.length) {
    console.log("  抢救：文件在 lane 分支的用 tide-rescue-lane-files.mjs；只在 lane worktree 脏状态里的从 worktree 拷（测试先跑绿）。");
    return 1;
  }
  return 0;
}

process.exit(main());
