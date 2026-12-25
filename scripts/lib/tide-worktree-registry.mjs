// ── Tide managed-worktree registry (tide-worktree-ownership 1.1) ────────────
//
// Ownership is explicit: only entries in <root>/registry.json are Tide-managed
// worktrees. No filesystem scan, no name-prefix/branch-prefix ownership guess.
// The root defaults to ~/.facet/worktrees (override TIDE_WORKTREE_ROOT).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function defaultWorktreeRoot(env = process.env) {
  const raw = env?.TIDE_WORKTREE_ROOT;
  if (typeof raw === "string" && raw.trim()) return path.resolve(raw.trim());
  return path.join(os.homedir(), ".facet", "worktrees");
}

export function worktreeSlug(changeId) {
  return String(changeId ?? "").trim().replace(/^tide-/, "").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 60) || "change";
}

export function managedWorktreePath({ root = defaultWorktreeRoot(), repoBase = null, changeId = "", generation = "" } = {}) {
  const repoName = repoBase ? path.basename(path.resolve(repoBase)) : "repo";
  const gen = String(generation || Date.now().toString(36));
  return path.join(path.resolve(root), `${repoName}-drive-${worktreeSlug(changeId)}-${gen}-wt`);
}

function registryFile(root) {
  return path.join(path.resolve(root), "registry.json");
}

function atomicWriteJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function readRegistryEntries({ root = defaultWorktreeRoot() } = {}) {
  try {
    const parsed = JSON.parse(fs.readFileSync(registryFile(root), "utf8"));
    if (Array.isArray(parsed?.entries)) return parsed.entries;
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object") return Object.values(parsed).filter((v) => v && typeof v === "object" && v.token);
  } catch { /* missing/corrupt registry = no managed entries */ }
  return [];
}

function writeRegistryEntries(entries, { root }) {
  atomicWriteJson(registryFile(root), { version: 1, entries: Array.isArray(entries) ? entries : [], updatedAt: new Date().toISOString() });
}

function realpathSafe(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(String(p ?? "")); }
}

export function findEntryByPath(worktreePath, { root = defaultWorktreeRoot() } = {}) {
  if (!worktreePath) return null;
  const want = realpathSafe(worktreePath);
  const wantResolved = path.resolve(String(worktreePath));
  return readRegistryEntries({ root }).find((e) => e?.path === wantResolved || realpathSafe(e?.path) === want) ?? null;
}

export function updateEntry(tokenOrPath, patch, { root = defaultWorktreeRoot() } = {}) {
  const entries = readRegistryEntries({ root });
  const idx = entries.findIndex((e) => e?.token === tokenOrPath || (e?.path && realpathSafe(e.path) === realpathSafe(tokenOrPath)));
  if (idx < 0) return null;
  const next = { ...entries[idx], ...(patch && typeof patch === "object" ? patch : {}), updatedAt: new Date().toISOString() };
  entries[idx] = next;
  writeRegistryEntries(entries, { root });
  return next;
}

function appendEvent(event, { root }) {
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(path.join(root, "events.jsonl"), `${JSON.stringify(event)}\n`);
  } catch { /* audit trail best-effort; entry state remains truth */ }
}

function gitDirOf(worktreePath) {
  const dotGit = path.join(worktreePath, ".git");
  let st;
  try { st = fs.statSync(dotGit); } catch { return null; }
  if (st.isDirectory()) return dotGit;
  let text;
  try { text = fs.readFileSync(dotGit, "utf8"); } catch { return null; }
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  if (!m) return null;
  return path.resolve(worktreePath, m[1]);
}

