// ── Direction residue IO helpers: git worktrees, snapshots, archive refs ──
//
// Safety invariants:
//   - snapshots are written before any forced worktree removal; manifest.sha256
//     is the content-addressed trace of exactly what was captured;
//   - branch names are never deleted; the worktree HEAD is additionally pinned
//     under refs/tide-residue/<change>/<timestamp> so orphaned commits stay reachable;
//   - nothing here checks disposition/liveness — the pure kernel + CLI do that
//     immediately before calling removal (fail-closed).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import { parseWorktreeListPorcelain } from "./direction-residue.js";

function git(args, { cwd, timeout = 60_000, allowFail = false, input } = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"],
      timeout,
      input,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return null;
    const stderr = String(err?.stderr ?? err?.message ?? err).trim().split("\n")[0];
    throw new Error(`git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`);
  }
}

export function listWorktrees(repo) {
  const out = git(["worktree", "list", "--porcelain"], { cwd: repo, timeout: 30_000 });
  return parseWorktreeListPorcelain(out);
}

/**
 * Resolve the main-tip commit used only for optional merged-orphan cleanup.
 * Order: explicit mainRef → env TIDE_RESIDUE_MAIN_REF → gitee/main →
 * origin/main → main. Returns {ref, sha} or null; never throws.
 */
export function resolveResidueMainTip({ repo, mainRef = null } = {}) {
  if (!repo) return null;
  const candidates = [
    mainRef,
    process.env.TIDE_RESIDUE_MAIN_REF,
    "gitee/main",
    "origin/main",
    "main",
  ].map((x) => String(x ?? "").trim()).filter(Boolean);
  for (const ref of [...new Set(candidates)]) {
    const sha = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: repo,
      timeout: 30_000,
      allowFail: true,
    })?.trim();
    if (sha) return { ref, sha };
  }
  return null;
}

/** True only when git confirms ancestorSha is an ancestor of descendantSha. */
export function isCommitAncestor({ repo, ancestorSha, descendantSha, timeout = 30_000 } = {}) {
  if (!repo || !ancestorSha || !descendantSha) return false;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestorSha, descendantSha], {
      cwd: repo,
      stdio: "ignore",
      timeout,
    });
    return true;
  } catch {
    // exit 1 = not an ancestor; any other failure also fails closed
    return false;
  }
}

function parsePorcelainZ(out) {
  const parts = String(out ?? "").split("\0").filter((s) => s.length > 0);
  const entries = [];
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i];
    if (rec.length < 4) continue;
    const status = rec.slice(0, 2);
    const p = rec.slice(3);
    if (status.includes("R") || status.includes("C")) {
      const orig = parts[i + 1] ?? null;
      if (orig != null) i += 1;
      entries.push({ status, path: p, orig });
    } else {
      entries.push({ status, path: p });
    }
  }
  return entries;
}

/** Inspect one worktree for dirty files/head. Never throws — error is returned. */
export function inspectWorktreeStats(entry, { timeout = 30_000 } = {}) {
  const wt = entry?.path;
  if (!wt || !fs.existsSync(wt)) return { exists: false, dirty: false, dirtyFiles: [], headSha: entry?.head ?? null };
  try {
    const out = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: wt, timeout });
    const files = parsePorcelainZ(out);
    const dirtyFiles = files.map((f) => f.path).filter(Boolean);
    let headSha = entry?.head ?? null;
    if (!headSha) headSha = git(["rev-parse", "HEAD"], { cwd: wt, timeout, allowFail: true })?.trim() || null;
    return { exists: true, dirty: dirtyFiles.length > 0, dirtyFiles, headSha };
  } catch (err) {
    return { exists: true, dirty: null, dirtyFiles: [], error: String(err?.message ?? err) };
  }
}

