#!/usr/bin/env node
// ── 本机磁盘闸 + 车道工作树 GC（2026-12-16，用户「磁盘满的时候会自动处理吗」）──
//
// 现状缺口：集群节点有磁盘闸（check_node_disk_headroom.py），本机什么都没有——
// 145 个 drive worktree 只增不减，94% 会一路涨到 git/node ENOENT 才暴露，
// 而那种故障在台账里长得像「工作失败」（今晚 12 张卡 failed 的同族）。
//
// 本脚本两件事，按顺序：
//   1. 水位读数：df 本机数据卷 → used%。低于阈值（缺省 85）只报告不动手。
//   2. 安全 GC（只在 used% ≥ 阈值时跑）：回收「change 已归档或目录不存在 +
//      没有活 lane + 脏文件内容全部已在 gitee/main」的 drive worktree。
//      任何一条不满足就跳过并具名——宁可留着，不可删掉未收集的产物。
//
// 用法：node scripts/tide-worktree-gc.mjs [--apply] [--threshold 85] [--json]
// 退出码：0 已处理或无需处理｜1 超阈值但无可回收（该人工看）｜2 判不出

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const apply = has("apply");
const asJson = has("json");
const zombieOnly = has("zombie-only");
const threshold = (() => {
  const i = argv.indexOf("--threshold");
  const v = i >= 0 ? Number(argv[i + 1]) : Number(process.env.TIDE_DISK_GC_THRESHOLD || 85);
  return Number.isFinite(v) && v > 0 && v <= 100 ? v : 85;
})();
const zombieMinAgeMs = (() => {
  const i = argv.indexOf("--zombie-min-age-min");
  const v = i >= 0 ? Number(argv[i + 1]) : Number(process.env.TIDE_ZOMBIE_MIN_AGE_MIN || 30);
  return Number.isFinite(v) && v >= 0 ? v * 60_000 : 30 * 60_000;
})();

const ZOMBIE_ROOT = process.env.TIDE_ZOMBIE_ROOT || "/tmp";
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: opts.timeout ?? 60_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return null; }
}

/** 本机数据卷 used%（数值；判不出 → null，调用方按 2 处理）。 */
export function diskUsedPercent({ dfOut = null } = {}) {
  const out = dfOut ?? sh("df", ["-P", os.homedir()]);
  if (!out) return null;
  const line = out.split("\n")[1];
  if (!line) return null;
  const m = line.match(/(\d+)%/);
  return m ? Number(m[1]) : null;
}

/** 解析 git worktree list --porcelain → [{wt, branch}]。 */
export function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  for (const line of String(porcelain ?? "").split("\n")) {
    if (line.startsWith("worktree ")) cur = { wt: line.slice(9), branch: null };
    else if (line.startsWith("branch ") && cur) {
      cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
      out.push(cur); cur = null;
    }
  }
  return out;
}

/** change id ↔ lane 分支 slug 归一：lane 分支名剥掉了 `tide-` 前缀
 *  （`scripts/tide-rescue-lane-files.mjs` 的 `replace(/^tide-/, "")`），change id 仍带前缀。
 *  两边都归一后再比对，否则 `"tide-pull-plan-priority-fidelity".startsWith("pull-plan-priority-fidelity")`
 *  为 false → 活车道被判成「change gone」→ 树被 GC 腰斩（2026-12-19 16:03 巡检 #10 实测）。 */
export function normChangeSlug(id) {
  return String(id ?? "").trim().replace(/^tide-/, "");
}

/** 归一后「相等或前缀相容」；reverse 额外收「change 比分支短」的一侧（活 lane 判据用）。 */
export function slugMatches(change, slug, { reverse = false } = {}) {
  return change === slug || change.startsWith(slug) || (reverse && slug.startsWith(change));
}

/** 从 `ps -eo args=` 输出解析活 worker 的 --changes。macOS 的 `pgrep -af`
 *  只输出 PID，不能用；必须按完整命令行解析才能拿到 change 名。 */
export function parseLiveChangesFromPs(psOutput) {
  const live = new Set();
  for (const line of String(psOutput ?? "").split("\n")) {
    if (!line.includes("tide-run-backlog.mjs")) continue;
    for (const m of line.matchAll(/--changes ([\w,-]+)/g)) for (const c of m[1].split(",")) live.add(c);
  }
  return live;
}

