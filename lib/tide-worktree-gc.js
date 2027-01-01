// Merged-worktree garbage collector for Tide/FACET developer machines.
//
// Sprint packet worktrees are reclaimed by the run lifecycle itself (see
// `cleanupSprintRecord` and the `sprint loop` finalizer). What accumulates
// outside of any run are the long-lived per-task checkouts people/agents create
// with `git worktree add` next to the shared repo (~/finddata/*-wt). This module
// finds those and removes only the ones that are provably safe to drop:
//
//   - not the main worktree of the repo
//   - clean (no uncommitted changes) unless `includeDirty` asks for a patch backup
//   - merged: HEAD is an ancestor of the repo's main ref
//   - idle: last commit / directory mtime older than `olderThanDays`
//   - not protected: active/paused workstream repos, live worktree leases,
//     the supervisor's own repos, explicit protect list, or a cwd of a live process
//
// Removal goes through `git worktree remove --force` (falling back to rm +
// `git worktree prune`) so the shared repo's worktree registry stays clean.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { listLeases } from "./tide-worktree-lease.js";
import { resolveDispatchDir } from "./tide-slot-pool.js";

const MAIN_REF_CANDIDATES = [
  "refs/remotes/gitee/main",
  "refs/remotes/origin/main",
  "refs/remotes/origin/master",
  "refs/heads/main",
  "refs/heads/master",
];

const DAY_MS = 24 * 60 * 60 * 1000;

function git(cwd, args, { timeout = 30000 } = {}) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, status: r.status, stdout: String(r.stdout || ""), stderr: String(r.stderr || "") };
}

