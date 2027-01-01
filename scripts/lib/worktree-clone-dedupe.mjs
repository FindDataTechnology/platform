// ── APFS clone dedupe for worktree bulk directories ─────────────────────────
//
// 问题（2026-12-21 实测，Mac mini M1 / 8GB）：每个 drive worktree 都是完整
// checkout，`openspec/`（116MB）在 110 个 worktree 里被复制了 110 份 → 约
// 12GB 纯重复。它不能像 `node_modules` 那样被排除：Tide 的变更记录会写进
// `<worktree>/openspec/changes/<id>/`，sparse-checkout 一排除，任务实施当场坏。
//
// 做法：不排除、不共享、不改写 —— 用 APFS **写时复制（clone）** 重建这份
// 目录。clone 之后每个 worktree 仍持有自己的独立 inode 树，任何写入立刻
// 分叉，语义与完整复制逐字节相同；但在被改之前不占额外磁盘。
//
// 安全前置（任一不满足就不动）：目标目录存在 → worktree `git status` 全干净
// → 源目录存在 → 本卷支持 clone（探针实测）→ 复制后按「路径+大小」清单
// 逐条比对 → 再 `git status` 复核仍干净。任何一步失败即回滚（保留原目录副本
// 到临时位置再恢复）。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 默认参与去重的重目录；可用 TIDE_WORKTREE_DEDUPE_DIRS="a/b,c" 覆盖。
 *
 * 为什么不整个 `openspec/`：每棵 worktree 的 `openspec/changes/<自己的id>/`
 * 内容必然不同，整目录清单永远不相等 → 分组只剩单成员，一分钱也省不下来
 * （实测 107 棵只匹配到 1.1GB）。真正的重复在**归档历史**与**规格正文**：
 * `openspec/changes/archive` 实测 109MB/棵（1981 个已归档 change）、
 * `openspec/specs` 7MB/棵。按目录粒度分组后才是 12GB 的量级。 */
export const DEFAULT_DEDUPE_DIRS = ["openspec/specs", "openspec/changes/archive"];

export function dedupeDirs(env = process.env) {
  const raw = String(env.TIDE_WORKTREE_DEDUPE_DIRS ?? "").trim();
  if (!raw) return DEFAULT_DEDUPE_DIRS;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 120_000,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
}

function trySh(cmd, args, opts = {}) {
  try {
    return sh(cmd, args, opts);
  } catch {
    return null;
  }
}

/** du -sk → 目录实际占用 KB（clone 后应为个位数）。 */
export function dirSizeKb(dir) {
  const out = trySh("du", ["-sk", dir]);
  if (!out) return null;
  const m = out.trim().match(/^(\d+)/);
  return m ? Number(m[1]) : null;
}

/** 「相对路径 + 字节数」清单，用于证明 clone 与源逐条一致（不看时间戳）。 */export function manifestOf(dir) {
  const lines = [];
  const walk = (abs, rel) => {
    let ents;
    try {
      ents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      const childAbs = path.join(abs, ent.name);
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        lines.push(`d ${childRel}`);
        walk(childAbs, childRel);
      } else if (ent.isSymbolicLink()) {
        let target = "";
        try {
          target = fs.readlinkSync(childAbs);
        } catch {
          target = "?";
        }
        lines.push(`l ${childRel} -> ${target}`);
      } else if (ent.isFile()) {
        let size = -1;
        try {
          size = fs.statSync(childAbs).size;
        } catch {
          size = -1;
        }
        lines.push(`f ${childRel} ${size}`);
      }
    }
  };
  walk(dir, "");
  return lines.join("\n");
}

