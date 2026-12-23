// Steward admit 候选过滤：只对 merge 卡待收口的 change spawn `tide admit`。
import test from "node:test";
import assert from "node:assert/strict";
import { stewardAdmitCandidatesOf, planRound } from "./tide-drive.mjs";

const c = (id, extra = {}) => ({ changeId: id, cards: [], ...extra });
const merge = (status) => ({ taskId: `bl-${Math.random().toString(36).slice(2)}--merge`, kind: "review", status });

test("只保留有待收口 merge 卡的 change（ready/offered/blocked/failed）", () => {
  const out = stewardAdmitCandidatesOf([
    c("ready", { cards: [merge("ready")] }),
    c("blocked", { cards: [merge("blocked")] }),
    c("failed", { cards: [merge("failed")] }),
    c("done", { cards: [merge("done")] }),
    c("impl-only", { cards: [{ taskId: "x--1.1", kind: "implement", status: "blocked" }] }),
    c("archived", { archived: "2026-12-01-archived", cards: [merge("ready")] }),
    c("paused", { poolPaused: true, cards: [merge("ready")] }),
    c("drained", { poolDrained: true, cards: [merge("ready")] }),
    c("env-only", { envGatedOnly: true, cards: [merge("ready")] }),
    c("unapproved", { approval: { status: "proposed" }, cards: [merge("ready")] }),
  ]);
  assert.deepEqual(out.map((x) => x.changeId), ["ready", "blocked", "failed"]);
});

test("无 merge 卡的普通 pool change 不触发 admit spawn", () => {
  assert.equal(stewardAdmitCandidatesOf([c("a"), c("b", { cards: [{ taskId: "b--1.1", kind: "implement", status: "ready" }] })]).length, 0);
});

test("merge 卡 ready 且 gate 只缺 ci → 不排 steward 空转（steward 与主跑都跳过）", () => {
  const m = { taskId: "bl-ciwait--merge", kind: "review", status: "ready" };
  const change = { changeId: "ciwait", admitOk: true, cards: [m] };
  for (const steward of [true, false]) {
    const { launch, skip } = planRound({ changes: [change], steward, ciOnlyOf: (id) => id === m.taskId });
    assert.equal(launch.length, 0, `steward=${steward} 不应排空转 steward`);
    assert.match(skip[0].reason, /waiting CI/);
  }
});

test("merge 卡 blocked 且 gate 只缺 ci → 同样等待 CI，不排 steward", () => {
  const m = { taskId: "bl-ciwait2--merge", kind: "review", status: "blocked" };
  const { launch, skip } = planRound({
    changes: [{ changeId: "ciwait2", admitOk: true, cards: [m] }],
    steward: true,
    ciOnlyOf: (id) => id === m.taskId,
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /waiting CI/);
});

test("merge 卡 failed 即使 gate 只缺 ci → 仍允许 steward 重试（不能把失败卡当等待跳过）", () => {
  const m = { taskId: "bl-failed--merge", kind: "review", status: "failed" };
  const { launch } = planRound({
    changes: [{ changeId: "failed", admitOk: true, cards: [m] }],
    steward: true,
    ciOnlyOf: () => true,
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "steward");
});

test("merge 卡 ready 且非 ci-only → steward 正常 launch", () => {
  const m = { taskId: "bl-ok--merge", kind: "review", status: "ready" };
  const { launch } = planRound({
    changes: [{ changeId: "ok", admitOk: true, cards: [m] }],
    steward: true,
    ciOnlyOf: () => false,
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "steward");
});

test("merge 卡 ready + gate 只缺 ci，但交付不在 main（deliveryNotLanded）→ 不当等待 CI，交 steward 重试前滚", () => {
  // 2026-12-23 实历 tide-change-db-first：前滚 main 失败（worktree_add 超时）后 gate 只缺 ci，
  // 被 mergeWaitCi 当「等 CI」永久跳过——CI 看不到没进 main 的交付。
  const m = { taskId: "bl-unlanded--merge", kind: "review", status: "ready" };
  const { launch, skip } = planRound({
    changes: [{ changeId: "unlanded", admitOk: true, cards: [m], deliveryNotLanded: true }],
    steward: true,
    ciOnlyOf: (id) => id === m.taskId,
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "steward");
  assert.equal(skip.length, 0);
});
