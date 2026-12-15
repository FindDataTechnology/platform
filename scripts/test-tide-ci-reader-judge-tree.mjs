// judgeTreeOf: pick the right tree for batch re-judge (tide-reader-judge-right-tree)
//
// Root cause (2026-12-14 17:23 pool 1.5): the reader judged `ready` cards on the
// main tree using "the last commit that touched the change dir" — which is the
// PLAN commit, not the delivery commit. Delivery lives on the lane branch →
// main tree lacks the delivered files → acceptance fails → block/acceptance.
//
// Three mutually exclusive scenarios:
// 1. lane worktree reachable & delivery commit in lane HEAD ancestry → "worktree" mode
// 2. lane gone but delivery commit in main HEAD ancestry → "merged" mode
// 3. both unreachable → "unknown" (MUST NOT block — cannot judge is not guilty)

import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { judgeTreeOf, resolveDeliverySha, lanePathOf, verdictFromOutput, handleReadyCard, noteUnknown } from "./tide-ci-reader.mjs";

function initRepo(dir) {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["-C", dir, "config", "user.email", "test@test"], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "config", "user.name", "test"], { stdio: "ignore" });
  writeFileSync(path.join(dir, "a.txt"), "a");
  execFileSync("git", ["-C", dir, "add", "a.txt"], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"], { stdio: "ignore" });
}

function head(dir) {
  return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function commitFile(dir, file, content, msg) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
  execFileSync("git", ["-C", dir, "add", file], { stdio: "ignore" });
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", msg], { stdio: "ignore" });
  return head(dir);
}

// ── Scenario 1: lane reachable, delivery in lane HEAD → worktree ──────────

test("judgeTreeOf: lane-only delivery (main lacks it) → worktree mode", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-wt-"));
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    // A worktree whose HEAD descends from the delivery commit.
    const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      // Main priority (2026-12-15): lane mode is the FALLBACK for deliveries
      // main does not have. Make main lack it.
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });
      const task = { runCwd: wt };
      const result = judgeTreeOf(task, delivery, { repoRoot: dir });
      assert.equal(result.mode, "worktree");
      assert.equal(result.worktreePath, wt);
      assert.equal(result.reason, "delivery_in_lane_head");
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Scenario 2: lane gone, delivery in main HEAD → merged ────────────────

test("judgeTreeOf: lane gone, delivery in main HEAD → merged mode with card's delivery sha", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-merged-"));
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    const task = { runCwd: path.join(dir, "gone-lane") }; // worktree path no longer exists
    const result = judgeTreeOf(task, delivery, { repoRoot: dir });
    assert.equal(result.mode, "merged");
    assert.equal(result.mergedSha, delivery);
    assert.equal(result.reason, "delivery_in_main_head");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Scenario 3: both unreachable → unknown, NOT block ────────────────────

test("judgeTreeOf: lane gone, delivery unmerged → unknown(judge_tree_unreachable)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-unknown-"));
  try {
    initRepo(dir);
    // Delivery commit lives on a lane branch that never merged to main.
    execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "lane"], { stdio: "ignore" });
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "checkout", "-q", "main"], { stdio: "ignore" });
    const task = { runCwd: path.join(dir, "reclaimed-lane") };
    const result = judgeTreeOf(task, delivery, { repoRoot: dir });
    assert.equal(result.mode, "unknown");
    assert.equal(result.reason, "judge_tree_unreachable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("judgeTreeOf: no delivery sha → unknown (no juggling with plan commits)", () => {
  const result = judgeTreeOf({ runCwd: null }, null, { repoRoot: "/nonexistent" });
  assert.equal(result.mode, "unknown");
  assert.equal(result.reason, "no_delivery_sha");
});

// ── Negative case: pool 1.5 reproducer ───────────────────────────────────

test("judgeTreeOf: pool 1.5 reproducer — delivery in lane, main lacks files → worktree, NOT block", () => {
  // The 17:23 incident: pool 1.5's `scripts/tide-pool-shadow-compare.mjs` was
  // delivered on the lane branch, never merged. The old reader derived mergedSha
  // from "last commit touching the change dir" (the plan commit), ran the test
  // on main where the file does not exist → block/acceptance. The selection must
  // now be the lane worktree — the caller's `node --test` there passes 14/14.
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-pool15-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "scripts/tide-pool-shadow-compare.mjs", "export default 1;", "delivery: pool 1.5");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      // Main tree goes back to a state that never contained the delivery.
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });

      const task = { runCwd: wt };
      const result = judgeTreeOf(task, delivery, { repoRoot: dir });
      assert.equal(result.mode, "worktree");
      assert.equal(result.worktreePath, wt);
      // The old behaviour answered block/acceptance here; the new answer must not.
      assert.notEqual(result.mode, "unknown");
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Distinction: a real red in the lane stays worktree (caller judges block) ──

