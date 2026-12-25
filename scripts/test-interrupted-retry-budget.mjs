// 连续中断卡的跨波退避判据：3 次连续 interrupted 后进入退避，有真实 settle 清空；
// 回收时把 streak 带过 delete/re-register 边界，避免每波新行从 0 重算。
import test from "node:test";
import assert from "node:assert/strict";

const {
  reclaimAndRegister,
  interruptedRetryState,
  interruptedBackoffRemainingMs,
  INTERRUPTED_RETRY_CAP,
  INTERRUPTED_BACKOFF_BASE_MS,
  INTERRUPTED_BACKOFF_MAX_MS,
} = await import("./tide-run-backlog.mjs");

const settled = (reason, at = 1000) => ({ kind: "task.settled", at, detail: { reason } });

test("interruptedRetryState：无 marker 时按本行 interrupted settle 累加", () => {
  const events = [settled("interrupted", 100), settled("interrupted", 200), { kind: "task.gate", at: 300, detail: {} }];
  assert.deepEqual(interruptedRetryState(events), { streak: 2, lastAt: 200 });
});

test("interruptedRetryState：从 carried marker 继续累加；非 interrupted settle 清零", () => {
  const events = [
    { kind: "task.retry_budget", at: 10, detail: { interruptedStreak: 2, lastInterruptedAt: 5 } },
    settled("interrupted", 100),
    settled("ok", 200),
    settled("interrupted", 300),
  ];
  assert.deepEqual(interruptedRetryState(events), { streak: 1, lastAt: 300 });
});

test("interruptedBackoffRemainingMs：未到 cap 不退避；到 cap 退避 15m；翻倍封顶 2h", () => {
  const now = 10_000_000;
  assert.equal(interruptedBackoffRemainingMs({ streak: INTERRUPTED_RETRY_CAP - 1, lastInterruptedAt: now, now }), 0);
  assert.equal(
    interruptedBackoffRemainingMs({ streak: INTERRUPTED_RETRY_CAP, lastInterruptedAt: now, now }),
    INTERRUPTED_BACKOFF_BASE_MS,
  );
  assert.equal(
    interruptedBackoffRemainingMs({ streak: INTERRUPTED_RETRY_CAP + 1, lastInterruptedAt: now, now }),
    INTERRUPTED_BACKOFF_BASE_MS * 2,
  );
  assert.equal(
    interruptedBackoffRemainingMs({ streak: 99, lastInterruptedAt: now, now }),
    INTERRUPTED_BACKOFF_MAX_MS,
  );
  assert.equal(
    interruptedBackoffRemainingMs({ streak: INTERRUPTED_RETRY_CAP, lastInterruptedAt: now - INTERRUPTED_BACKOFF_BASE_MS - 1, now }),
    0,
    "退避时间已过应允许重派",
  );
});

function makeDeps({ status = "ready", events = [], nowMs = Date.now() } = {}) {
  const tasks = new Map([[ID, { taskId: ID, status }]]);
  const log = [...events];
  const deleted = [];
  const recorded = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: (id) => { tasks.delete(id); deleted.push(id); return { ok: true }; },
    registerTideCard: () => { tasks.set(ID, { taskId: ID, status: "ready" }); },
    offerTask: () => ({ ok: true }),
    recordEvent: (id, kind, opts) => {
      const e = { taskId: id, kind, detail: opts?.detail ?? {}, at: Date.now() };
      log.push(e);
      recorded.push(e);
    },
    listTaskEvents: (id) => log.filter((e) => (e.taskId ?? e.id) === id || !(e.taskId ?? e.id)),
    needsSatisfied: () => true,
    forceRedo: new Set(),
    treeChangedSinceOf: () => true,
    log: () => {},
  };
  return { deps, tasks, log, deleted, recorded, built: [{ taskId: ID, change: "demo-change", card: { taskId: ID } }] };
}

const ID = "bl-demo-change--1.2";

test("连续 3 次 interrupted：退回退避、不删行不重派，且事件不重复", () => {
  const now = Date.now();
  const { deps, built, deleted, recorded } = makeDeps({
    events: [settled("interrupted", now - 60_000), settled("interrupted", now - 30_000), settled("interrupted", now)],
  });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.retryBackoff, [ID]);
  assert.deepEqual(out.reclaimed, []);
  assert.deepEqual(deleted, [], "退避期间不得 deleteTask");
  assert.equal(recorded.filter((e) => e.kind === "task.retry_backoff").length, 1);
  const again = reclaimAndRegister(built, deps);
  assert.deepEqual(again.retryBackoff, [ID]);
  assert.equal(recorded.filter((e) => e.kind === "task.retry_backoff").length, 1, "同一退避连续拍只记一条");
});

test("退避已过：允许回收并把 interruptedStreak 带进新行；non-interrupted settle 会清零", () => {
  const now = Date.now();
  const old = now - INTERRUPTED_BACKOFF_BASE_MS - 5_000;
  const { deps, built, deleted, recorded } = makeDeps({
    events: [settled("interrupted", old - 1000), settled("interrupted", old - 500), settled("interrupted", old)],
  });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.reclaimed, [ID]);
  assert.deepEqual(deleted, [ID]);
  const budget = recorded.find((e) => e.kind === "task.retry_budget");
  assert.ok(budget, "必须把重试预算带过 delete 边界");
  assert.equal(budget.detail.interruptedStreak, 3);
  assert.equal(budget.detail.lastInterruptedAt, old);

  const fresh = makeDeps({
    events: [settled("interrupted", now - 3000), settled("ok", now - 2000), settled("interrupted", now - 1000)],
  });
  const out2 = reclaimAndRegister(fresh.built, fresh.deps);
  assert.deepEqual(out2.reclaimed, [ID], "只有 1 次连续中断，不该退避");
  const budget2 = fresh.recorded.find((e) => e.kind === "task.retry_budget");
  assert.equal(budget2.detail.interruptedStreak, 1);
});