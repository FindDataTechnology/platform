import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED_KINDS,
  TASK_ROLES,
  admitMissingOwners,
  classifyBlockedState,
  deriveNextActionForTask,
} from "../lib/task-state.js";

test("admitMissingOwners maps each missing segment to its owner role/mode", () => {
  const owners = admitMissingOwners([
    "bl-x:gate",
    "bl-x--review-verify:review",
    "bl-x--verify:verify",
    "bl-x--merge:review",
    "review",
    "unknown-row",
  ]);
  assert.deepEqual(owners.map((o) => [o.segment, o.ownerRole, o.mode]), [
    ["bl-x:gate", TASK_ROLES.IMPLEMENTER, "rework"],
    ["bl-x--review-verify:review", TASK_ROLES.REVIEWER, "review"],
    ["bl-x--verify:verify", TASK_ROLES.VERIFIER, "verify"],
    ["bl-x--merge:review", TASK_ROLES.STEWARD, "merge"],
    ["review", TASK_ROLES.REVIEWER, "review"],
    ["unknown-row", TASK_ROLES.RECONCILER, "reconcile"],
  ]);
});

test("classifyBlockedState: no-admit routes missing segment to the gap owner", () => {
  const cls = classifyBlockedState("**BLOCKED(no-admit)** 尚未执行合并", {
    missing: ["bl-x:gate", "bl-x--verify:verify"],
  });
  assert.equal(cls.kind, BLOCKED_KINDS.INVALID_STATE);
  assert.equal(cls.code, "blocked:no-admit");
  assert.equal(cls.ownerRole, TASK_ROLES.IMPLEMENTER);
  assert.equal(cls.mode, "rework");
  assert.equal(cls.releaseCondition, "admit-pass");
  assert.equal(cls.missing.length, 2);
});

test("classifyBlockedState: both implementation and verification gaps get routed deterministically", () => {
  const cls = classifyBlockedState("BLOCKED(no-admit)", {
    missing: ["bl-x--verify:verify"],
  });
  assert.equal(cls.ownerRole, TASK_ROLES.VERIFIER);
  assert.equal(cls.mode, "verify");
});

test("classifyBlockedState: pre_existing_dirt is deterministic reconciler work, never an LLM round", () => {
  const cls = classifyBlockedState("BLOCKED(pre_existing_dirt): merge worktree dirty");
  assert.equal(cls.kind, BLOCKED_KINDS.INVALID_STATE);
  assert.equal(cls.ownerRole, TASK_ROLES.RECONCILER);
  assert.equal(cls.mode, "worktree-clean");
  assert.equal(cls.releaseCondition, "merge-worktree-clean");
});

test("classifyBlockedState: waiting external kinds do not enter normal slots", () => {
  const env = classifyBlockedState("BLOCKED(needs-environment): 真机不可用");
  assert.equal(env.kind, BLOCKED_KINDS.WAITING_EXTERNAL);
  assert.equal(env.ownerRole, TASK_ROLES.ENV_RUNNER);
  assert.equal(env.mode, "env-round");
  const ci = classifyBlockedState("waiting for CI snapshot");
  assert.equal(ci.ownerRole, TASK_ROLES.CI_READER);
  assert.equal(ci.mode, "ci-watch");
  const human = classifyBlockedState("needs approval from operator");
  assert.equal(human.ownerRole, TASK_ROLES.OPERATOR);
  assert.equal(human.mode, "human-gate");
});

test("classifyBlockedState: ordinary review findings are codeable rework", () => {
  const cls = classifyBlockedState("review found a failing case; please fix");
  assert.equal(cls.kind, BLOCKED_KINDS.CODEABLE);
  assert.equal(cls.ownerRole, TASK_ROLES.IMPLEMENTER);
  assert.equal(cls.mode, "rework");
  assert.equal(cls.releaseCondition, "new-tree-version");
});