export function readPsOutput() {
  try {
    return execFileSync("ps", ["-eo", "args="], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

/** Best-effort live cwd set from lsof; null means "could not read" (caller decides). */
export function readLsofCwds() {
  try {
    const out = execFileSync("lsof", ["-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
    const cwds = new Set();
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith("n") && line.length > 1) cwds.add(line.slice(1));
    }
    return cwds;
  } catch {
    return null;
  }
}

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

function safeName(value, max = 80) {
  return String(value ?? "unknown").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, max) || "unknown";
}

function isoStamp(now) {
  return new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function writeUniqueDir(root, prefix) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  let candidate = path.join(root, prefix);
  let n = 1;
  while (fs.existsSync(candidate)) candidate = path.join(root, `${prefix}-${n++}`);
  fs.mkdirSync(candidate, { recursive: false, mode: 0o700 });
  return candidate;
}

/**
 * Capture a restorable snapshot of a worktree:
 *   manifest.json      metadata + file hashes (sha256)
 *   manifest.sha256    sha256 of manifest.json bytes
 *   status.txt         git status --porcelain
 *   tracked.patch      git diff --binary HEAD (staged + unstaged)
 *   untracked/<path>   untracked non-ignored files (symlinks recorded as .symlink.txt)
 */
export function captureResidueSnapshot({
  worktreePath,
  changeId,
  outputRoot = path.join(os.homedir(), ".facet", "data", "direction-residue"),
  manifestExtra = {},
  now = Date.now(),
} = {}) {
  const wt = String(worktreePath ?? "").trim();
  if (!wt || !fs.existsSync(wt)) throw new Error(`captureResidueSnapshot: worktree 不存在 ${wt}`);
  const stamp = isoStamp(now);
  const dir = writeUniqueDir(outputRoot, `${stamp}-${safeName(changeId || path.basename(wt))}`);
  const statusText = git(["status", "--porcelain=v1", "--untracked-files=all"], { cwd: wt, allowFail: true }) ?? "";
  fs.writeFileSync(path.join(dir, "status.txt"), statusText);
  let headSha = manifestExtra.headSha ?? null;
  if (!headSha) headSha = git(["rev-parse", "--verify", "HEAD"], { cwd: wt, allowFail: true })?.trim() || null;
  const patch = headSha ? (git(["diff", "--binary", "HEAD"], { cwd: wt, allowFail: true }) ?? "") : "";
  fs.writeFileSync(path.join(dir, "tracked.patch"), patch);
  const untrackedRaw = git(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: wt, allowFail: true }) ?? "";
  const untrackedFiles = [];
  const rootAbs = path.resolve(wt);
  for (const rel of untrackedRaw.split("\0").filter(Boolean).sort()) {
    const normalized = path.normalize(rel);
    if (!normalized || path.isAbsolute(normalized) || normalized.startsWith("..")) continue;
    const src = path.resolve(rootAbs, rel);
    const inTree = path.relative(rootAbs, src);
    if (!inTree || inTree.startsWith("..") || path.isAbsolute(inTree)) continue;
    let st;
    try { st = fs.lstatSync(src); } catch { continue; }
    const dest = path.join(dir, "untracked", rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (st.isSymbolicLink()) {
      const target = fs.readlinkSync(src);
      const symlinkFile = `${dest}.symlink.txt`;
      fs.writeFileSync(symlinkFile, `${target}\n`);
      untrackedFiles.push({ path: rel, kind: "symlink", target, sha256: sha256File(symlinkFile) });
    } else if (st.isFile()) {
      fs.copyFileSync(src, dest);
      untrackedFiles.push({ path: rel, kind: "file", size: st.size, sha256: sha256File(dest) });
    }
  }
  const manifest = {
    schema: "tide-residue-snapshot/v1",
    capturedAt: new Date(now).toISOString(),
    changeId: changeId ?? null,
    worktreePath: rootAbs,
    headSha,
    ...manifestExtra,
    trackedPatch: { file: "tracked.patch", size: Buffer.byteLength(patch), sha256: sha256Buffer(Buffer.from(patch)) },
    untracked: untrackedFiles,
    statusFile: { file: "status.txt", sha256: sha256Buffer(Buffer.from(statusText)) },
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, "manifest.json"), manifestText);
  const manifestSha = sha256Buffer(Buffer.from(manifestText));
  fs.writeFileSync(path.join(dir, "manifest.sha256"), `${manifestSha}\n`);
  return {
    snapshotPath: dir,
    snapshotSha256: manifestSha,
    filesCount: untrackedFiles.length + 1, // patch counts as one artifact
    manifest,
  };
}

function sanitizeRefPart(value) {
  return String(value ?? "unknown").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

/** Pin a worktree HEAD under refs/tide-residue/<changeId>/<timestamp> (never delete branches). */
export function preserveResidueRef({ repo, changeId, headSha, now = Date.now() } = {}) {
  if (!repo || !headSha) return null;
  const refPrefix = `refs/tide-residue/${sanitizeRefPart(changeId)}`;
  const sec = Math.floor(Number(now) / 1000);
  for (let i = 0; i < 100; i += 1) {
    const candidate = `${refPrefix}/${sec}${i === 0 ? "" : `-${i}`}`;
    // Never overwrite an existing archive ref even when two worktrees share a changeId.
    const existing = git(["rev-parse", "--verify", "--quiet", candidate], { cwd: repo, timeout: 30_000, allowFail: true });
    if (existing != null && existing.trim()) continue;
    const out = git(["update-ref", candidate, headSha], { cwd: repo, timeout: 30_000, allowFail: true });
    if (out != null) return candidate;
  }
  throw new Error(`preserveResidueRef: 无法创建存档 ref ${refPrefix}/${sec}`);
}

export function removeWorktree({ repo, worktreePath, timeout = 120_000 } = {}) {
  const wt = String(worktreePath ?? "").trim();
  if (!wt) throw new Error("removeWorktree: 空 worktreePath");
  const out = git(["worktree", "remove", "--force", wt], { cwd: repo, timeout });
  return { removed: true, output: String(out ?? "").trim() };
}