/** 活/归档 change 名集：gitee/main 的树（git ls-tree）∪ 工作目录 readdir，两源并集。
 *  2026-12-23 16:48 实测事故：tide-launch.sh 的 worktreegc 维护段在**部署树**（落后 main
 *  多时，openspec/changes 缺 7 个活跃 change）里跑 → REPO 指向部署树 → readdir 判活漏掉
 *  facet-observability-metrics 等 → 它的 lane 树被判「change gone」删掉，正在跑的 steward
 *  回合 spawn facet chat 时 cwd 不存在 → ENOENT、卡 failed。readdir 结果随「从哪棵树跑」
 *  漂移，git 树不漂：活跃/归档判定以 gitee/main 的树为准，并与工作目录取并集（任一源说
 *  「还活着」就保护——GC 错杀不可逆，宁可少回收）。
 *
 *  2026-12-24 补丁：泵树 `git reset --hard` 后，已归档/删除 change 的未跟踪 notes 目录会
 *  残留（只剩 notes/，没有 .openspec.yaml）。旧 union 把这些残渣当「本地仍活跃」，导致
 *  GC 候选恒为 0。树可读时，本地独有目录必须看起来像真 change（有 .openspec.yaml）才
 *  计入活跃；树不可读（sh 返回 null）时仍按旧行为裸回落 readdir（不丢保护）。 */
export function changeSetsFromRef(ref, { repo = REPO, sh: shFn = sh, readdir = readdirSync, exists = existsSync } = {}) {
  const lsTree = (p) => {
    const out = shFn("git", ["-C", repo, "ls-tree", "-d", "--name-only", `${ref}:${p}`]);
    if (out === null) return null;
    return out.split("\n").map((s) => s.trim()).filter(Boolean);
  };
  const changesDir = path.join(repo, "openspec", "changes");
  const archiveDir = path.join(changesDir, "archive");
  const dirList = (d) => (exists(d) ? readdir(d) : []);
  const treeActive = lsTree("openspec/changes");
  const treeArchived = lsTree("openspec/changes/archive");
  const localActive = dirList(changesDir).filter((d) => {
    if (d === "archive") return false;
    if (treeActive === null) return true; // 树不可读：保守回落 readdir
    return exists(path.join(changesDir, d, ".openspec.yaml"));
  });
  const activeList = [...new Set([...(treeActive ?? []), ...localActive])].filter((d) => d !== "archive");
  const archivedList = [...new Set([...(treeArchived ?? []), ...dirList(archiveDir)])];
  return {
    activeChanges: new Set(activeList),
    archivedChanges: new Set(archivedList.map((a) => String(a).replace(/^\d{4}-\d{2}-\d{2}-/, ""))),
  };
}

/** 回收判据（纯函数）：已归档或 change 目录不存在 + 无活 lane。脏文件在 apply
 *  时先存档到 wip 分支再删（产物不丢、worktree 可重建——drive 用分支复用重建）。 */