export function writeOwnerMarker({ worktreePath, token, now = Date.now() } = {}) {
  if (!worktreePath || !token) return { ok: false, reason: "invalid_args" };
  const abs = path.resolve(worktreePath);
  const gitdir = gitDirOf(abs);
  if (!gitdir) return { ok: false, reason: "marker_gitdir_missing" };
  try {
    const markerPath = path.join(gitdir, "tide-owner.json");
    atomicWriteJson(markerPath, {
      version: 1,
      token,
      path: realpathSafe(abs),
      createdAt: new Date(now).toISOString(),
    });
    return { ok: true, markerPath, gitdir, token, path: realpathSafe(abs) };
  } catch (err) {
    return { ok: false, reason: "marker_write_failed", error: String(err?.message ?? err) };
  }
}

export function verifyOwnerMarker({ worktreePath, token = null, expectedPath = null } = {}) {
  if (!worktreePath) return { ok: false, reason: "marker_missing" };
  const abs = path.resolve(worktreePath);
  const gitdir = gitDirOf(abs);
  if (!gitdir) return { ok: false, reason: "marker_missing" };
  const markerPath = path.join(gitdir, "tide-owner.json");
  let marker;
  try { marker = JSON.parse(fs.readFileSync(markerPath, "utf8")); } catch (err) {
    return { ok: false, reason: err?.code === "ENOENT" ? "marker_missing" : "marker_invalid" };
  }
  if (!marker || typeof marker !== "object" || !marker.token) return { ok: false, reason: "marker_invalid" };
  if (token && marker.token !== token) return { ok: false, reason: "marker_mismatch", marker };
  const wantPath = expectedPath ? realpathSafe(expectedPath) : realpathSafe(abs);
  if (marker.path && realpathSafe(marker.path) !== wantPath) return { ok: false, reason: "marker_path_mismatch", marker };
  return { ok: true, marker, markerPath };
}

function repoCommonDirOf(repoAbs) {
  const out = execFileSync("git", ["-C", repoAbs, "rev-parse", "--git-common-dir"], { encoding: "utf8", timeout: 15_000 }).trim();
  return path.resolve(repoAbs, out);
}

/**
 * Create a Tide-managed worktree under the managed root and register it.
 * Returns { ok, path, token, entry, created } or { ok:false, code, error }.
 * Refuses an occupied target without Tide ownership marker (never adopts/overwrites).
 */
