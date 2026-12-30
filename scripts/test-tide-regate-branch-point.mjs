// tide-regate-branch-point-recompute 1.1: when a card's recorded base is a main
// commit newer than its lane fork, the probe refuses it as "parallel rewrite"
// and ci stays unknown forever. regate must recompute the true branch point as
// merge-base(delivery, gitee/main) — but only when the recorded base is PROVEN
// not an ancestor, and never when the recompute itself cannot be proven.
//
// Two layers, matching server/tide-snapshot-pin.test.js:
//   1. PURE arms — scripted oracle/merge-base, run anywhere.
//   2. REAL-DATA arms — the three measured pairs from the proposal (2026-12-17)
//      against this repo's object store; they SKIP with a named reason when a
//      shallow checkout lacks the objects, and one arm builds a real unrelated
//      commit with git commit-tree so the negative needs no history at all.
//
// Run: node --test scripts/test-tide-regate-branch-point.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  recomputeBranchPoint,
  gitMergeBaseOf,
  branchPointRecomputingCiProbe,
} from "./tide-regate.mjs";
import { makeGitIsAncestor, branchPointProof, resolveGitBinary } from "../server/tide-snapshot-pin.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitBinary();

function gitText(...argv) {
  return spawnSync(GIT ?? "git", argv, { cwd: REPO, encoding: "utf8" });
}

function hasCommit(sha) {
  return gitText("cat-file", "-e", `${sha}^{commit}`).status === 0;
}

// Scripted oracle: answers only the pairs it was told about, null otherwise
// (null = "could not answer", never coerced to false).
function scriptedOracle(table) {
  return (ancestor, descendant) => {
    const key = `${ancestor}>${descendant}`;
    return table[key] === undefined ? null : table[key];
  };
}

const BASE = "1111111111111111111111111111111111111111";
const JUDGED = "2222222222222222222222222222222222222222";
const FORK = "3333333333333333333333333333333333333333";

// ── 1. Pure decision table ─────────────────────────────────────────────────

test("drift: recorded base not an ancestor → recomputed fork, original base kept in evidence", () => {
  const r = recomputeBranchPoint({
    baseSha: BASE,
    judgedSha: JUDGED,
    isAncestor: scriptedOracle({ [`${BASE}>${JUDGED}`]: false, [`${FORK}>${JUDGED}`]: true }),
    mergeBase: () => FORK,
  });
  assert.equal(r.baseRecomputed, true);
  assert.equal(r.baseSha, FORK, "the recomputed fork point must become the judged base");
  assert.equal(r.originalBaseSha, BASE, "the recorded base must never be silently dropped");
  assert.match(r.reason, /111111111/, "reason names the recorded base");
  assert.match(r.reason, /333333333/, "reason names the recomputed fork");
});

test("healthy shape: recorded base still an ancestor → untouched", () => {
  // The fork pair is ANSWERED here on purpose: if the drift guard is skipped,
  // the recompute would adopt the fork and this arm must catch it.
  const oracle = scriptedOracle({ [`${BASE}>${JUDGED}`]: true, [`${FORK}>${JUDGED}`]: true });
  const r = recomputeBranchPoint({ baseSha: BASE, judgedSha: JUDGED, isAncestor: oracle, mergeBase: () => FORK });
  assert.equal(r.baseRecomputed, false);
  assert.equal(r.baseSha, BASE);
  assert.equal(r.originalBaseSha, BASE);
});

test("unproven ancestor query (null / throw) never rewrites the base", () => {
  for (const answer of [null, "throw"]) {
    const oracle = answer === "throw" ? () => { throw new Error("git gone"); } : () => null;
    const r = recomputeBranchPoint({ baseSha: BASE, judgedSha: JUDGED, isAncestor: oracle, mergeBase: () => FORK });
    assert.equal(r.baseRecomputed, false, String(answer));
    assert.equal(r.baseSha, BASE, String(answer));
  }
});

test("no common ancestor: merge-base null → refusal stands, base untouched", () => {
  const r = recomputeBranchPoint({
    baseSha: BASE,
    judgedSha: JUDGED,
    isAncestor: scriptedOracle({ [`${BASE}>${JUDGED}`]: false }),
    mergeBase: () => null,
  });
  assert.equal(r.baseRecomputed, false);
  assert.equal(r.baseSha, BASE);
  assert.match(r.reason, /no common ancestor/);
});

