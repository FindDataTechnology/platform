/**
 * Worktree lifecycle management — pure reclamation logic.
 *
 * The core function `reclaimableWorktrees` takes a list of worktrees and two
 * injected predicates (isMerged, dirtyOf) and returns a classification of
 * which trees can be reclaimed and which must be kept with named blockers.
 * No side effects — pure and testable with node --test.
 *
 * This implements the spec delta for `add-worktree-lifecycle`:
 *   - Requirement: drive 已合并且真净的 worktree 被判定为可回收
 *   - Requirement: 越界树不自动回收
 */

import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
export const DRIVE_ROOT_BASE = `${HOME}/finddata/paas-tide-drive-`;
export const DRIVE_ROOT_SUFFIX = "-wt";

/**
 * Build the conventional drive worktree path for a slug.
 */
export function driveWorktreePath(slug) {
  return `${DRIVE_ROOT_BASE}${slug}${DRIVE_ROOT_SUFFIX}`;
}

/**
 * Check if a worktree path is within the conventional drive worktree root.
 * Convention: ~/finddata/paas-tide-drive-<slug>-wt
 */
export function isWithinDriveRoot(worktreePath) {
  const normalized = path.resolve(worktreePath);
  // Must start with the base prefix and end with the suffix
  return normalized.startsWith(DRIVE_ROOT_BASE) && normalized.endsWith(DRIVE_ROOT_SUFFIX);
}

/**
 * Pure function: classify worktrees into reclaimable vs keep.
 *
 * @param {Object} opts
 * @param {Array<{path: string, branch: string}>} opts.worktrees - List of worktrees with path and branch
 * @param {Function} opts.isMerged - Function(branch) -> boolean: true if branch is ancestor of integration ref
 * @param {Function} opts.dirtyOf - Function({path, ref}) -> string[]: returns truly dirty files (phantom/ignored excluded)
 * @param {string} [opts.ref] - Integration ref passed through to dirtyOf (default "integrate/tide")
 * @returns {{reclaim: Array<{path, branch, reason}>, keep: Array<{path, branch, blockers: {merged: boolean, dirty: string[], outOfRoot: boolean}}>}}
 */
export function reclaimableWorktrees({ worktrees, isMerged, dirtyOf, ref = "integrate/tide" }) {
  const reclaim = [];
  const keep = [];

  for (const wt of worktrees) {
    const { path: wtPath, branch } = wt;
    const merged = isMerged({ branch });
    const dirtyFiles = dirtyOf({ path: wtPath, ref });
    const outOfRoot = !isWithinDriveRoot(wtPath);

    const blockers = {
      merged: !merged,
      dirty: dirtyFiles,
      outOfRoot,
    };

    const hasBlockers = !merged || dirtyFiles.length > 0 || outOfRoot;

    if (hasBlockers) {
      keep.push({ path: wtPath, branch, blockers });
    } else {
      reclaim.push({
        path: wtPath,
        branch,
        reason: "merged and clean within drive root",
      });
    }
  }

  return { reclaim, keep };
}

/**
 * Parse `git worktree list --porcelain` output into an array of {path, branch}.
 * Only returns worktrees that have a branch (detached HEAD worktrees are skipped).
 */
export function parseWorktreeList(porcelainOutput) {
  const worktrees = [];
  let currentPath = null;
  let currentBranch = null;

  for (const line of porcelainOutput.split("\n")) {
    if (line.startsWith("worktree ")) {
      // Flush previous
      if (currentPath && currentBranch) {
        worktrees.push({ path: currentPath, branch: currentBranch });
      }
      currentPath = line.slice("worktree ".length).trim();
      currentBranch = null;
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      // Extract short branch name from refs/heads/<branch>
      if (ref.startsWith("refs/heads/")) {
        currentBranch = ref.slice("refs/heads/".length);
      }
    } else if (line === "") {
      // End of worktree entry
      if (currentPath && currentBranch) {
        worktrees.push({ path: currentPath, branch: currentBranch });
      }
      currentPath = null;
      currentBranch = null;
    }
  }

  // Flush last
  if (currentPath && currentBranch) {
    worktrees.push({ path: currentPath, branch: currentBranch });
  }

  return worktrees;
}

