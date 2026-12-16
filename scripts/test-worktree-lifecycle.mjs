// worktree-lifecycle tests — pure function coverage for the four spec scenarios.
// Run: node --test scripts/test-worktree-lifecycle.mjs

import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { reclaimableWorktrees, parseWorktreeList, isWithinDriveRoot, driveWorktreePath, DRIVE_ROOT_SUFFIX } from "./lib/worktree-lifecycle.mjs";

// Helper to create a fake worktree entry with proper drive root path
function wt(slug, branch) {
  return { path: driveWorktreePath(slug), branch };
}

function wtOutOfRoot(slug, branch) {
  return { path: path.join(os.tmpdir(), `${slug}${DRIVE_ROOT_SUFFIX}`), branch };
}

// ── isWithinDriveRoot ────────────────────────────────────────────────────────

test("isWithinDriveRoot: true for conventional drive worktree", () => {
  const p = driveWorktreePath("test");
  assert.equal(isWithinDriveRoot(p), true);
});

test("isWithinDriveRoot: false for non-drive path", () => {
  assert.equal(isWithinDriveRoot("/tmp/other-wt"), false);
  assert.equal(isWithinDriveRoot(driveWorktreePath("test").replace(/-wt$/, "")), false); // missing -wt suffix
  assert.equal(isWithinDriveRoot(driveWorktreePath("test").replace("paas-tide-drive-", "paas-tide-other-")), false); // wrong prefix
});

test("isWithinDriveRoot: false for nested non-drive path", () => {
  assert.equal(isWithinDriveRoot(path.join(driveWorktreePath("test"), "subdir")), false);
});

// ── parseWorktreeList ────────────────────────────────────────────────────────

test("parseWorktreeList: parses porcelain output with multiple worktrees", () => {
  const porcelain = `worktree /home/user/finddata/paas-tide-drive-a-wt  // absolute-ok: fixture porcelain text, never resolved
branch refs/heads/drive/a

worktree /home/user/finddata/paas-tide-drive-b-wt  // absolute-ok: fixture porcelain text, never resolved
branch refs/heads/drive/b

worktree /home/user/finddata/paas-tide-drive-c-wt  // absolute-ok: fixture porcelain text, never resolved
branch refs/heads/drive/c
`;
  const result = parseWorktreeList(porcelain);
  assert.equal(result.length, 3);
  assert.equal(result[0].branch, "drive/a");
  assert.equal(result[1].branch, "drive/b");
  assert.equal(result[2].branch, "drive/c");
});

test("parseWorktreeList: skips detached HEAD (no branch line)", () => {
  const porcelain = `worktree /home/user/finddata/paas-tide-drive-a-wt  // absolute-ok: fixture porcelain text, never resolved
branch refs/heads/drive/a

worktree /home/user/finddata/paas-tide-drive-detached-wt  // absolute-ok: fixture porcelain text, never resolved

worktree /home/user/finddata/paas-tide-drive-b-wt  // absolute-ok: fixture porcelain text, never resolved
branch refs/heads/drive/b
`;
  const result = parseWorktreeList(porcelain);
  assert.equal(result.length, 2);
  assert.equal(result[0].branch, "drive/a");
  assert.equal(result[1].branch, "drive/b");
});

test("parseWorktreeList: empty input returns empty array", () => {
  assert.deepEqual(parseWorktreeList(""), []);
  assert.deepEqual(parseWorktreeList("\n\n"), []);
});

// ── reclaimableWorktrees: four spec scenarios ────────────────────────────────

// Scenario 1: Unmerged branch -> keep with blockers.merged = true
test("reclaimableWorktrees: unmerged branch goes to keep with blockers.merged=true", () => {
  const worktrees = [wt("unmerged", "drive/unmerged")];
  const result = reclaimableWorktrees({
    worktrees,
    isMerged: () => false,
    dirtyOf: () => [],
  });
  assert.equal(result.reclaim.length, 0);
  assert.equal(result.keep.length, 1);
  assert.equal(result.keep[0].branch, "drive/unmerged");
  assert.equal(result.keep[0].blockers.merged, true);
  assert.deepEqual(result.keep[0].blockers.dirty, []);
  assert.equal(result.keep[0].blockers.outOfRoot, false);
});

// Scenario 2: Real dirty files -> keep with blockers.dirty listing the files
test("reclaimableWorktrees: real dirty files go to keep with blockers.dirty naming them", () => {
  const worktrees = [wt("dirty", "drive/dirty")];
  const result = reclaimableWorktrees({
    worktrees,
    isMerged: () => true,
    dirtyOf: () => ["scripts/a.mjs", "src/b.ts"],
  });
  assert.equal(result.reclaim.length, 0);
  assert.equal(result.keep.length, 1);
  assert.equal(result.keep[0].branch, "drive/dirty");
  assert.equal(result.keep[0].blockers.merged, false);
  assert.deepEqual(result.keep[0].blockers.dirty, ["scripts/a.mjs", "src/b.ts"]);
  assert.equal(result.keep[0].blockers.outOfRoot, false);
});