function realpathOrResolve(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function isInside(parent, child) {
  return child === parent || child.startsWith(parent + path.sep);
}

export function parseWorktreePorcelain(out) {
  const blocks = [];
  let cur = null;
  for (const rawLine of String(out || "").split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      if (cur) { blocks.push(cur); cur = null; }
      continue;
    }
    const idx = line.indexOf(" ");
    const key = idx === -1 ? line : line.slice(0, idx);
    const value = idx === -1 ? "" : line.slice(idx + 1);
    if (key === "worktree") {
      if (cur) blocks.push(cur);
      cur = { path: value, main: blocks.length === 0 && !blocks.some((b) => b.main) };
    } else if (key === "prunable" || key === "locked" || key === "bare" || key === "detached") {
      if (cur) cur[key] = true;
    } else if (cur) {
      cur[key] = value;
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

function busyCwds() {
  // One lsof call for every process cwd; best effort (missing binary / denied
  // processes simply contribute nothing). Used to never delete a worktree a
  // live process is sitting in.
  const out = new Set();
  try {
    const r = spawnSync("lsof", ["-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0 && !r.stdout) return out;
    for (const line of String(r.stdout || "").split("\n")) {
      if (line.startsWith("n/")) out.add(path.resolve(line.slice(1)));
    }
  } catch { /* best effort */ }
  return out;
}

function collectProtectedDirs({ protect = [], env = process.env, dispatchDir }) {
  const set = new Set();
  const add = (p) => { if (p && String(p).trim()) set.add(realpathOrResolve(String(p).trim())); };
  for (const p of protect) add(p);
  for (const p of String(env.FACET_WORKTREE_GC_PROTECT || "").split(path.delimiter)) add(p);
  if (env.TIDE_DRIVE_REPO) add(env.TIDE_DRIVE_REPO);
  // Workstream repos (active, paused — anything not archived) are live inputs
  // to the pump and must never be collected.
  try {
    const dir = path.join(dispatchDir, "workstreams");
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const ws = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
        if (ws && ws.status !== "archived" && ws.repo) add(ws.repo);
      } catch { /* ignore malformed workstream record */ }
    }
  } catch { /* no workstreams dir */ }
  // Worktrees holding a live lease belong to a running/queued packet.
  try {
    for (const lease of listLeases({ dispatchDir, activeOnly: true })) {
      if (lease?.worktree) add(lease.worktree);
      if (lease?.repoRoot) add(lease.repoRoot);
    }
  } catch { /* ignore lease store errors */ }
  return set;
}

function resolveMainRef(repoRoot) {
  for (const ref of MAIN_REF_CANDIDATES) {
    const r = git(repoRoot, ["rev-parse", "--verify", "--quiet", ref], { timeout: 15000 });
    const sha = r.stdout.trim();
    if (r.ok && sha) return { ref, sha };
  }
  return null;
}

function lastActivityMs(wt) {
  let last = 0;
  try { last = Math.max(last, fs.statSync(wt).mtimeMs); } catch { /* ignore */ }
  const logged = git(wt, ["log", "-1", "--format=%ct", "HEAD"], { timeout: 15000 });
  const ts = Number(String(logged.stdout || "").trim());
  if (Number.isFinite(ts) && ts > 0) last = Math.max(last, ts * 1000);
  return last;
}

function writeDirtyBackup(wt, backupDir) {
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const name = path.basename(wt) || "worktree";
    const diff = git(wt, ["diff", "HEAD"], { timeout: 120000 });
    fs.writeFileSync(path.join(backupDir, `${name}.diff`), diff.stdout || "");
    const status = git(wt, ["status", "--porcelain"], { timeout: 60000 });
    fs.writeFileSync(path.join(backupDir, `${name}.status.txt`), status.stdout || "");
    const untracked = git(wt, ["ls-files", "--others", "--exclude-standard"], { timeout: 60000 });
    fs.writeFileSync(path.join(backupDir, `${name}.untracked.txt`), untracked.stdout || "");
    return true;
  } catch { return false; }
}

/**
 * @param {object} opts
 * @param {string|null} opts.root            directory whose immediate children are worktrees of shared repos
 * @param {number} opts.olderThanDays        only collect worktrees idle for at least this many days
 * @param {boolean} opts.apply               actually remove (default: report only)
 * @param {boolean} opts.includeDirty        also collect dirty-but-merged worktrees after backing up their diff
 * @param {string[]} opts.protect            extra protected paths
 * @param {string|null} opts.backupDir       where includeDirty backups are written
 */
export function gcMergedWorktrees({
  root = null,
  env = process.env,
  olderThanDays = 7,
  apply = false,
  includeDirty = false,
  protect = [],
  backupDir = null,
} = {}) {
  const rootDir = path.resolve(root || env.FACET_WORKTREE_GC_ROOT || path.join(os.homedir(), "finddata"));
  const dispatchDir = resolveDispatchDir(env);
  const days = Number.isFinite(Number(olderThanDays)) && Number(olderThanDays) >= 0 ? Number(olderThanDays) : 7;
  const minAgeMs = days * DAY_MS;
  const report = {
    ok: true,
    root: rootDir,
    apply: Boolean(apply),
    olderThanDays: days,
    repos: 0,
    scanned: 0,
    candidates: [],
    removed: [],
    skipped: { main: 0, protected: 0, dirty: 0, unmerged: 0, young: 0, missing: 0, inUse: 0, noMainRef: 0 },
    errors: [],
  };
  if (!fs.existsSync(rootDir)) {
    report.ok = false;
    report.errors.push(`root not found: ${rootDir}`);
    return report;
  }

  const protectedSet = collectProtectedDirs({ protect, env, dispatchDir });
  const isProtected = (p) => {
    const rp = realpathOrResolve(p);
    for (const guarded of protectedSet) {
      if (isInside(guarded, rp) || isInside(rp, guarded)) return true;
    }
    return false;
  };
  const busy = busyCwds();

  // Group candidate checkouts by the repo they share (`--git-common-dir`).
  const groups = new Map();
  for (const name of fs.readdirSync(rootDir)) {
    if (name.startsWith(".")) continue;
    const full = path.join(rootDir, name);
    let st = null;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (!st || !st.isDirectory()) continue;
    if (!fs.existsSync(path.join(full, ".git"))) continue;
    const common = git(full, ["rev-parse", "--git-common-dir"], { timeout: 15000 });
    if (!common.ok || !common.stdout.trim()) continue;
    const raw = common.stdout.trim();
    const commonDir = realpathOrResolve(path.isAbsolute(raw) ? raw : path.resolve(full, raw));
    let group = groups.get(commonDir);
    if (!group) {
      group = { commonDir, candidate: full, worktrees: new Map() };
      groups.set(commonDir, group);
    }
    const listed = git(full, ["worktree", "list", "--porcelain"], { timeout: 30000 });
    if (!listed.ok) continue;
    for (const block of parseWorktreePorcelain(listed.stdout)) {
      if (!block.path) continue;
      const key = realpathOrResolve(block.path);
      if (!group.worktrees.has(key)) group.worktrees.set(key, block);
    }
  }

  for (const group of groups.values()) {
    report.repos += 1;
    const mainRef = resolveMainRef(group.candidate);
    const blocks = [...group.worktrees.values()];
    const mainBlock = blocks.find((b) => b.main) || blocks[0] || null;
    const mainPath = mainBlock?.path ? realpathOrResolve(mainBlock.path) : null;
    for (const block of blocks) {
      report.scanned += 1;
      const wt = block.path;
      const rp = realpathOrResolve(wt);
      if (mainPath && rp === mainPath) { report.skipped.main += 1; continue; }
      if (block.bare) { report.skipped.main += 1; continue; }
      if (!fs.existsSync(wt)) { report.skipped.missing += 1; continue; }
      if (isProtected(wt)) { report.skipped.protected += 1; continue; }
      let inUse = false;
      for (const cw of busy) { if (isInside(rp, cw)) { inUse = true; break; } }
      if (inUse) { report.skipped.inUse += 1; continue; }
      if (!mainRef) { report.skipped.noMainRef += 1; continue; }

      const last = lastActivityMs(wt);
      const idleMs = Date.now() - last;
      if (minAgeMs > 0 && idleMs < minAgeMs) { report.skipped.young += 1; continue; }

      const merged = git(wt, ["merge-base", "--is-ancestor", "HEAD", mainRef.sha], { timeout: 30000 });
      if (!merged.ok) { report.skipped.unmerged += 1; continue; }

      // `git status` on a big worktree can take tens of seconds. Run it only
      // after the cheap young/unmerged gates: the sweep is synchronous inside
      // the pump tick, so checking status first let a pile of young worktrees
      // stall dispatch for minutes.
      const status = git(wt, ["status", "--porcelain"], { timeout: 60000 });
      const dirty = status.ok && status.stdout.trim().length > 0;
      if (dirty && !includeDirty) { report.skipped.dirty += 1; continue; }

      const entry = {
        path: wt,
        repo: mainBlock?.path ?? null,
        branch: block.branch ? String(block.branch).replace(/^refs\/heads\//, "") : (block.detached ? "(detached)" : null),
        head: block.HEAD ?? null,
        mergedInto: mainRef.ref,
        dirty,
        idleDays: Math.floor(idleMs / DAY_MS),
      };
      report.candidates.push(entry);
      if (!apply) continue;

      if (dirty) {
        const dir = backupDir ? path.resolve(backupDir) : path.join(rootDir, `.leftover-patches-${new Date().toISOString().slice(0, 10)}`);
        const backedUp = writeDirtyBackup(wt, dir);
        entry.backupDir = backedUp ? dir : null;
      }
      const repoRoot = mainBlock?.path || group.candidate;
      let removed = git(repoRoot, ["worktree", "remove", "--force", wt], { timeout: 120000 });
      if (!removed.ok || fs.existsSync(wt)) {
        try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* ignore */ }
        git(repoRoot, ["worktree", "prune"], { timeout: 30000 });
        removed = { ok: !fs.existsSync(wt) };
      }
      if (removed.ok && !fs.existsSync(wt)) report.removed.push(entry);
      else report.errors.push({ path: wt, error: String(removed.stderr || "remove failed").slice(-300) });
    }
  }
  return report;
}

export default { gcMergedWorktrees, parseWorktreePorcelain };
