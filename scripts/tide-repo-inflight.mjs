// Detect a repo/worktree that another session is mid-editing, so tide does not
// dispatch a worker into a tree that is being actively changed (the real
// collision: agent-session-supervisor's session-supervise.js was in flight when
// another session picked it up). Refuse rather than clobber.
//
//   checkRepoInFlight(path, { dirtyThreshold=10, recentMins=120, expectBranch=null, git })
//     -> { inFlight, dirtyFiles, recentCommitMins, branch, reasons:[...] }
//
// `git` is injectable for tests: git(args[])->string (throws on failure).

import { execFileSync } from "node:child_process";

function realGit(repo) {
  return (args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

export function checkRepoInFlight(
  repoPath,
  { dirtyThreshold = 10, recentMins = 120, expectBranch = null, now = Date.now(), git = null } = {},
) {
  const run = git ?? realGit(repoPath);
  const reasons = [];
  let dirtyFiles = 0;
  let recentCommitMins = null;
  let branch = null;

  try {
    const status = run(["status", "--porcelain"]);
    dirtyFiles = status ? status.split("\n").filter((l) => l.trim()).length : 0;
  } catch { /* not a git worktree — treat as no signal */ }

  try {
    branch = run(["rev-parse", "--abbrev-ref", "HEAD"]);
  } catch { /* detached or unreadable */ }

  try {
    const ts = Number(run(["log", "-1", "--format=%ct"]).trim());
    if (Number.isFinite(ts) && ts > 0) recentCommitMins = Math.round((now / 1000 - ts) / 60);
  } catch { /* no commits yet */ }

  if (dirtyFiles > dirtyThreshold) reasons.push(`dirty: ${dirtyFiles} uncommitted files (>${dirtyThreshold})`);
  if (recentCommitMins != null && recentCommitMins < recentMins) reasons.push(`recent commit ${recentCommitMins}min ago (<${recentMins})`);
  if (expectBranch != null && branch != null && branch !== expectBranch) reasons.push(`branch '${branch}' != expected '${expectBranch}'`);

  return { inFlight: reasons.length > 0, dirtyFiles, recentCommitMins, branch, reasons };
}

/** Throw a structured REPO_IN_FLIGHT error when the repo is busy. */
export function assertRepoDispatchable(repoPath, opts = {}) {
  const r = checkRepoInFlight(repoPath, opts);
  if (r.inFlight) {
    const err = new Error(`REPO_IN_FLIGHT: ${repoPath} — ${r.reasons.join("; ")} (pass allowInFlight to override)`);
    err.code = "REPO_IN_FLIGHT";
    err.detail = r;
    throw err;
  }
  return r;
}