/** 现有卷是否真的支持 clone（不靠「大概是 APFS」猜）。 */
export function cloneSupported(dir, { tmp = os.tmpdir() } = {}) {
  const probeDir = path.join(path.dirname(dir), `.clone-probe-${process.pid}-${Date.now()}`);
  const src = path.join(probeDir, "src");
  try {
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "probe.bin"), "x".repeat(4096));
    const out = trySh("cp", ["-c", path.join(src, "probe.bin"), path.join(probeDir, "clone.bin")]);
    if (out === null) return false;
    return fs.existsSync(path.join(probeDir, "clone.bin"));
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(probeDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

function gitStatusPorcelain(wtPath) {
  const out = trySh("git", ["-C", wtPath, "status", "--porcelain", "--untracked-files=all"], { timeout: 90_000 });
  return out === null ? null : out.trim();
}

/** 用 clone 重建 dst（内容取自 src=R 的同内容目录）。失败即回滚。 */
function cloneReplace(src, dst, { wtPath = null } = {}) {
  // 备份必须放在 worktree **外面**：放里面会被 `git status` 看成新增未跟踪目录，
  // 于是「clone 后工作区状态必须不变」的校验必然失败（实测 23 棵全报 ERR）。
  const stageDir = path.join(path.dirname(wtPath || path.dirname(dst)), `.dedupe-staging-${process.pid}`);
  fs.mkdirSync(stageDir, { recursive: true });
  const backup = path.join(stageDir, path.basename(dst));
  const expect = manifestOf(src);
  const statusBefore = wtPath ? gitStatusPorcelain(wtPath) : "";
  fs.renameSync(dst, backup);
  try {
    // ditto --cloning 是 macOS 上能保留 xattr/ACL 的 clone 方式；没有就退回 cp -cRp。
    const ditto = trySh("ditto", ["--cloning", src, dst], { timeout: 300_000 });
    if (ditto === null || !fs.existsSync(dst)) {
      trySh("rm", ["-rf", dst]);
      const cp = trySh("cp", ["-cRp", src, dst], { timeout: 300_000 });
      if (cp === null) throw new Error("clone copy failed (ditto + cp -c both failed)");
    }
    const got = manifestOf(dst);
    if (got !== expect) throw new Error("clone content differs from source manifest");
    // 删备份前先确认 worktree 工作区状态没变，否则把原件放回去。
    if (wtPath) {
      const statusAfter = gitStatusPorcelain(wtPath);
      if (statusAfter === null || statusAfter !== statusBefore) {
        throw new Error(`worktree status changed after clone (${statusAfter ? statusAfter.split("\n")[0] : "unreadable"})`);
      }
    }
    fs.rmSync(backup, { recursive: true, force: true });
    try { fs.rmdirSync(stageDir); } catch { /* other clones still staging */ }
    return { ok: true };
  } catch (err) {
    try {
      if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      // 备份目录名与 dst 不同，rename 回原位
      fs.renameSync(backup, dst);
    } catch {
      /* best effort rollback */
    }
    try { fs.rmdirSync(stageDir); } catch { /* not empty yet */ }
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/**
 * 对一个 worktree 里的重目录做 clone 去重。
 * sourcePath 必须是**内容与本树一致**的目录（见 grouping 说明：同内容分组后
 * 取组内第一棵没动过的树做源）。只处理干净（无任何未提交改动）的 worktree。
 */
export function dedupeWorktree({ wtPath, sourcePath, dirs = DEFAULT_DEDUPE_DIRS, apply = false } = {}) {
  const results = [];
  const status = gitStatusPorcelain(wtPath);
  if (status === null) return { ok: false, why: "git status unreadable", results };
  if (status !== "") return { ok: false, why: "worktree dirty (unstaged/untracked content)", results };
  for (const rel of dirs) {
    const dst = path.join(wtPath, rel);
    const src = path.join(sourcePath, rel);
    if (!fs.existsSync(dst)) {
      results.push({ rel, skipped: "missing-in-worktree" });
      continue;
    }
    if (!fs.existsSync(src)) {
      results.push({ rel, skipped: "missing-in-source" });
      continue;
    }
    const beforeKb = dirSizeKb(dst);
    if (!apply) {
      results.push({ rel, wouldDedupe: true, beforeKb });
      continue;
    }
    const cloned = cloneReplace(src, dst, { wtPath });
    const afterKb = cloned.ok ? dirSizeKb(dst) : beforeKb;
    if (!cloned.ok) {
      results.push({ rel, error: cloned.error, beforeKb });
      continue;
    }
    const after = gitStatusPorcelain(wtPath);
    if (after === null || after !== "") {
      results.push({ rel, error: `git status changed after clone (${after ? after.split("\n")[0] : "unreadable"})`, beforeKb, afterKb });
      continue;
    }
    results.push({ rel, deduped: true, beforeKb, afterKb, savedKb: (beforeKb ?? 0) - (afterKb ?? 0) });
  }
  return { ok: results.every((r) => !r.error), results };
}

/** 解析某 worktree 对应的主仓库（源目录候选）：取 common dir 的 worktree 主树。 */
export function mainWorktreeOf(wtPath) {
  const out = trySh("git", ["-C", wtPath, "worktree", "list", "--porcelain"]);
  if (!out) return null;
  const first = out.split("\n").find((l) => l.startsWith("worktree "));
  if (!first) return null;
  const mainPath = first.slice("worktree ".length).trim();
  return mainPath === path.resolve(wtPath) ? null : mainPath;
}

/** 清单摘要：内容相同的目录得到相同摘要，用来分组找 clone 源。 */
export function manifestDigest(dir) {
  return createHash("sha256").update(manifestOf(dir)).digest("hex");
}