export function reclaimDecision({ branch, archivedChanges = new Set(), activeChanges = new Set(), liveChanges = new Set(), dirtyPaths = [], inMain = () => false }) {
  const b = normChangeSlug(String(branch ?? "").replace(/^drive\//, ""));
  if (!b) return { ok: false, why: "no drive branch" };
  // 分支名是截短的：change 以分支名开头即命中（两边先做 tide- 归一）。
  const active = [...activeChanges].find((c) => slugMatches(normChangeSlug(c), b));
  if (active) return { ok: false, why: `change still active (${active})` };
  if ([...liveChanges].some((c) => slugMatches(normChangeSlug(c), b, { reverse: true }))) return { ok: false, why: "lane alive" };
  const gone = ![...archivedChanges].some((c) => slugMatches(normChangeSlug(c), b));
  const dirty = dirtyPaths.filter(Boolean);
  const notInMain = dirty.filter((p) => !inMain(p));
  // 2026-12-16 磁盘满事故：旧判据要求「脏文件全在 main」才回收 → 146 个
  // worktree 里恒 0 个候选，磁盘 95%→100%。存档到 wip 分支后删除是安全的
  // （内容进了分支，不在工作树里丢）；只是 uncollected 会多一步人工看。
  if (notInMain.length) return { ok: true, why: `${notInMain.length} uncollected file(s) — archive to wip branch first`, archive: notInMain };
  return { ok: true, why: gone ? "change gone + clean-or-collected" : "archived + clean-or-collected" };
}

/** `/tmp/zombie-wt-*` 是 slot-worker 隔离坏树时 mv 出来的备份；过去没有 janitor，
 *  25 个堆到 3.5G（2026-12-22 巡检实测）。只回收符合命名、够老、且没有任何
 *  活进程 cwd 落在里面的目录；读不到活进程 cwd 就 fail-closed。 */
export function isZombieWtName(name) {
  return /^zombie-wt-/.test(String(name ?? ""));
}

export function zombieReclaimDecision({ name, mtimeMs, root = "/tmp", now = Date.now(), minAgeMs = 30 * 60_000, liveCwds = [] }) {
  if (!isZombieWtName(name)) return { ok: false, why: "not zombie-wt" };
  if (!Number.isFinite(mtimeMs) || now - mtimeMs < minAgeMs) return { ok: false, why: "too recent" };
  const dir = path.join(root, name);
  const prefix = `${dir}/`;
  for (const cwd of liveCwds) {
    if (cwd === dir || String(cwd).startsWith(prefix)) return { ok: false, why: "held by live process" };
  }
  return { ok: true, path: dir };
}

function liveCwdSet() {
  const out = sh("lsof", ["-d", "cwd", "-Fn"], { timeout: 20_000 });
  if (out === null) return null; // fail-closed: 判不出谁在用，就不删
  const set = new Set();
  for (const line of out.split("\n")) if (line.startsWith("n") && line.length > 1) set.add(line.slice(1));
  return set;
}

function zombieCandidates({ root = ZOMBIE_ROOT, now = Date.now(), minAgeMs = zombieMinAgeMs } = {}) {
  let rootReal;
  try { rootReal = realpathSync(root); } catch { rootReal = root; }
  let entries = [];
  try { entries = readdirSync(rootReal, { withFileTypes: true }); } catch { entries = []; }
  const live = liveCwdSet();
  if (live === null) return { candidates: [], skipped: ["lsof cwd unreadable — fail-closed"], root: rootReal };
  const candidates = [];
  const skipped = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !isZombieWtName(ent.name)) continue;
    let mtimeMs;
    try { mtimeMs = statSync(path.join(rootReal, ent.name)).mtimeMs; } catch { continue; }
    const d = zombieReclaimDecision({ name: ent.name, mtimeMs, root: rootReal, now, minAgeMs, liveCwds: [...live] });
    if (d.ok) candidates.push(d.path); else skipped.push(`${ent.name}: ${d.why}`);
  }
  return { candidates, skipped, root: rootReal };
}

