#!/usr/bin/env node
// ── 静默未托管 worktree 的回收（7 天规则，只删「什么都没有」的树）───────────
//
// 背景：托管登记表（~/.facet/worktrees）只覆盖新机制创建的树，历史上
// `git worktree add` 手搓出来的 90–110 棵 `*-wt` 都不在册；而
// tide-worktree-gc 已明确拒绝对未托管树做「按名字猜所有权」的删除。
// 结果就是：磁盘 98%，却没有任何一条规则会回收它们。
//
// 本脚本补的是「**证明无损失**之后的回收」，四条硬闸全过才动手：
//   1. 工作区完全干净（含未跟踪文件）—— 有任何未收集产物就不动；
//   2. HEAD 已是 origin/main 的祖先 —— 提交都在主线上，删掉不丢代码；
//   3. 静默 ≥ N 天（默认 7）—— 按 .git/index 与目录 mtime 判；
//   4. 没有任何活进程 cwd 落在里面；lsof 读不到就整体 fail-closed。
// 满足后只做 `git worktree remove`（分支引用保留，所以即使误判也能从分支恢复），
// 并 `git worktree prune` 清掉元数据。
//
// 用法：
//   node scripts/tide-worktree-idle-retire.mjs [--root DIR] [--days 7] [--apply] [--json]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const value = (n, dflt) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const apply = has("apply");
const asJson = has("json");
const root = path.resolve(value("root", path.join(os.homedir(), "finddata")));
const days = Number(value("days", process.env.TIDE_WORKTREE_IDLE_RETIRE_DAYS || "7"));
const mainRef = process.env.TIDE_WORKTREE_MAIN_REF || "origin/main";

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function trySh(cmd, args, opts = {}) {
  try {
    return sh(cmd, args, opts);
  } catch {
    return null;
  }
}

function sizeKb(dir) {
  const out = trySh("du", ["-sk", dir]);
  return out ? Number(out.split(/\s+/)[0]) || 0 : 0;
}

function liveCwdSet() {
  try {
    const out = execFileSync("lsof", ["-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] });
    const set = new Set();
    for (const line of out.split("\n")) if (line.startsWith("n") && line.length > 1) set.add(line.slice(1));
    return set;
  } catch {
    return null; // fail-closed
  }
}

function judge(wtPath, { cwds, now, minIdleMs }) {
  let real;
  try {
    real = fs.realpathSync(wtPath);
  } catch {
    return { ok: false, why: "unresolvable path" };
  }
  for (const c of cwds) if (c === real || String(c).startsWith(real + path.sep)) return { ok: false, why: "held by live process" };
  const status = trySh("git", ["-C", wtPath, "status", "--porcelain", "--untracked-files=all"], { timeout: 120_000 });
  if (status === null) return { ok: false, why: "git status unreadable" };
  if (status !== "") return { ok: false, why: `dirty (${status.split("\n").length} path(s) uncollected)` };
  if (trySh("git", ["-C", wtPath, "rev-parse", "--verify", "--quiet", "HEAD"]) === null) return { ok: false, why: "no HEAD" };
  const merged = trySh("git", ["-C", wtPath, "merge-base", "--is-ancestor", "HEAD", mainRef]) !== null;
  if (!merged) return { ok: false, why: `HEAD not merged into ${mainRef}` };
  // 静默判定用「最后一次提交时间」，**不是** .git/index 的 mtime：
  // 任何一次 `git status` 都会刷新 index，我们自己的巡检就会把一棵三个月
  // 没动的树judge成「半小时前刚用过」（实测 90 棵全被这条骗过）。
  const ctRaw = trySh("git", ["-C", wtPath, "log", "-1", "--format=%ct", "HEAD"], { timeout: 30_000 });
  const commitMs = ctRaw && /^\d+$/.test(ctRaw) ? Number(ctRaw) * 1000 : null;
  if (commitMs === null) return { ok: false, why: "no commit activity stamp" };
  const idleMs = now - commitMs;
  if (idleMs < minIdleMs) return { ok: false, why: `active ${(idleMs / 3600_000).toFixed(1)}h ago` };
  return { ok: true, idleDays: Number((idleMs / 86_400_000).toFixed(1)) };
}

function main() {
  const now = Date.now();
  const minIdleMs = days * 86_400_000;
  const cwds = liveCwdSet();
  if (cwds === null) {
    console.error("tide-worktree-idle-retire: lsof unreadable — fail-closed, 什么都不删");
    return 2;
  }
  let ents = [];
  try {
    ents = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    console.error(`tide-worktree-idle-retire: cannot read ${root}`);
    return 2;
  }
  const rows = [];
  let reclaimKb = 0;
  for (const ent of ents) {
    if (!ent.isDirectory() || !/-wt($|-)/.test(ent.name)) continue;
    const wtPath = path.join(root, ent.name);
    if (!fs.existsSync(path.join(wtPath, ".git"))) continue;
    const v = judge(wtPath, { cwds, now, minIdleMs });
    if (!v.ok) {
      rows.push({ wt: wtPath, retired: false, why: v.why });
      continue;
    }
    const kb = sizeKb(wtPath);
    let retired = false;
    let why = null;
    if (apply) {
      const common = trySh("git", ["-C", wtPath, "rev-parse", "--git-common-dir"]);
      try {
        sh("git", ["--git-dir", common || wtPath, "worktree", "remove", "--force", wtPath], { timeout: 180_000 });
        trySh("git", ["--git-dir", common || wtPath, "worktree", "prune"]);
        retired = true;
      } catch (err) {
        why = String(err?.stderr || err?.message || err).slice(0, 200);
      }
    }
    if (retired || !apply) reclaimKb += kb;
    rows.push({ wt: wtPath, idleDays: v.idleDays, kb, retired, why });
  }
  if (asJson) {
    console.log(JSON.stringify({ root, days, apply, mainRef, reclaimKb, rows }, null, 1));
    return 0;
  }
  const mb = (kb) => `${(kb / 1024).toFixed(0)}MB`;
  const hits = rows.filter((r) => r.idleDays !== undefined);
  console.log(`tide-worktree-idle-retire: root=${root} 天数=${days} mainRef=${mainRef} apply=${apply}`);
  console.log(`  符合「干净 + 已合入 + 静默≥${days}d + 无活进程」= ${hits.length} 个，可回收 ${mb(reclaimKb)}${apply ? `（已回收 ${hits.filter((r) => r.retired).length} 个）` : "（dry-run）"}`);
  for (const r of hits) console.log(`  ${r.retired ? "removed" : apply ? "KEPT" : "would"} ${path.basename(r.wt)} — 静默 ${r.idleDays}d，${mb(r.kb)}${r.why ? ` [${r.why}]` : ""}`);
  return 0;
}

process.exitCode = main();