test("recomputed fork must PROVE it is an ancestor; false or null keeps the refusal", () => {
  for (const proof of [false, null]) {
    const r = recomputeBranchPoint({
      baseSha: BASE,
      judgedSha: JUDGED,
      isAncestor: scriptedOracle({ [`${BASE}>${JUDGED}`]: false, [`${FORK}>${JUDGED}`]: proof }),
      mergeBase: () => FORK,
    });
    assert.equal(r.baseRecomputed, false, String(proof));
    assert.equal(r.baseSha, BASE, String(proof));
  }
});

test("missing oracle / missing merge-base reader / equal shas / short sha → untouched", () => {
  const oracle = scriptedOracle({});
  for (const input of [
    { baseSha: BASE, judgedSha: JUDGED, isAncestor: oracle }, // no mergeBase
    { baseSha: BASE, judgedSha: JUDGED, mergeBase: () => FORK }, // no oracle
    { baseSha: BASE, judgedSha: BASE, isAncestor: oracle, mergeBase: () => FORK }, // equal
    { baseSha: "abc", judgedSha: JUDGED, isAncestor: oracle, mergeBase: () => FORK }, // not a sha
    { baseSha: null, judgedSha: JUDGED, isAncestor: oracle, mergeBase: () => FORK },
  ]) {
    const r = recomputeBranchPoint(input);
    assert.equal(r.baseRecomputed, false, JSON.stringify(input));
  }
});

// ── 2. The probe wrapper carries both bases into the event ─────────────────

test("wrapper: a recomputed probe labels baseRecomputed:true with the original base", async () => {
  const upstream = async () => ({ status: "unknown", reason: "no CI run for commit 222222222 yet", base: FORK, judged: JUDGED });
  const probe = branchPointRecomputingCiProbe({
    upstream,
    recompute: { baseRecomputed: true, baseSha: FORK, originalBaseSha: BASE },
  });
  const r = await probe({});
  assert.equal(r.status, "unknown");
  assert.equal(r.baseRecomputed, true);
  assert.equal(r.originalBaseSha, BASE);
  assert.equal(r.base, FORK, "the probe's own base (the judged fallback) stays the fork");
  assert.match(r.reason, /base recomputed: 111111111 → 333333333/);
});

test("wrapper: a non-recomputed probe passes the upstream verdict through unchanged", async () => {
  const upstreamResult = { status: "pass", reason: null, base: BASE, judged: JUDGED };
  const probe = branchPointRecomputingCiProbe({
    upstream: async () => upstreamResult,
    recompute: { baseRecomputed: false, baseSha: BASE, originalBaseSha: BASE },
  });
  assert.deepEqual(await probe({}), upstreamResult);
});

// ── 3. Real-data arms: the three measured pairs (proposal, 2026-12-17) ─────

// recorded base (a main commit newer than the lane fork) — delivery — expected
// true fork point where the proposal measured one.
const PAIRS = [
  { recorded: "6c6813b0520e2f3f1743b6b0a40033b092c38642", delivery: "544c121e4", fork: "5e6060b7ea9517b667c15791ff175ec7e20b9ff0" },
  { recorded: "c79556111", delivery: "3c9458b45", fork: null },
  { recorded: "a7fe1a558", delivery: "5f5c81603", fork: null },
];

test("real data: each measured pair recomputes to a proven ancestor and probes branch_point", (t) => {
  const shas = PAIRS.flatMap((p) => [p.recorded, p.delivery, ...(p.fork ? [p.fork] : [])]);
  const missing = shas.filter((s) => !hasCommit(s));
  if (!GIT || !hasCommit("gitee/main") || missing.length > 0) {
    t.skip(`real-data arm not runnable here (git=${GIT ?? "none"}, missing objects: ${missing.join(",") || "none"})`);
    return;
  }
  const isAncestor = makeGitIsAncestor({ repo: REPO });
  for (const { recorded, delivery, fork: expectedFork } of PAIRS) {
    // The measured shape: recorded base is NOT an ancestor of the delivery.
    assert.equal(isAncestor(recorded, delivery), false, `${recorded}: recorded base must have drifted past the fork`);
    const r = recomputeBranchPoint({
      baseSha: recorded,
      judgedSha: delivery,
      isAncestor,
      mergeBase: gitMergeBaseOf({ repo: REPO }),
    });
    assert.equal(r.baseRecomputed, true, `${recorded} vs ${delivery}: recompute must fire on the measured shape`);
    if (expectedFork) assert.equal(r.baseSha, expectedFork, "the proposal's measured fork point must come back exactly");
    assert.equal(r.originalBaseSha, recorded);
    assert.equal(isAncestor(r.baseSha, delivery), true, "recomputed fork must be a proven ancestor of the delivery");
    const proof = branchPointProof({ baseSha: r.baseSha, judgedSha: delivery, isAncestor });
    assert.equal(proof.relation, "branch_point", "the recomputed base must now prove branch_point");
  }
});

