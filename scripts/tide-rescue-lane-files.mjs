#!/usr/bin/env node
// ── 按文件抢救：lane 分支上的交付文件 → main（2026-12-16, 前滚失败的兜底）──
//
// 病：lane 的「交付前滚到 main」在并发下反复失败（main 被另一 lane 的临时
// .land-* 占着），交付只在 lane 分支；reader 判 delivery newer than green base
// → 卡永久 waiting。全量 merge 不可行（lane 分支基于旧 main，会把 main 的新
// 工作回退成删除）。
//
// 本工具只做一件事：对每张指定卡的 files 白名单，如果在 main 缺失，就从该
// change 的 lane 分支取「该文件的最新提交版本」写进 main 的临时工作树。
// 不带分支历史、不 merge、不删除任何文件。
//
// 用法：node scripts/tide-rescue-lane-files.mjs [--apply] [--json]
//   缺省 dry-run（只报告会写哪些文件）。
// 退出码：0=无需抢救或已写；1=有冲突/写失败；2=判不出

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPgBackend, syncSqlLines } from "../lib/tide-sync-db.js";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const asJson = argv.includes("--json");
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: opts.timeout ?? 30_000, cwd: opts.cwd, stdio: opts.stdio ?? ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) {
    if (opts.allowFail) return null;
    throw e;
  }
}
function sql(q) {
  // PG 优先（2026-12-19 直连面迁移）：PG 是台账后端时走 PgSyncDatabase。
  if (isPgBackend()) return syncSqlLines(q).join("\n");
  return sh("sqlite3", ["-cmd", ".timeout 5000", DB, q]) ?? "";
}

/** lane 分支名候选（drive/<slug>，可能截短）。 */
function laneBranchesOf(changeId) {
  const slug = String(changeId).replace(/^tide-/, "").replace(/[^a-z0-9]/g, "-");
  const out = sh("git", ["-C", REPO, "branch", "-r", "--format=%(refname:short)"]) ?? "";
  const all = out.split("\n").map((s) => s.trim()).filter((b) => b.includes("/drive/"));
  const names = new Set();
  for (const b of all) {
    const bare = b.replace(/^[^/]+\//, ""); // gitee/drive/x → drive/x
    if (!bare.startsWith("drive/")) continue;
    const s = bare.slice("drive/".length);
    if (s === slug || s === slug.slice(0, 14) || (s.length >= 8 && slug.startsWith(s.slice(0, Math.min(s.length, 12))))) names.add(b);
  }
  return [...names];
}

/** 该文件在 lane 分支上的最新提交版本（40 字符 blob 路径 or null）。 */
function latestOnLane(branch, file) {
  const sha = sh("git", ["-C", REPO, "log", "-1", "--format=%H", branch, "--", file], { allowFail: true });
  return sha || null;
}

function fileInMain(file) {
  return spawnSync("git", ["-C", REPO, "cat-file", "-e", `gitee/main:${file}`], { stdio: "ignore" }).status === 0;
}

const cards = sql(
  "SELECT task_id || char(9) || change_id || char(9) || CAST(card AS TEXT) FROM task_ledger WHERE status='ready'",
).split("\n").filter(Boolean).map((line) => {
  const [taskId, changeId, card] = line.split("\t");
  let files = [];
  try {
    const c = JSON.parse(card || "{}");
    files = c?.source?.tide?.files ?? [];
  } catch { /* ignore */ }
  return { taskId, changeId, files: Array.isArray(files) ? files.filter((f) => typeof f === "string" && f.trim()) : [] };
}).filter((c) => c.files.length);

const plan = [];
for (const c of cards) {
  const missing = c.files.filter((f) => !fileInMain(f));
  if (missing.length === 0) continue;
  const branches = laneBranchesOf(c.changeId);
  if (branches.length === 0) continue;
  for (const f of missing) {
    for (const br of branches) {
      const sha = latestOnLane(br, f);
      if (sha) { plan.push({ taskId: c.taskId, changeId: c.changeId, file: f, branch: br, sha }); break; }
    }
  }
}

if (asJson) {
  console.log(JSON.stringify({ rescues: plan, applied: [] }, null, 1));
} else {
  console.log(`tide-rescue-lane-files: ready 卡 ${cards.length} 张，缺失文件可抢救 ${plan.length} 个`);
  for (const p of plan) console.log(`  ${p.taskId}  ${p.file}  ← ${p.branch}@${p.sha.slice(0, 8)}`);
}

if (!apply || plan.length === 0) process.exit(plan.length ? 0 : 0);

// apply：在 main 的临时 worktree 里逐文件 checkout + commit（一次一个 change，便于回滚）
const probes = [...new Set(plan.map((p) => p.changeId))];
let failed = 0;
const applied = [];
const WT = path.join(os.tmpdir(), `fd-rescue-${Date.now()}`);
try {
  sh("git", ["-C", REPO, "worktree", "add", "-q", "--detach", WT, "gitee/main"], { timeout: 120_000 });
  for (const changeId of probes) {
    const items = plan.filter((p) => p.changeId === changeId);
    let wrote = 0;
    for (const it of items) {
      const dest = path.join(WT, it.file);
      if (existsSync(dest)) continue; // main 已经在别处有了（并发会话写的）
      mkdirSync(path.dirname(dest), { recursive: true });
      try {
        const content = sh("git", ["-C", REPO, "show", `${it.sha}:${it.file}`], { timeout: 30_000 });
        writeFileSync(dest, content + "\n");
        wrote += 1;
      } catch { failed += 1; }
    }
    if (wrote > 0) {
      sh("git", ["-C", WT, "add", "-A"]);
      sh("git", ["-C", WT, "commit", "-q", "-m", `rescue(${changeId}): 前滚失败的交付文件从 lane 分支抢救\n\n${items.map((i) => `${i.file} ← ${i.branch}@${i.sha.slice(0, 8)}`).join("\n")}\n\n前滚 worktree add main 在并发下失败（.land-* 互撞），交付只在 lane 分支；\nreader 判 delivery newer than green base → 卡永久 waiting。按文件粒度抢救，\n不 merge、不删除。`]);
      applied.push(changeId);
    }
  }
  if (applied.length) {
    sh("git", ["-C", WT, "push", "gitee", "HEAD:main"], { timeout: 120_000 });
  }
} finally {
  sh("git", ["-C", REPO, "worktree", "remove", "--force", WT], { allowFail: true, timeout: 60_000 });
}
console.log(`已抢救 ${applied.length} 个 change 的缺失文件（失败 ${failed}）`);
process.exit(failed > 0 ? 1 : 0);