test("judgeTreeOf: real red in lane-only delivery → still worktree mode (tree choice is not the verdict)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-real-red-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });
      const result = judgeTreeOf({ runCwd: wt }, delivery, { repoRoot: dir });
      // A red test in the lane is judged by the caller against THIS tree; the
      // tree selection itself must stay worktree so the caller can see the red.
      assert.equal(result.mode, "worktree");
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Real-ledger shape: no recorded deliverySha, lane HEAD is the delivery ──

test("resolveDeliverySha + judgeTreeOf: real card shape (no deliverySha field) reaches worktree mode", () => {
  // The live ledger's card.source.tide has no deliverySha at all (verified
  // 2026-12-14 on bl-tide-task-pool--1.5). Judge must still select the lane.
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-real-card-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
      initRepo(dir);
    const deliverySha0 = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, "HEAD"], { stdio: "ignore" });
    try {
      // Lane-only: main must lack the delivery for worktree mode (main-first
      // order 2026-12-15). The card's baseSha stays the pre-delivery commit.
      const base = execFileSync("git", ["-C", dir, "rev-parse", "HEAD~1"], { encoding: "utf8" }).trim();
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });
      // Shape copied from the real card: source.tide.runCwd, no deliverySha.
      const task = { card: { source: { tide: { runCwd: wt, baseSha: base } } } };
      const deliverySha = resolveDeliverySha(task);
      assert.equal(deliverySha, deliverySha0);
      const tree = judgeTreeOf(task, deliverySha, { repoRoot: dir });
      assert.equal(tree.mode, "worktree");
      assert.equal(tree.worktreePath, wt);
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveDeliverySha: lane gone and no recorded sha → null (unknown, never block)", () => {
  const task = { card: { source: { tide: { runCwd: "/nonexistent/judge-tree-lane" } } } };
  assert.equal(resolveDeliverySha(task), null);
  assert.equal(judgeTreeOf(task, resolveDeliverySha(task), { repoRoot: "/nonexistent" }).mode, "unknown");
});

test("resolveDeliverySha: recorded sha wins over lane HEAD", () => {
  const task = { runCwd: "/nonexistent/judge-tree-lane", card: { source: { tide: { deliverySha: "abc1234" } } } };
  assert.equal(resolveDeliverySha(task), "abc1234");
});

// ── Real ledger record: task.delivery_pushed carries the delivery sha ──────
//
// card.source.tide.deliverySha has no writer in the repo, but lib/delivery-push.js
// records every pushed deliverable as a `task.delivery_pushed` event
// ({branch, sha, remote}; 35 live rows on 2026-12-15, all cards still `ready`).
// Not consuming it leaves a lane-reclaimed card that DID merge at
// unknown(no_delivery_sha) forever — Scenario 2 would never fire on real data.

const delivered = (sha, at = 1) => ({ kind: "task.delivery_pushed", detail: { branch: "drive/x", sha, remote: "origin" }, at });

test("resolveDeliverySha: lane gone → latest task.delivery_pushed sha (real event shape)", () => {
  const task = { taskId: "bl-x--1.1", card: { source: { tide: { runCwd: "/nonexistent/judge-tree-lane" } } } };
  const readEvents = () => [
    delivered("early000", 1),
    { kind: "task.gate", detail: {}, at: 2 },
    delivered("final111", 3), // rework rounds push again — latest push is the delivery
  ];
  assert.equal(resolveDeliverySha(task, { readEvents }), "final111");
});

