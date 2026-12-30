// Detect a repo/worktree that another session is mid-editing, so tide does not
// dispatch a worker into a tree that is being actively changed (the real
// collision: agent-session-supervisor's session-supervise.js was in flight when
// another session picked it up). Refuse rather than clobber.
//
//   checkRepoInFlight(path, { dirtyThreshold=10, recentMins=120, expectBranch=null, git })
//     -> { inFlight, unknown, dirtyFiles, statusDirtyFiles, recentCommitMins, branch, reasons:[...], unknowns:[...] }
//
// `git` is injectable for tests: git(args[])->string (throws on failure).
// The runner returns RAW stdout: a porcelain line for an index-clean,
// worktree-modified file STARTS WITH A SPACE (" M a.txt"), so trimming the whole
// blob shifts every path by one character (measured: `hash-object -- ".txt"`).
// Each probe trims only the value it compares.
//
// IN-FLIGHT IS A CONJUNCTION (dispatch-in-flight-gate 3.1, measured 2026-12-11):
// a recent commit ALONE is not an edit — a freshly set-up worktree has exactly
// one: the proposal commit. Refusing on recency alone made every clean new tree
// need `--allow-in-flight`. A tree is in flight only when it has BOTH a recent
// commit AND uncommitted files. Many dirty files refuse regardless of recency.
//
// STALE-CHECKOUT PHANTOMS (the third direction): `git status` can report `M` on
// files whose content already equals the upstream version — the worktree's HEAD
// is simply behind. The workspace's own hygiene tool documents the same artifact
// (the workspace hygiene tool documents this: a phantom = status says dirty
// but the content hash equals the remote ref's). Such "dirt" is NOT an active edit,
// so it must not refuse — but it is also not a green tree, because we proved
// nothing about the actual edit state. It is UNKNOWN: neither pass nor refusal.

import { execFileSync } from "node:child_process";

function realGit(repo) {
  return (args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

const UPSTREAM_CANDIDATES = ["origin/HEAD", "origin/main", "origin/master"];

/**
 * Pick an upstream ref we can compare content against. No ref = no phantom
 * judgement possible (offline clone / no remote) — we then fall back to the
 * conservative recency+dirty rule rather than pretending to know.
 */
function resolveUpstreamRef(run, explicit = null) {
  const candidates = explicit ? [explicit, ...UPSTREAM_CANDIDATES] : UPSTREAM_CANDIDATES;
  for (const ref of candidates) {
    try {
      if (String(run(["rev-parse", "--verify", "--quiet", ref]) ?? "").trim()) return ref;
    } catch { /* ref absent */ }
  }
  return null;
}

/** Parse `git status --porcelain` lines into paths we can content-compare. */
function porcelainPaths(lines) {
  const tracked = [];
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    let p = line.slice(3);
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) p = p.slice(arrow + 4); // rename: compare the new path
    p = p.replace(/^"|"$/g, "");
    if (xy.includes("?")) continue; // untracked = real new work, never a phantom
    if (xy.includes("D")) continue; // deletion has no worktree content to compare
    if (xy.includes("R") || xy.includes("C")) continue; // rename/copy: real structural edit
    if (!xy.includes("M")) continue; // add-only / other statuses: not our phantom class
    tracked.push(p);
  }
  return tracked;
}

/**
 * True when every reported modification is a stale-checkout phantom: the
 * worktree blob hash equals the same path's blob hash at the upstream ref.
 * Partial phantoms are NOT treated as stale (some real edit exists).
 */
function isStaleIndex(run, lines, explicitRef) {
  const paths = porcelainPaths(lines);
  if (paths.length === 0) return false;
  const ref = resolveUpstreamRef(run, explicitRef);
  if (!ref) return false;
  let phantom = 0;
  let real = 0;
  for (const p of paths) {
    try {
      const work = String(run(["hash-object", "--", p]) ?? "").trim();
      const upstream = String(run(["rev-parse", "--verify", "--quiet", `${ref}:${p}`]) ?? "").trim();
      // Empty on either side = no verdict for this path; count as real (safe).
      if (work && upstream && work === upstream) phantom += 1;
      else real += 1;
    } catch {
      real += 1;
    }
  }
  return phantom > 0 && real === 0;
}