test("real data: production probe shape — drifted gitee/main tip vs a real delivery also recomputes", (t) => {
  const delivery = "544c121e4";
  const tipOut = gitText("rev-parse", "--verify", "gitee/main");
  if (!GIT || tipOut.status !== 0 || !hasCommit(delivery)) {
    t.skip("real-data arm not runnable here (no gitee/main or delivery object)");
    return;
  }
  const tip = tipOut.stdout.trim();
  const isAncestor = makeGitIsAncestor({ repo: REPO });
  // The production fallback IS the gitee/main tip; when it has moved past the
  // lane fork it is not an ancestor of the delivery — the exact refusal shape.
  if (isAncestor(tip, delivery) !== false) {
    t.skip("gitee/main tip currently contains the delivery — the drifted-tip shape is not present");
    return;
  }
  const r = recomputeBranchPoint({
    baseSha: tip,
    judgedSha: delivery,
    isAncestor,
    mergeBase: gitMergeBaseOf({ repo: REPO }),
  });
  assert.equal(r.baseRecomputed, true);
  assert.equal(r.originalBaseSha, tip);
  assert.equal(branchPointProof({ baseSha: r.baseSha, judgedSha: delivery, isAncestor }).relation, "branch_point");
});

test("real data: genuinely unrelated delivery (no common ancestor) still refuses", (t) => {
  if (!GIT) {
    t.skip("no resolvable git binary — real refusal arm not runnable");
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "regate-bp-"));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (...args) => execFileSync(GIT, args, { cwd: dir, encoding: "utf8", env, timeout: 20_000 }).trim();
  try {
    git("init", "-q");
    const emptyTree = git("mktree"); // a tree with no entries
    // Two ROOT commits share no ancestor — a true unrelated delivery.
    const rootA = git("commit-tree", emptyTree, "-m", "root A");
    const rootB = git("commit-tree", emptyTree, "-m", "root B");
    const isAncestor = makeGitIsAncestor({ repo: dir });
    assert.equal(isAncestor(rootA, rootB), false, "real git: two roots share no ancestor");
    const r = recomputeBranchPoint({
      baseSha: rootA,
      judgedSha: rootB,
      isAncestor,
      mergeBase: gitMergeBaseOf({ repo: dir, ref: rootA }),
    });
    assert.equal(r.baseRecomputed, false, "no common ancestor must never be recomputed into a pass");
    assert.equal(r.baseSha, rootA);
    assert.match(r.reason, /no common ancestor/);
    // Downstream stays the real refusal, never a fabricated branch point.
    assert.equal(branchPointProof({ baseSha: rootA, judgedSha: rootB, isAncestor }).relation, "unrelated");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── 4. Wiring: both CLI paths go through the recompute ─────────────────────

test("wiring: every non-snapshot CI probe path in tide-regate goes through buildRecomputedCiProbe", () => {
  const src = readFileSync(path.join(REPO, "scripts", "tide-regate.mjs"), "utf8");
  const merged = src.indexOf("buildRecomputedCiProbe({ slug, judgedSha: mergedSha");
  assert.ok(merged > 0, "merged (collected) path must rebuild the CI probe with the recompute");
  const worktree = src.indexOf("buildRecomputedCiProbe({ slug, judgedSha: task.baseSha");
  assert.ok(worktree > 0, "worktree path must rebuild the CI probe with the recompute");
  // The call must sit under its LIVE guard, not a disabled branch: pinning the
  // call text alone stays green when the guard is turned into `if (false)`.
  assert.ok(
    src.includes("if (slug && task.baseSha && !verdictFile) {\n      const { probe, recompute } = buildRecomputedCiProbe({ slug, judgedSha: task.baseSha"),
    "worktree recompute call must be the guarded (live) one",
  );
  // The raw fallback wiring this change replaces must be gone from the merged path.
  assert.equal(src.includes("buildGithubCiProbe({ slug, sha: mergedSha, fallbackSha: giteeBaseOf(treeRoot) })"), false);
});