// Scenario 3: Phantom dirty (dirtyOf returns empty) -> reclaim
test("reclaimableWorktrees: phantom dirty (empty dirtyOf) goes to reclaim", () => {
  const worktrees = [wt("phantom", "drive/phantom")];
  const result = reclaimableWorktrees({
    worktrees,
    isMerged: () => true,
    dirtyOf: () => [], // phantom: status shows changes but content equals ref
  });
  assert.equal(result.reclaim.length, 1);
  assert.equal(result.keep.length, 0);
  assert.equal(result.reclaim[0].branch, "drive/phantom");
  assert.equal(result.reclaim[0].reason, "merged and clean within drive root");
});

// Scenario 4: Out-of-root tree -> keep with blockers.outOfRoot = true
test("reclaimableWorktrees: out-of-root tree goes to keep with blockers.outOfRoot=true", () => {
  const worktrees = [wtOutOfRoot("outside", "drive/outside")];
  const result = reclaimableWorktrees({
    worktrees,
    isMerged: () => true,
    dirtyOf: () => [],
  });
  assert.equal(result.reclaim.length, 0);
  assert.equal(result.keep.length, 1);
  assert.equal(result.keep[0].branch, "drive/outside");
  assert.equal(result.keep[0].blockers.merged, false);
  assert.deepEqual(result.keep[0].blockers.dirty, []);
  assert.equal(result.keep[0].blockers.outOfRoot, true);
});

// Combined: multiple trees with mixed statuses
test("reclaimableWorktrees: mixed batch classifies each correctly", () => {
  const worktrees = [
    wt("a", "drive/a"),     // clean, merged
    wt("b", "drive/b"),     // dirty
    wt("c", "drive/c"),     // unmerged
    wtOutOfRoot("d", "drive/d"),                    // out of root
    wt("e", "drive/e"),     // phantom (clean)
  ];
  const result = reclaimableWorktrees({
    worktrees,
    isMerged: ({ branch }) => branch !== "drive/c",
    dirtyOf: ({ path }) => path.includes("drive-b") ? ["file1.js"] : [],
  });
  assert.equal(result.reclaim.length, 2); // a, e
  assert.equal(result.keep.length, 3);    // b, c, d

  const reclaimBranches = result.reclaim.map((r) => r.branch).sort();
  assert.deepEqual(reclaimBranches, ["drive/a", "drive/e"]);

  const keepBranches = result.keep.map((k) => k.branch).sort();
  assert.deepEqual(keepBranches, ["drive/b", "drive/c", "drive/d"]);

  // Check blockers
  const b = result.keep.find((k) => k.branch === "drive/b");
  assert.deepEqual(b.blockers.dirty, ["file1.js"]);

  const c = result.keep.find((k) => k.branch === "drive/c");
  assert.equal(c.blockers.merged, true);

  const d = result.keep.find((k) => k.branch === "drive/d");
  assert.equal(d.blockers.outOfRoot, true);
});

// Ref passthrough: reclaimableWorktrees MUST forward its ref to dirtyOf
// (review 2.1 finding 3 — the hardcoded ref used to silently ignore --ref)
test("reclaimableWorktrees: passes default ref through to dirtyOf", () => {
  const seen = [];
  reclaimableWorktrees({
    worktrees: [wt("x", "drive/x")],
    isMerged: () => true,
    dirtyOf: ({ ref }) => { seen.push(ref); return []; },
  });
  assert.deepEqual(seen, ["integrate/tide"]);
});

test("reclaimableWorktrees: honors explicit ref for dirtyOf", () => {
  const seen = [];
  reclaimableWorktrees({
    worktrees: [wt("x", "drive/x")],
    isMerged: () => true,
    dirtyOf: ({ ref }) => { seen.push(ref); return []; },
    ref: "main",
  });
  assert.deepEqual(seen, ["main"]);
});

// Empty input
test("reclaimableWorktrees: empty worktrees returns empty reclaim and keep", () => {
  const result = reclaimableWorktrees({
    worktrees: [],
    isMerged: () => true,
    dirtyOf: () => [],
  });
  assert.deepEqual(result.reclaim, []);
  assert.deepEqual(result.keep, []);
});

// Function purity: no side effects (no global mutation)
test("reclaimableWorktrees: is pure — multiple calls with same input return same output", () => {
  const worktrees = [wt("test", "drive/test")];
  const opts = {
    worktrees,
    isMerged: () => true,
    dirtyOf: () => [],
  };
  const r1 = reclaimableWorktrees(opts);
  const r2 = reclaimableWorktrees(opts);
  assert.deepEqual(r1, r2);
});