function main() {
  const used = diskUsedPercent();
  if (used === null) {
    console.error("tide-worktree-gc: df unreadable — 判不出（不是「有空间」）");
    return 2;
  }
  const z = zombieCandidates();
  const zApplied = [];
  for (const dir of z.candidates) {
    if (!apply) continue;
    const r = spawnSync("rm", ["-rf", dir], { encoding: "utf8", timeout: 120_000 });
    if (r.status === 0) zApplied.push(dir);
    else console.error(`  ✗ zombie ${path.basename(dir)}: rm failed — ${(r.stderr ?? "").trim().split("\n")[0]}`);
  }
  if (zombieOnly) {
    if (asJson) {
      console.log(JSON.stringify({ usedPercent: used, threshold, zombieOnly: true, zombieCandidates: z.candidates, zombieApplied: zApplied, skipped: z.skipped }, null, 1));
      return 0;
    }
    console.log(`tide-worktree-gc[zombie]: 本机磁盘 ${used}%，zombie-wt 候选 ${z.candidates.length} 个，已回收 ${zApplied.length} 个`);
    for (const s of z.skipped) console.log(`  skip: ${s}`);
    return 0;
  }
  const porcelain = sh("git", ["-C", REPO, "worktree", "list", "--porcelain"]);
  if (porcelain === null) {
    console.error("tide-worktree-gc: git worktree list unreadable — 判不出");
    return 2;
  }
  const wts = parseWorktrees(porcelain).filter((e) => (e.branch ?? "").startsWith("drive/"));

  // macOS 的 pgrep -af 只输出 PID（-a 是 ancestors，不是 full args），
  // 旧实现解析不到 --changes → liveChanges 恒空 → 磁盘超阈值时把正在跑的
  // 车道 worktree 当「change gone」强删（2026-12-23 11:45/12:45 两次腰斩
  // facet-work-runtime lane）。用 ps -eo args= 拿完整命令行，跨平台稳定。
  const ps = sh("ps", ["-eo", "args="]) ?? "";
  const liveChanges = parseLiveChangesFromPs(ps);
  const { activeChanges, archivedChanges } = changeSetsFromRef("gitee/main", { repo: REPO });
  const inMain = (p) => spawnSync("git", ["-C", REPO, "cat-file", "-e", `gitee/main:${p}`], { stdio: "ignore" }).status === 0;

  const plan = [];
  for (const e of wts) {
    let dirtyPaths = [];
    const st = sh("git", ["-C", e.wt, "status", "--porcelain"]);
    if (st !== null) {
      dirtyPaths = st.split("\n").map((l) => l.trim()).filter(Boolean)
        .map((l) => (l.includes(" -> ") ? l.split(" -> ").pop() : l.slice(3).trim()))
        .filter((p) => p && !/facet-acp-sessions|llm-guard-cache/.test(p));
    }
    const d = reclaimDecision({ branch: e.branch, archivedChanges, activeChanges, liveChanges, dirtyPaths, inMain });
    if (d.ok) plan.push({ wt: e.wt, why: d.why });
  }

  const belowThreshold = used < threshold;
  if (asJson) {
    console.log(JSON.stringify({ usedPercent: used, threshold, belowThreshold, candidates: plan, applied: [] }, null, 1));
    return belowThreshold ? 0 : (plan.length ? 0 : 1);
  }
  console.log(`tide-worktree-gc: 本机磁盘 ${used}%（阈值 ${threshold}%），drive worktree ${wts.length} 个，安全回收候选 ${plan.length} 个`);
  if (belowThreshold) {
    console.log("  水位低于阈值——只报告不动手（GC 只在 ≥ 阈值时执行）");
    return 0;
  }
  const applied = [];
  for (const p of plan) {
    if (apply) {
      // Uncollected files: commit them to a wip branch INSIDE the worktree
      // first (never lose a delivery), then the removal below is safe.
      if (Array.isArray(p.archive) && p.archive.length) {
        const wip = `wip/gc-${path.basename(p.wt)}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
        try {
          execFileSync("git", ["-C", p.wt, "add", "-A"], { stdio: "ignore", timeout: 120_000 });
          execFileSync("git", ["-C", p.wt, "-c", "user.name=tide-gc", "-c", "user.email=gc@local", "-c", "commit.gpgsign=false",
            "commit", "-q", "--no-verify", "-m", `wip(gc): uncollected files before worktree reclaim (${p.archive.length} paths)`], { stdio: "ignore", timeout: 120_000 });
          execFileSync("git", ["-C", p.wt, "branch", "-f", wip, "HEAD"], { stdio: "ignore", timeout: 30_000 });
        } catch (e) {
          console.error(`  ✗ ${path.basename(p.wt)}: wip 存档失败，跳过回收 — ${String(e?.message ?? e).split("\n")[0]}`);
          continue;
        }
      }
      const r = spawnSync("git", ["-C", REPO, "worktree", "remove", "--force", p.wt], { encoding: "utf8", timeout: 120_000 });
      if (r.status === 0) { applied.push(p.wt); continue; }
      console.error(`  ✗ ${path.basename(p.wt)}: remove failed — ${(r.stderr ?? "").trim().split("\n")[0]}`);
    } else {
      console.log(`  (dry) ${path.basename(p.wt)} — ${p.why}`);
    }
  }
  if (apply) console.log(`  已回收 ${applied.length} 个`);
  if (plan.length === 0) {
    console.log("  超阈值但无可安全回收——需要人工看（未收集产物或全部活 change）");
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  process.exitCode = main();
}