export function ensureManagedWorktree({
  changeId,
  repoBase,
  branch = null,
  waveId = null,
  taskId = null,
  root = defaultWorktreeRoot(),
  generation = null,
  path: explicitPath = null,
  linkNodeModulesFrom = null,
  repoCommonDir = null,
  now = Date.now(),
} = {}) {
  if (typeof changeId !== "string" || !changeId.trim()) return { ok: false, code: "invalid_args", error: "changeId is required" };
  if (typeof repoBase !== "string" || !repoBase.trim()) return { ok: false, code: "invalid_args", error: "repoBase is required" };
  const repoAbs = path.resolve(repoBase);
  let common;
  try { common = repoCommonDir ? path.resolve(repoCommonDir) : repoCommonDirOf(repoAbs); } catch (err) {
    return { ok: false, code: "repo_unreadable", error: String(err?.message ?? err) };
  }
  // Canonicalize root/target (macOS /tmp → /private/tmp): registry path and
  // realpath must match for maintenance's path_matches gate.
  let canonicalRoot;
  try {
    fs.mkdirSync(root, { recursive: true });
    canonicalRoot = fs.realpathSync(root);
  } catch (err) {
    return { ok: false, code: "root_unwritable", error: String(err?.message ?? err) };
  }
  let target = explicitPath ? path.resolve(explicitPath) : managedWorktreePath({ root: canonicalRoot, repoBase: repoAbs, changeId, generation });
  if (explicitPath) {
    try {
      const parent = fs.existsSync(path.dirname(target)) ? fs.realpathSync(path.dirname(target)) : path.dirname(target);
      target = path.join(parent, path.basename(target));
    } catch { /* keep resolved target */ }
  }
  const entries = readRegistryEntries({ root });

  if (fs.existsSync(target)) {
    const existing = entries.find((e) => e?.path && realpathSafe(e.path) === realpathSafe(target));
    if (existing && existing.state === "active") {
      const marker = verifyOwnerMarker({ worktreePath: target, token: existing.token, expectedPath: target });
      if (marker.ok) return { ok: true, created: false, entry: existing, path: target, token: existing.token, branch: existing.branch };
    }
    return {
      ok: false,
      code: "occupied_unregistered",
      error: `target path already exists without Tide ownership marker: ${target}`,
      path: target,
    };
  }

  const token = randomBytes(12).toString("hex");
  const branchName = branch || `drive/${worktreeSlug(changeId)}`;
  const iso = new Date(now).toISOString();
  const entry = {
    token,
    state: "creating",
    path: target,
    repoCommonDir: common,
    repoBase: repoAbs,
    branch: branchName,
    changeId,
    waveId: waveId ?? null,
    taskId: taskId ?? null,
    createdAt: iso,
    updatedAt: iso,
    retireRequestedAt: null,
    mergeSha: null,
    mergeTaskId: null,
    archiveDir: null,
  };
  entries.push(entry);
  try {
    writeRegistryEntries(entries, { root });
  } catch (err) {
    return { ok: false, code: "registry_write_failed", error: String(err?.message ?? err), path: target };
  }
  appendEvent({ type: "worktree_creating", token, path: target, branch: branchName, changeId, at: iso }, { root });

  let added = false;
  let addError = null;
  try {
    execFileSync("git", ["-C", repoAbs, "worktree", "add", target, "-b", branchName], { stdio: "ignore", timeout: 120_000 });
    added = true;
  } catch (firstErr) {
    try {
      execFileSync("git", ["-C", repoAbs, "worktree", "add", target, branchName], { stdio: "ignore", timeout: 120_000 });
      added = true;
    } catch (secondErr) {
      addError = `${String(firstErr?.message ?? firstErr).split("\n")[0]}; ${String(secondErr?.message ?? secondErr).split("\n")[0]}`;
    }
  }
  if (!added) {
    // Keep the creating record? Mark failed so maintenance reports it honestly.
    updateEntry(token, { state: "create_failed", lastError: addError, updatedAt: new Date(now).toISOString() }, { root });
    appendEvent({ type: "worktree_create_failed", token, path: target, error: addError, at: new Date(now).toISOString() }, { root });
    return { ok: false, code: "worktree_add_failed", error: addError, path: target, token, entry: { ...entry, state: "create_failed", lastError: addError } };
  }

  const marker = writeOwnerMarker({ worktreePath: target, token, now });
  if (!marker.ok) {
    try { execFileSync("git", ["-C", repoAbs, "worktree", "remove", "--force", target], { stdio: "ignore", timeout: 60_000 }); } catch { /* best effort */ }
    try { execFileSync("git", ["-C", repoAbs, "worktree", "prune"], { stdio: "ignore", timeout: 30_000 }); } catch { /* best effort */ }
    updateEntry(token, { state: "create_failed", lastError: marker.reason, updatedAt: new Date(now).toISOString() }, { root });
    appendEvent({ type: "worktree_marker_failed", token, path: target, reason: marker.reason, at: new Date(now).toISOString() }, { root });
    return { ok: false, code: "marker_write_failed", error: marker.reason, path: target, token };
  }

  if (linkNodeModulesFrom) {
    try {
      const src = path.join(linkNodeModulesFrom, "node_modules");
      const dst = path.join(target, "node_modules");
      if (fs.existsSync(src) && !fs.existsSync(dst)) fs.symlinkSync(src, dst, "dir");
    } catch { /* best effort; worktree stays valid */ }
  }

  const active = updateEntry(token, { state: "active", markerPath: marker.markerPath, updatedAt: new Date(now).toISOString() }, { root });
  appendEvent({ type: "worktree_created", token, path: target, branch: branchName, changeId, at: new Date(now).toISOString() }, { root });
  return { ok: true, created: true, entry: active, path: target, token, branch: branchName };
}