test("resolveDeliverySha + judgeTreeOf: lane reclaimed + task.delivery_pushed in main → merged", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-ledger-merged-"));
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    const task = { taskId: "bl-x--1.1", card: { source: { tide: { runCwd: path.join(dir, "gone-lane") } } } };
    const sha = resolveDeliverySha(task, { readEvents: () => [delivered(delivery)] });
    assert.equal(sha, delivery);
    const tree = judgeTreeOf(task, sha, { repoRoot: dir });
    assert.equal(tree.mode, "merged");
    assert.equal(tree.mergedSha, delivery);
    assert.equal(tree.reason, "delivery_in_main_head");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveDeliverySha + judgeTreeOf: recorded delivery not merged → unknown(judge_tree_unreachable), NOT block", () => {
  // Measured on live data 2026-12-15: 0/35 task.delivery_pushed shas sit in the
  // integration lineage yet (those cards are still `ready`) — this shape is the
  // norm until merge, and it must stay unknown, never block.
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-ledger-unmerged-"));
  try {
    initRepo(dir);
    execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "lane"], { stdio: "ignore" });
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "checkout", "-q", "main"], { stdio: "ignore" });
    const task = { taskId: "bl-x--1.1", card: { source: { tide: { runCwd: path.join(dir, "reclaimed-lane") } } } };
    const tree = judgeTreeOf(task, resolveDeliverySha(task, { readEvents: () => [delivered(delivery)] }), { repoRoot: dir });
    assert.equal(tree.mode, "unknown");
    assert.equal(tree.reason, "judge_tree_unreachable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveDeliverySha: live lane HEAD wins over the ledger event (no DB read needed)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-lane-wins-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, "HEAD"], { stdio: "ignore" });
    try {
      const task = { taskId: "bl-x--1.1", runCwd: wt };
      const readEvents = () => { throw new Error("ledger must not be read while the lane is alive"); };
      assert.equal(resolveDeliverySha(task, { readEvents }), head(dir));
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveDeliverySha: ledger read throws → null (unknown, reader never dies)", () => {
  const task = { taskId: "bl-x--1.1", card: { source: { tide: { runCwd: "/nonexistent/judge-tree-lane" } } } };
  const readEvents = () => { throw new Error("db closed"); };
  assert.equal(resolveDeliverySha(task, { readEvents }), null);
});

// ── Shared checkout is not a lane (real ledger shape, measured 2026-12-14) ──
//
// 54 live cards record the SHARED main checkout as card.source.tide.runCwd
// (e.g. bl-add-blueprint-gap-scan--merge, bl-tide-dispatcher-inspection--1.1:
// runCwd=<shared main checkout>, branch integrate/tide). Selecting
// "worktree" there makes the reader run acceptance ON the shared tree — the
// wrong-tree class this change exists to kill. The base checkout must fall
// through to merged/unknown, never be called a lane.