export function checkRepoInFlight(
  repoPath,
  { dirtyThreshold = 10, recentMins = 120, expectBranch = null, now = Date.now(), git = null, upstreamRef = null } = {},
) {
  const run = git ?? realGit(repoPath);
  const reasons = [];
  const unknowns = [];
  let statusDirtyFiles = 0;
  let staleIndex = false;
  let recentCommitMins = null;
  let branch = null;

  try {
    const status = String(run(["status", "--porcelain"]) ?? "").replace(/\r/g, "");
    const lines = status ? status.split("\n").filter((l) => l.trim()) : [];
    statusDirtyFiles = lines.length;
    if (statusDirtyFiles > 0) staleIndex = isStaleIndex(run, lines, upstreamRef);
  } catch { /* not a git worktree — treat as no signal */ }

  // A stale index is not dirt: it carries no evidence of an active edit.
  const dirtyFiles = staleIndex ? 0 : statusDirtyFiles;

  try {
    branch = String(run(["rev-parse", "--abbrev-ref", "HEAD"]) ?? "").trim() || null;
  } catch { /* detached or unreadable */ }

  try {
    const ts = Number(String(run(["log", "-1", "--format=%ct"]) ?? "").trim());
    if (Number.isFinite(ts) && ts > 0) recentCommitMins = Math.round((now / 1000 - ts) / 60);
  } catch { /* no commits yet */ }

  const recentCommit = recentCommitMins != null && recentCommitMins < recentMins;
  const manyDirty = dirtyFiles > dirtyThreshold;
  const recentAndDirty = recentCommit && dirtyFiles > 0;

  if (manyDirty) reasons.push(`dirty: ${dirtyFiles} uncommitted files (>${dirtyThreshold})`);
  // Recency alone never refuses; it needs dirt to mean "someone is mid-edit".
  else if (recentAndDirty) {
    reasons.push(`recent commit ${recentCommitMins}min ago (<${recentMins}) + ${dirtyFiles} uncommitted file(s)`);
  }
  if (expectBranch != null && branch != null && branch !== expectBranch) reasons.push(`branch '${branch}' != expected '${expectBranch}'`);

  // Unknown only when it is the SOLE signal: a real refusal reason still wins.
  const unknown = staleIndex && reasons.length === 0;
  if (unknown) {
    unknowns.push(`stale index: all ${statusDirtyFiles} reported modification(s) match upstream content — cannot judge`);
  }

  return {
    inFlight: reasons.length > 0,
    unknown,
    dirtyFiles,
    statusDirtyFiles,
    staleIndex,
    recentCommitMins,
    branch,
    reasons,
    unknowns,
  };
}

/** Throw a structured error when the repo is busy or cannot be judged. */
export function assertRepoDispatchable(repoPath, opts = {}) {
  const r = checkRepoInFlight(repoPath, opts);
  if (r.inFlight) {
    const err = new Error(`REPO_IN_FLIGHT: ${repoPath} — ${r.reasons.join("; ")} (pass allowInFlight to override)`);
    err.code = "REPO_IN_FLIGHT";
    err.detail = r;
    throw err;
  }
  if (r.unknown) {
    // "Cannot judge" must never read as green: a stale index is not proof the
    // tree is quiet. Distinct code so the refusal is legibly NOT in-flight.
    const err = new Error(`REPO_IN_FLIGHT_UNKNOWN: ${repoPath} — cannot judge: ${r.unknowns.join("; ")} (pass allowInFlight to override)`);
    err.code = "REPO_IN_FLIGHT_UNKNOWN";
    err.detail = r;
    throw err;
  }
  return r;
}