export function markRetireRequested({
  token = null,
  path: worktreePath = null,
  mergeSha = null,
  changeId = null,
  mergeTaskId = null,
  root = defaultWorktreeRoot(),
  now = Date.now(),
} = {}) {
  const entries = readRegistryEntries({ root });
  const idx = entries.findIndex((e) => (token && e?.token === token) || (!token && worktreePath && e?.path && realpathSafe(e.path) === realpathSafe(worktreePath)));
  if (idx < 0) return { ok: true, noop: true, reason: "unregistered" };
  const prev = entries[idx];
  if (prev.state === "removed") return { ok: true, noop: true, reason: "already_removed", entry: prev };
  if (prev.state === "retire_requested") return { ok: true, already: true, entry: prev };
  const at = new Date(now).toISOString();
  const next = {
    ...prev,
    state: "retire_requested",
    retireRequestedAt: at,
    mergeSha: mergeSha ?? prev.mergeSha ?? null,
    changeId: changeId ?? prev.changeId ?? null,
    mergeTaskId: mergeTaskId ?? prev.mergeTaskId ?? null,
    updatedAt: at,
  };
  entries[idx] = next;
  writeRegistryEntries(entries, { root });
  appendEvent({ type: "worktree_retire_requested", token: next.token, path: next.path, branch: next.branch, changeId: next.changeId, mergeSha: next.mergeSha, at }, { root });
  return { ok: true, changed: true, entry: next };
}

/**
 * Pure assessment from pre-collected facts. Only "reclaim" when every gate is
 * proven; any missing/failed fact yields "keep" with named blockers.
 */
export function assessManagedWorktree(entry, facts = {}) {
  const blockers = [];
  if (!entry || typeof entry !== "object") return { decision: "keep", blockers: ["no_entry"] };
  if (entry.state !== "retire_requested") blockers.push("not_retire_requested");
  if (facts.underRoot === false) blockers.push("not_in_root");
  if (facts.pathMatches === false) blockers.push("path_mismatch");
  if (facts.exists === false) blockers.push("worktree_missing");
  if (facts.locked === true) blockers.push("git_locked");
  if (facts.gitOk === false) blockers.push("git_unverifiable");
  const marker = facts.marker;
  if (marker && marker.ok === false) blockers.push(marker.reason || "marker_mismatch");
  else if (facts.markerOk === false) blockers.push(facts.markerReason || "marker_mismatch");
  else if (facts.markerToken != null && facts.markerToken !== entry.token) blockers.push("marker_mismatch");
  else if (!marker && facts.markerOk !== true) blockers.push("marker_unverified");
  if (facts.merged === false) blockers.push("branch_not_merged");
  if (facts.tipMatches === false) blockers.push("branch_tip_changed");
  if (facts.processCheckOk === false) blockers.push("process_unverifiable");
  else if ((facts.processes?.length ?? 0) > 0 || (facts.processCwds?.length ?? 0) > 0) blockers.push("process");
  if (facts.ledgerOk === false) blockers.push("ledger_unverifiable");
  else {
    let ledgerBlocked = false;
    if ((facts.activeTasks?.length ?? 0) > 0) { blockers.push("ledger_task"); ledgerBlocked = true; }
    if ((facts.claims?.length ?? 0) > 0) { blockers.push("claim"); ledgerBlocked = true; }
    if ((facts.openWaves?.length ?? 0) > 0) { blockers.push("open_wave"); ledgerBlocked = true; }
    if (ledgerBlocked) blockers.push("ledger");
  }
  if (facts.quietOk === false) blockers.push("quiet_period");
  else if (Number.isFinite(facts.quietMs) && Number.isFinite(facts.minQuietMs) && facts.quietMs < facts.minQuietMs) blockers.push("quiet_period");
  if (facts.archiveOk === false) blockers.push("archive_failed");
  const unique = [...new Set(blockers)];
  return { decision: unique.length === 0 ? "reclaim" : "keep", blockers: unique };
}