test("lanePathOf: task.repo alone is never a lane (base-checkout fallback removed)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-repo-fallback-"));
  try {
    initRepo(dir);
    assert.equal(lanePathOf({ repo: dir }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("judgeTreeOf: runCwd == shared checkout → shared tree is never a lane (unknown, not block)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-shared-"));
  try {
    initRepo(dir);
    commitFile(dir, "b.txt", "b", "delivery");
    // Real card shape: base repo and runCwd are the SAME directory (shared checkout).
    const task = { repo: dir, card: { source: { tide: { runCwd: dir, branch: "integrate/tide" } } } };
    const sha = resolveDeliverySha(task, { repoRoot: dir });
    // No recorded delivery sha — and the shared HEAD is not the card's delivery.
    assert.equal(sha, null);
    const tree = judgeTreeOf(task, sha, { repoRoot: dir });
    assert.equal(tree.mode, "unknown");
    assert.equal(tree.reason, "no_delivery_sha");
    assert.equal(tree.worktreePath, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("judgeTreeOf: shared checkout + recorded delivery sha in main HEAD → merged, not worktree", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-shared-merged-"));
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    const task = { repo: dir, card: { source: { tide: { runCwd: dir, deliverySha: delivery } } } };
    const tree = judgeTreeOf(task, resolveDeliverySha(task, { repoRoot: dir }), { repoRoot: dir });
    assert.equal(tree.mode, "merged");
    assert.equal(tree.mergedSha, delivery);
    assert.equal(tree.worktreePath, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Fall-through: a live worktree whose HEAD lacks the delivery ────────────
//
// The lane worktree is recorded (runCwd) but its HEAD never contained the
// delivery commit — the delivery landed on a sibling branch (delivery pushed
// after the lane was cut, or a re-cut lane). judgeTreeOf MUST NOT call that
// worktree the judging tree; it falls through to the main-tree check
// (merged) or unknown(judge_tree_unreachable), never a worktree-mode misjudge.

test("judgeTreeOf: worktree HEAD lacks the delivery, main lacks it → unknown(judge_tree_unreachable)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-fallthrough-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    // Delivery lives on a sibling lane branch; the recorded worktree sits on main.
    execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "lane"], { stdio: "ignore" });
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "checkout", "-q", "main"], { stdio: "ignore" });
    execFileSync("git", ["-C", dir, "worktree", "add", wt, "HEAD"], { stdio: "ignore" });
    try {
      const result = judgeTreeOf({ runCwd: wt }, delivery, { repoRoot: dir });
      assert.equal(result.mode, "unknown");
      assert.equal(result.reason, "judge_tree_unreachable");
      assert.equal(result.worktreePath, undefined);
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("judgeTreeOf: worktree HEAD lacks the delivery, main has it → merged (fall-through)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-fallthrough-merged-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "lane"], { stdio: "ignore" });
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "checkout", "-q", "main"], { stdio: "ignore" });
    execFileSync("git", ["-C", dir, "merge", "-q", "--no-edit", "lane"], { stdio: "ignore" });
    // Worktree pinned at the pre-merge main commit: it never saw the delivery.
    execFileSync("git", ["-C", dir, "worktree", "add", wt, "HEAD~1"], { stdio: "ignore" });
    try {
      const result = judgeTreeOf({ runCwd: wt }, delivery, { repoRoot: dir });
      assert.equal(result.mode, "merged");
      assert.equal(result.mergedSha, delivery);
      assert.equal(result.reason, "delivery_in_main_head");
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Card spelling: card.runCwd is read when runCwd is absent ─────────────

test("judgeTreeOf: card.runCwd is the worktree path when flat runCwd is absent", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-cardcwd-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });
      const result = judgeTreeOf({ card: { runCwd: wt } }, delivery, { repoRoot: dir });
      assert.equal(result.mode, "worktree");
      assert.equal(result.worktreePath, wt);
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Scenario 3 区分度：真红在正确树上照常 block，判定面不丢判词 ─────────────
//
// The tree selector picks the tree; the verdict is regate's own output. These
// pin the parse that feeds "照常 block" — a red lane must surface as block with
// the failing assertion text intact, and a missing verdict line must not
// silently pass or inflate a verdict.

test("verdictFromOutput: red lane on the right tree → block verdict parsed (Scenario 3)", () => {
  const out = "  ✗ acceptance: assertion failed: expected 14 pass, got 12\n  · bl-tide-task-pool--1.5: → verdict block";
  assert.equal(verdictFromOutput(out), "block");
});

test("verdictFromOutput: pass parsed; no verdict line → caller fallback", () => {
  assert.equal(verdictFromOutput("  · task: → verdict pass"), "pass");
  assert.equal(verdictFromOutput("no verdict line here"), "?");
  assert.equal(verdictFromOutput("no verdict line here", "exit 1"), "exit 1");
});

// ── Reader dispatch wiring：unknown 留事件、选树决定 regate 参数 ─────────────
//
// The pure selector was green while these call sites had no pin: a mutant that
// dropped the `task.ci_reader_unknown` event (spec Scenario 2 "并留台账事件") or
// swapped the two modes' regate args left every test above green. Pin the seam
// the reader actually calls.

test("noteUnknown: records task.ci_reader_unknown with reason + snapshot", () => {
  const calls = [];
  noteUnknown("bl-x--1.1", { mode: "unknown", reason: "judge_tree_unreachable" }, "snapabc", {
    record: (...a) => calls.push(a),
  });
  assert.equal(calls.length, 1);
  const [id, kind, payload] = calls[0];
  assert.equal(id, "bl-x--1.1");
  assert.equal(kind, "task.ci_reader_unknown");
  assert.deepEqual(payload.detail, { reason: "judge_tree_unreachable", snapshot: "snapabc" });
  assert.equal(typeof payload.now, "number");
});

test("noteUnknown: unreadable ledger never kills the reader", () => {
  assert.doesNotThrow(() => noteUnknown("bl-x--1.1", { reason: "judge_tree_unreachable" }, "s", {
    record: () => { throw new Error("db locked"); },
  }));
});

test("handleReadyCard: unknown → leaves event, never runs regate, never blocks", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-unknown-wire-"));
  try {
    initRepo(dir);
    const bogus = "0".repeat(40); // not in any tree
    const task = { task_id: "bl-x--1.1", card: { source: { tide: { deliverySha: bogus } } } };
    const ran = [];
    const noted = [];
    const { tree, verdict } = handleReadyCard(task, "snapabc", {
      repoRoot: dir,
      runRegate: (args) => { ran.push(args); return "should not run"; },
      note: (...a) => noted.push(a),
    });
    assert.equal(tree.mode, "unknown");
    assert.equal(tree.reason, "judge_tree_unreachable");
    assert.equal(verdict, null); // caller counts it as "other", not block
    assert.equal(ran.length, 0);
    assert.equal(noted.length, 1);
    assert.equal(noted[0][0], "bl-x--1.1");
    assert.equal(noted[0][1].reason, "judge_tree_unreachable");
    assert.equal(noted[0][2], "snapabc");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleReadyCard: worktree mode omits --merged/--ci-snapshot (regate rejects dangling snapshot)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-wt-args-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });
      const task = { task_id: "bl-x--1.1", runCwd: wt, card: { source: { tide: { deliverySha: delivery } } } };
      let args;
      const { tree, verdict, failed } = handleReadyCard(task, "snapabc", {
        repoRoot: dir,
        runRegate: (a) => { args = a; return "  · bl-x--1.1: → verdict pass"; },
        note: () => { throw new Error("unknown path must not run"); },
      });
      assert.equal(tree.mode, "worktree");
      assert.equal(verdict, "pass");
      assert.equal(failed, false);
      assert.equal(args.includes("--merged"), false);
      assert.equal(args.includes("--ci-snapshot"), false);
      assert.ok(args.includes("bl-x--1.1") && args.includes("--role") && args.includes("verifier"));
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleReadyCard: merged mode anchors at the delivery sha with the snapshot", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-merged-args-"));
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    const task = { task_id: "bl-x--1.1", card: { source: { tide: { deliverySha: delivery } } } };
    let args;
    const { tree, verdict } = handleReadyCard(task, "snapabc", {
      repoRoot: dir,
      runRegate: (a) => { args = a; return "  · bl-x--1.1: → verdict pass"; },
    });
    assert.equal(tree.mode, "merged");
    assert.equal(verdict, "pass");
    assert.equal(args[args.indexOf("--merged") + 1], delivery);
    assert.equal(args[args.indexOf("--ci-snapshot") + 1], "snapabc");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handleReadyCard: red regate on the right tree → block verdict intact (Scenario 3)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-red-wire-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      execFileSync("git", ["-C", dir, "reset", "-q", "--hard", "HEAD~1"], { stdio: "ignore" });
      const task = { task_id: "bl-x--1.1", runCwd: wt, card: { source: { tide: { deliverySha: delivery } } } };
      const { tree, verdict, failed } = handleReadyCard(task, "snapabc", {
        repoRoot: dir,
        runRegate: () => {
          throw Object.assign(new Error("regate exit 1"), {
            status: 1,
            stdout: "  ✗ acceptance: assertion failed: expected 14 pass, got 12\n  · bl-x--1.1: → verdict block",
          });
        },
      });
      assert.equal(tree.mode, "worktree");
      assert.equal(failed, true);
      assert.equal(verdict, "block"); // failing assertion text surfaced, not degraded to unknown
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
// ── Main-first order (2026-12-15): both trees have the delivery → main ─────
//
// Measured incident: 127 judgeable cards, 8 minutes after a green snapshot,
// only 3 settled. Lane-first sent every collected card to its live lane
// branch — no CI run exists for a lane HEAD, so every rejudge answered
// ci=unknown forever while the green snapshot covered the same delivery in
// main. Whenever BOTH trees carry the delivery, main is the strictly better
// judging tree: acceptance anchors at the delivery sha (stable across lane
// rewrites) and CI is a real fact.

test("judgeTreeOf: delivery in BOTH main and lane → merged (main-first, CI exists)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "judge-tree-both-"));
  const wt = path.join(dir, "..", `${path.basename(dir)}-wt`);
  try {
    initRepo(dir);
    const delivery = commitFile(dir, "b.txt", "b", "delivery");
    // Lane cut AT the delivery — lane HEAD carries it AND main still has it.
    execFileSync("git", ["-C", dir, "worktree", "add", wt, delivery], { stdio: "ignore" });
    try {
      const result = judgeTreeOf({ runCwd: wt }, delivery, { repoRoot: dir });
      assert.equal(result.mode, "merged");
      assert.equal(result.mergedSha, delivery);
      assert.equal(result.reason, "delivery_in_main_head");
    } finally {
      rmSync(wt, { recursive: true, force: true });
      execFileSync("git", ["-C", dir, "worktree", "prune"], { stdio: "ignore" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