test("deriveNextActionForTask: implement ready/queued/blocked/missing", () => {
  assert.deepEqual(
    (({ role, mode, eligible, reason }) => ({ role, mode, eligible, reason }))(
      deriveNextActionForTask({ task: { taskId: "bl-x--1.1", kind: "implement", status: "ready" } }),
    ),
    { role: TASK_ROLES.IMPLEMENTER, mode: "pool", eligible: true, reason: "ready" },
  );
  const queued = deriveNextActionForTask({ task: { taskId: "bl-x--1.1", kind: "implement", status: "queued" } });
  assert.equal(queued.eligible, false);
  assert.equal(queued.reason, "deps-unmet");

  const blockedUnchanged = deriveNextActionForTask({
    task: { taskId: "bl-x--1.1", kind: "implement", status: "blocked" },
    blockedConclusion: "BLOCKED(needs_example): failing test",
    treeChangedSinceBlock: false,
  });
  assert.equal(blockedUnchanged.role, TASK_ROLES.IMPLEMENTER);
  assert.equal(blockedUnchanged.mode, "rework");
  assert.equal(blockedUnchanged.eligible, false);
  assert.equal(blockedUnchanged.reason, "tree-unchanged");

  const blockedChanged = deriveNextActionForTask({
    task: { taskId: "bl-x--1.1", kind: "implement", status: "blocked" },
    blockedConclusion: "BLOCKED(needs_example): failing test",
    treeChangedSinceBlock: true,
  });
  assert.equal(blockedChanged.role, TASK_ROLES.IMPLEMENTER);
  assert.equal(blockedChanged.mode, "rework");
  assert.equal(blockedChanged.eligible, true);
  assert.equal(blockedChanged.reason, "blocked-codeable");

  const blockedEnv = deriveNextActionForTask({
    task: { taskId: "bl-x--1.1", kind: "implement", status: "blocked" },
    blockedConclusion: "BLOCKED(needs-environment): device offline",
  });
  assert.equal(blockedEnv.role, TASK_ROLES.ENV_RUNNER);
  assert.equal(blockedEnv.mode, "env-round");
  assert.equal(blockedEnv.eligible, false);
});

test("deriveNextActionForTask: merge never enters steward without admit; missing segment picks owner", () => {
  const refused = deriveNextActionForTask({
    task: { taskId: "bl-x--merge", kind: "merge", status: "blocked" },
    admitOk: false,
    admitMissing: ["bl-x:gate", "bl-x--verify:verify"],
  });
  assert.equal(refused.role, TASK_ROLES.IMPLEMENTER);
  assert.equal(refused.mode, "rework");
  assert.equal(refused.eligible, false);
  assert.equal(refused.reason, "admit-missing");
  assert.equal(refused.missing.length, 2);

  const verifyOwner = deriveNextActionForTask({
    task: { taskId: "bl-x--merge", kind: "merge", status: "ready" },
    admitOk: false,
    admitMissing: ["bl-x--verify:verify"],
  });
  assert.equal(verifyOwner.role, TASK_ROLES.VERIFIER);
  assert.equal(verifyOwner.mode, "verify");

  const admitted = deriveNextActionForTask({
    task: { taskId: "bl-x--merge", kind: "merge", status: "ready" },
    admitOk: true,
  });
  assert.equal(admitted.role, TASK_ROLES.STEWARD);
  assert.equal(admitted.mode, "merge");
  assert.equal(admitted.eligible, true);
  assert.equal(admitted.reason, "admit-ok");
});

test("deriveNextActionForTask: review/verify roles and combined judge mode", () => {
  const review = deriveNextActionForTask({
    task: { taskId: "bl-x--2.1", kind: "review", status: "ready" },
  });
  assert.equal(review.role, TASK_ROLES.REVIEWER);
  assert.equal(review.mode, "review");
  assert.equal(review.eligible, true);

  const combined = deriveNextActionForTask({
    task: { taskId: "bl-x--review-verify", kind: "review", status: "ready" },
  });
  assert.equal(combined.mode, "combined-judge");

  const blockedReview = deriveNextActionForTask({
    task: { taskId: "bl-x--2.1", kind: "review", status: "blocked" },
    blockedConclusion: "review findings require change",
  });
  assert.equal(blockedReview.role, TASK_ROLES.IMPLEMENTER);
  assert.equal(blockedReview.mode, "rework");
  assert.equal(blockedReview.eligible, false);
  assert.equal(blockedReview.reason, "blocked-findings");
});

test("deriveNextActionForTask: state gates short-circuit LLM dispatch", () => {
  const active = deriveNextActionForTask({
    task: { taskId: "bl-x--1.1", kind: "implement", status: "running" },
  });
  assert.equal(active.eligible, false);
  assert.equal(active.reason, "active");

  const failed = deriveNextActionForTask({
    task: { taskId: "bl-x--1.1", kind: "implement", status: "failed" },
  });
  assert.equal(failed.role, TASK_ROLES.RECONCILER);
  assert.equal(failed.mode, "retry");
  assert.equal(failed.eligible, false);

  const env = deriveNextActionForTask({
    task: { taskId: "bl-x--3.1", kind: "verify", status: "ready" },
    envGated: true,
  });
  assert.equal(env.role, TASK_ROLES.ENV_RUNNER);
  assert.equal(env.mode, "env-round");
  assert.equal(env.eligible, false);

  const landed = deriveNextActionForTask({
    task: { taskId: "bl-x--merge", kind: "merge", status: "ready" },
    changePhase: "landed",
    admitOk: false,
  });
  assert.equal(landed.role, TASK_ROLES.RECONCILER);
  assert.equal(landed.mode, "closeout");
  assert.equal(landed.eligible, false);

  const archived = deriveNextActionForTask({
    task: { taskId: "bl-x--1.1", kind: "implement", status: "ready" },
    changePhase: "archived",
  });
  assert.equal(archived.reason, "change-terminal");
  assert.equal(archived.eligible, false);
});