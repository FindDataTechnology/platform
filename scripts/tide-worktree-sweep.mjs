#!/usr/bin/env node
/**
 * tide worktree sweep — reclaim merged-and-clean drive worktrees.
 *
 * Reads `git worktree list --porcelain`, classifies each drive worktree via
 * `reclaimableWorktrees`, prints the classification, and optionally removes
 * reclaimable trees (default: report only / --dry-run).
 *
 * Usage:
 *   node scripts/tide-worktree-sweep.mjs [--dry-run] [--ref <ref>] [--limit <n>] [--json]
 *
 * Environment:
 *   TIDE_WORKTREE_AUTORECLAIM=1  — actually remove (default: report only)
 *   TIDE_DRIVE_REPO              — repository root (default: cwd)
 *
 * Exit: 0 on success, 1 on usage error, 2 on git/repo error.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { reclaimableWorktrees, parseWorktreeList, isWithinDriveRoot } from "./lib/worktree-lifecycle.mjs";

const REPO = process.env.TIDE_DRIVE_REPO || process.cwd();
const AUTO_RECLAIM = process.env.TIDE_WORKTREE_AUTORECLAIM === "1";

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const val = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  const kv = argv.find((a) => a.startsWith(`--${n}=`));
  return kv ? kv.slice(n.length + 3) : d;
};
const dryRun = has("dry-run") || !AUTO_RECLAIM;
const asJson = has("json");
const integrationRef = val("ref", "integrate/tide");
const limit = Math.max(0, Number(val("limit", "5")));

function git(args, { cwd = REPO, encoding = "utf8", stdio = "pipe", timeout = 30000 } = {}) {
  try {
    // Don't trim the whole output - git status --porcelain lines have significant leading spaces
    return execFileSync("git", args, { cwd, encoding, stdio, timeout });
  } catch (e) {
    const err = new Error(`git ${args.join(" ")} failed: ${e.message}`);
    err.code = "GIT_ERROR";
    err.cmd = args;
    throw err;
  }
}

/**
 * Check if a branch is merged into the integration ref.
 * Uses `git merge-base --is-ancestor <branch> <ref>`.
 */
function isMerged({ branch }) {
  try {
    git(["merge-base", "--is-ancestor", branch, integrationRef]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get truly dirty files in a worktree, excluding phantoms and ignored paths.
 * Phantom = file content hash equals the version in the integration ref.
 * Ignored: .facet-acp-sessions.json, node_modules/*, .facet-home/*
 */
function dirtyOf({ path: wtPath, ref }) {
  const ignoredPrefixes = [".facet-acp-sessions.json", "node_modules/", ".facet-home/"];
  const statusOut = git(["status", "--porcelain"], { cwd: wtPath });
  if (!statusOut?.trim()) return [];

  const dirtyFiles = [];

  for (const line of statusOut.split("\n")) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    const filePath = line.slice(3).trim();

    // Skip ignored paths
    if (ignoredPrefixes.some((p) => filePath === p || filePath.startsWith(p))) continue;

    let isPhantom = false;

    if (status === "??") {
      // Untracked: check if exists in ref and content matches
      try {
        git(["cat-file", "-e", `${ref}:${filePath}`], { cwd: REPO });
        // Exists in ref — compare hash
        const localHash = git(["hash-object", filePath], { cwd: wtPath });
        const refHash = git(["rev-parse", `${ref}:${filePath}`], { cwd: REPO });
        if (localHash === refHash) isPhantom = true;
      } catch {
        // Not in ref — it's a real new file
        isPhantom = false;
      }
    } else {
      // Tracked file with modifications: compare hash with ref
      try {
        const localHash = git(["hash-object", filePath], { cwd: wtPath });
        const refHash = git(["rev-parse", `${ref}:${filePath}`], { cwd: REPO });
        if (localHash === refHash) isPhantom = true;
      } catch {
        // Can't read from ref — treat as real dirt
        isPhantom = false;
      }
    }

    if (!isPhantom) {
      dirtyFiles.push(filePath);
    }
  }

  return dirtyFiles;
}

function main() {
  if (!existsSync(path.join(REPO, ".git"))) {
    console.error(`tide worktree sweep: not a git repo at ${REPO}`);
    return 2;
  }

  // Read worktree list
  let porcelain;
  try {
    porcelain = git(["worktree", "list", "--porcelain"]);
  } catch (e) {
    console.error(`tide worktree sweep: failed to list worktrees: ${e.message}`);
    return 2;
  }

  const allWorktrees = parseWorktreeList(porcelain);

  // Filter to drive worktrees only (within convention root)
  const driveWorktrees = allWorktrees.filter((wt) => isWithinDriveRoot(wt.path));

  // Classify (ref honored: --ref flows into dirtyOf via reclaimableWorktrees)
  const { reclaim, keep } = reclaimableWorktrees({
    worktrees: driveWorktrees,
    isMerged,
    dirtyOf,
    ref: integrationRef,
  });

  // Output
  const output = {
    ref: integrationRef,
    total: driveWorktrees.length,
    reclaimable: reclaim.length,
    kept: keep.length,
    reclaim: reclaim.map((r) => ({ path: r.path, branch: r.branch, reason: r.reason })),
    keep: keep.map((k) => ({
      path: k.path,
      branch: k.branch,
      blockers: {
        merged: k.blockers.merged,
        dirty: k.blockers.dirty,
        outOfRoot: k.blockers.outOfRoot,
      },
    })),
  };

  if (asJson) {
    console.log(JSON.stringify(output, null, 2));
    return 0;
  }

  // Human-readable output
  console.log(`tide worktree sweep: ref=${integrationRef} total=${driveWorktrees.length} reclaimable=${reclaim.length} kept=${keep.length}${dryRun ? " [dry-run]" : ""}`);

  for (const r of reclaim) {
    console.log(`  reclaim  ${r.branch}  ${r.path}`);
  }
  for (const k of keep) {
    const reasons = [];
    if (k.blockers.merged) reasons.push("unmerged");
    if (k.blockers.dirty.length) reasons.push(`dirty: ${k.blockers.dirty.slice(0, 3).join(", ")}${k.blockers.dirty.length > 3 ? ` +${k.blockers.dirty.length - 3} more` : ""}`);
    if (k.blockers.outOfRoot) reasons.push("out-of-root");
    console.log(`  keep     ${k.branch}  ${k.path}  [${reasons.join("; ")}]`);
  }

  // Summary line for drive to parse
  console.log(`reclaimable=${reclaim.length} kept=${keep.length}`);

  // Actually remove if not dry-run and auto-reclaim enabled
  if (!dryRun && reclaim.length > 0) {
    const toRemove = reclaim.slice(0, limit);
    const skipped = reclaim.slice(limit);

    for (const r of toRemove) {
      try {
        git(["worktree", "remove", r.path]);
        console.log(`  ✓ removed ${r.branch} (${r.path})`);
      } catch (e) {
        console.error(`  ✗ failed to remove ${r.branch} (${r.path}): ${e.message}`);
      }
    }

    if (skipped.length) {
      console.log(`  … ${skipped.length} more reclaimable trees deferred (limit=${limit})`);
    }
  }

  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) process.exit(main());

export { main, dirtyOf, isMerged, parseWorktreeList };