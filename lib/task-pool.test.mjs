// ── tide-task-pool test: card→task batching + queue + slot runner ─────────────
//
// Run: node --test lib/task-pool.test.mjs
//
// Covers:
//   ① Card pool projection: only dispatchable cards enter (blocks blocked/needs-pending)
//   ② Batching rules by role: implement 1-3 (same change, needs-adjacent), review/verify 1-5 (cross-change), fix-ci ≤10, steward/merge 1
//   ③ Task queue: FIFO + priority, promote/pause/pin/reprioritize/drain
//   ④ Slot runner: event-driven fill, task end → immediate refill, start failure → requeue, pool empty observable
//   ⑤ Integration: createTaskPoolFromLedger with real task shapes

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BATCH_RULES,
  parseBatchRules,
  getBatchRules,
  roleFamilyOf,
  isDispatchable,
  projectCardPool,
  buildTasksFromPool,
  batchCardsByRule,
  createTaskFromBatch,
  TaskQueue,
  SlotRunner,
  createTaskPoolFromLedger,
  validateBatchRules,
  readPoolPolicy,
  validatePoolPolicyUpdate,
} from "./task-pool.mjs";

// ── fixtures ────────────────────────────────────────────────────────────────────

function mkTask(overrides = {}) {
  return {
    taskId: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    waveId: "wave-2026-12-14-01",
    changeId: "ch-123",
    repo: "/repo/paas-tide",
    baseSha: "abc123",
    branch: "drive/test",
    fileWhitelist: ["lib/x.js"],
    acceptance: [{ id: "test", target: "node --test lib/x.test.mjs" }],
    deliverable: "required",
    kind: "implement",
    needs: [],
    status: "queued",
    attempt: 0,
    priority: 0,
    card: { source: { tide: { role: "implementer" } } },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function mkReviewTask(overrides = {}) {
  return mkTask({ kind: "review", card: { source: { tide: { role: "reviewer" } } }, ...overrides });
}

function mkVerifyTask(overrides = {}) {
  return mkTask({ kind: "verify", card: { source: { tide: { role: "verifier" } } }, ...overrides });
}

function mkMergeTask(overrides = {}) {
  return mkTask({ kind: "merge", card: { source: { tide: { role: "steward" } } }, ...overrides });
}

function mkFixCiTask(overrides = {}) {
  return mkTask({ changeId: "fix-ci-123", acceptance: [{ id: "ci", target: "CI green" }], ...overrides });
}

// ── ① Card pool projection ────────────────────────────────────────────────────

test("① projectCardPool: only queued/ready/offered/running enter; blocked excluded", () => {
  const tasks = [
    mkTask({ taskId: "t1", status: "queued" }),
    mkTask({ taskId: "t2", status: "ready" }),
    mkTask({ taskId: "t3", status: "offered" }),
    mkTask({ taskId: "t4", status: "running" }),
    mkTask({ taskId: "t5", status: "blocked" }),
    mkTask({ taskId: "t6", status: "done" }),
    mkTask({ taskId: "t7", status: "failed" }),
    mkTask({ taskId: "t8", status: "cancelled" }),
  ];
  const pool = projectCardPool(tasks);
  assert.deepEqual(pool.map(t => t.taskId).sort(), ["t1", "t2", "t3", "t4"]);
});

test("①' projectCardPool: needs-pending cards excluded when needsStatus supplied", () => {
  const tasks = [
    mkTask({ taskId: "t1", needs: ["dep1"] }),
    mkTask({ taskId: "t2", needs: ["dep2"] }),
  ];
  const pool = projectCardPool(tasks, { needsStatus: { dep1: "done", dep2: "running" } });
  assert.deepEqual(pool.map(t => t.taskId), ["t1"]); // only dep1 satisfied
});

test("①''' projectCardPool: needs gating fires on real ledger rows (JSON string needs)", () => {
  // task_ledger.needs is TEXT holding a JSON array string — not an in-memory array.
  const tasks = [
    mkTask({ taskId: "ledger-blocked", needs: '["dep-a"]' }),
    mkTask({ taskId: "ledger-ready", needs: '["dep-b"]' }),
    mkTask({ taskId: "ledger-none", needs: "[]" }),
    mkTask({ taskId: "ledger-legacy", needs: "dep-c|dep-d" }),
  ];
  const pool = projectCardPool(tasks, {
    needsStatus: { "dep-b": "done", "dep-c": "done", "dep-d": "done" },
  });
  assert.deepEqual(pool.map(t => t.taskId), ["ledger-ready", "ledger-none", "ledger-legacy"]);
});

test("①'''' projectCardPool: real-ledger needs string with no status map blocks the card", () => {
  const pool = projectCardPool([mkTask({ taskId: "x", needs: '["dep"]' })]);
  assert.deepEqual(pool, []);
});

test("①'''''' isDispatchable: needs-未满足卡不派发（负例自证，卡池投影的 offer-time 防御）", () => {
  // needs-未满足的卡在任何路径下都不进可派投影（②、⑦ 的负例都依赖这一判据）
  assert.equal(isDispatchable(mkTask({ needs: ["dep"], status: "queued" })), false);
  assert.equal(isDispatchable(mkTask({ needs: '["dep"]', status: "ready" })), false);
  assert.equal(isDispatchable(mkTask({ needs: "dep|other", status: "offered" })), false);
  // 无 needs 且活跃态 → 可派
  assert.equal(isDispatchable(mkTask({ needs: [], status: "queued" })), true);
  // blocked / 非活跃态 → 不可派
  assert.equal(isDispatchable(mkTask({ needs: [], status: "blocked" })), false);
  assert.equal(isDispatchable(mkTask({ needs: [], status: "done" })), false);
  assert.equal(isDispatchable(null), false);
});

test("①'' projectCardPool: roleFamily attached to each card", () => {
  const tasks = [
    mkTask({ taskId: "impl", kind: "implement" }),
    mkReviewTask({ taskId: "rev", kind: "review" }),
    mkVerifyTask({ taskId: "ver", kind: "verify" }),
    mkMergeTask({ taskId: "mer", kind: "merge" }),
    mkFixCiTask({ taskId: "fix", kind: "implement" }),
  ];
  const pool = projectCardPool(tasks);
  const byId = Object.fromEntries(pool.map(t => [t.taskId, t.roleFamily]));
  assert.equal(byId.impl, "implement");
  assert.equal(byId.rev, "review");
  assert.equal(byId.ver, "verify");
  assert.equal(byId.mer, "merge");
  assert.equal(byId.fix, "fix-ci");
});

// ── ② Batching rules ────────────────────────────────────────────────────────────

test("② DEFAULT_BATCH_RULES has correct structure for all role families", () => {
  const rules = DEFAULT_BATCH_RULES;
  assert.equal(rules.implement.maxCards, 3);
  assert.equal(rules.implement.sameChange, true);
  assert.equal(rules.implement.needsAdjacent, true);
  assert.equal(rules.review.maxCards, 5);
  assert.equal(rules.review.crossChange, true);
  assert.equal(rules.verify.maxCards, 5);
  assert.equal(rules.verify.crossChange, true);
  assert.equal(rules["fix-ci"].maxCards, 10);
  assert.equal(rules["fix-ci"].sameWorkflow, true);
  assert.equal(rules.steward.maxCards, 1);
  assert.equal(rules.merge.maxCards, 1);
});

test("②' parseBatchRules: env JSON merges with defaults", () => {
  const custom = JSON.stringify({ implement: { maxCards: 2 }, review: { maxCards: 3 } });
  const rules = parseBatchRules(custom);
  assert.equal(rules.implement.maxCards, 2);
  assert.equal(rules.implement.sameChange, true); // default preserved
  assert.equal(rules.review.maxCards, 3);
  assert.equal(rules.verify.maxCards, 5); // default preserved
});

test("②'' parseBatchRules: invalid JSON returns defaults", () => {
  const rules = parseBatchRules("not json");
  assert.deepEqual(rules, DEFAULT_BATCH_RULES);
});

test("②''' roleFamilyOf: maps kinds correctly", () => {
  assert.equal(roleFamilyOf(mkTask({ kind: "implement" })), "implement");
  assert.equal(roleFamilyOf(mkTask({ kind: "review" })), "review");
  assert.equal(roleFamilyOf(mkTask({ kind: "verify" })), "verify");
  assert.equal(roleFamilyOf(mkTask({ kind: "merge" })), "merge");
  assert.equal(roleFamilyOf(mkFixCiTask()), "fix-ci");
  assert.equal(roleFamilyOf(mkTask({ card: { source: { tide: { role: "steward" } } } })), "steward");
});

// ── ③ buildTasksFromPool ────────────────────────────────────────────────────────

test("③ implement: batches 1-3 cards, same change, needs-adjacent", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "t1", changeId: "ch-1", needs: [], createdAt: now, priority: 0 }),
    mkTask({ taskId: "t2", changeId: "ch-1", needs: ["t1"], createdAt: now + 1, priority: 0 }), // needs t1
    mkTask({ taskId: "t3", changeId: "ch-1", needs: ["t2"], createdAt: now + 2, priority: 0 }), // needs t2
    mkTask({ taskId: "t4", changeId: "ch-1", needs: [], createdAt: now + 3, priority: 0 }), // separate
  ];
  const pool = projectCardPool(cards, { needsStatus: { t1: "done", t2: "done" } });
  const tasks = buildTasksFromPool(pool);

  // t1,t2,t3 are adjacent (t2 needs t1, t3 needs t2) → can batch up to 3
  // t4 is separate
  assert.ok(tasks.length >= 1 && tasks.length <= 2);
  const allCardIds = tasks.flatMap(t => t.cardIds);
  assert.deepEqual(allCardIds.sort(), ["t1", "t2", "t3", "t4"]);
});

test("③ needs 链 3 卡应合成一个任务（transitive adjacency，非仅与队首相邻）", () => {
  const now = Date.now();
  // taskId 刻意不含尾部数字，排除 extractTaskNumber 的序号兜底，只考 needs 传递性
  const cards = [
    mkTask({ taskId: "chain-a", changeId: "ch-chain", needs: [], createdAt: now }),
    mkTask({ taskId: "chain-b", changeId: "ch-chain", needs: ["chain-a"], createdAt: now + 1 }),
    mkTask({ taskId: "chain-c", changeId: "ch-chain", needs: ["chain-b"], createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: { "chain-a": "done", "chain-b": "done" } });
  assert.equal(pool.length, 3);
  const tasks = buildTasksFromPool(pool);
  // 现行实现按 batch.some(m => areNeedsAdjacent(m, candidate)) 检查批内所有卡，支持传递相邻
  assert.equal(tasks.length, 1);
  assert.deepEqual(tasks[0].cardIds.slice().sort(), ["chain-a", "chain-b", "chain-c"]);
});

test("③'' needs 链（真台账 needs 为 JSON 字符串）仍合成一个任务", () => {
  const now = Date.now();
  // taskId 不含尾部数字，排除序号兜底，只考 needs 解析 + 传递相邻
  const cards = [
    mkTask({ taskId: "chain-a", changeId: "ch-chain", needs: "[]", createdAt: now }),
    mkTask({ taskId: "chain-b", changeId: "ch-chain", needs: '["chain-a"]', createdAt: now + 1 }),
    mkTask({ taskId: "chain-c", changeId: "ch-chain", needs: '["chain-b"]', createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: { "chain-a": "done", "chain-b": "done" } });
  assert.equal(pool.length, 3);
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 1);
  assert.deepEqual(tasks[0].cardIds.slice().sort(), ["chain-a", "chain-b", "chain-c"]);
});

test("③' review: cross-change batching up to 5", () => {
  const now = Date.now();
  const cards = [
    mkReviewTask({ taskId: "r1", changeId: "ch-1", createdAt: now }),
    mkReviewTask({ taskId: "r2", changeId: "ch-2", createdAt: now + 1 }),
    mkReviewTask({ taskId: "r3", changeId: "ch-3", createdAt: now + 2 }),
    mkReviewTask({ taskId: "r4", changeId: "ch-4", createdAt: now + 3 }),
    mkReviewTask({ taskId: "r5", changeId: "ch-5", createdAt: now + 4 }),
    mkReviewTask({ taskId: "r6", changeId: "ch-6", createdAt: now + 5 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);

  // Should batch into 2 tasks: 5 + 1 (max 5 per task)
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].cardIds.length, 5);
  assert.equal(tasks[1].cardIds.length, 1);
  assert.ok(tasks[0].cardIds.some(id => id.startsWith("r1")));
  assert.ok(tasks[0].cardIds.some(id => id.startsWith("r5")));
});

test("③'' verify: same as review (cross-change, up to 5)", () => {
  const now = Date.now();
  const cards = [
    mkVerifyTask({ taskId: "v1", changeId: "ch-1", createdAt: now }),
    mkVerifyTask({ taskId: "v2", changeId: "ch-2", createdAt: now + 1 }),
    mkVerifyTask({ taskId: "v3", changeId: "ch-3", createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].cardIds.length, 3);
});

test("③''' fix-ci: same workflow, up to 10", () => {
  const now = Date.now();
  const cards = Array.from({ length: 12 }, (_, i) =>
    mkFixCiTask({ taskId: `fix-${i}`, changeId: "fix-ci-same", createdAt: now + i })
  );
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  // 12 cards, max 10 per task → 2 tasks (10 + 2)
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].cardIds.length, 10);
  assert.equal(tasks[1].cardIds.length, 2);
});

test("③'''' steward/merge: 1 card per task, no cross-change", () => {
  const now = Date.now();
  const cards = [
    mkMergeTask({ taskId: "m1", changeId: "ch-1", createdAt: now }),
    mkMergeTask({ taskId: "m2", changeId: "ch-1", createdAt: now + 1 }),
    mkMergeTask({ taskId: "m3", changeId: "ch-2", createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 3);
  for (const t of tasks) assert.equal(t.cardIds.length, 1);
});

test("③''''' tasks sorted by priority DESC, createdAt ASC, taskId ASC", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "low-pri-late", priority: 0, createdAt: now + 100 }),
    mkTask({ taskId: "high-pri-late", priority: 10, createdAt: now + 100 }),
    mkTask({ taskId: "high-pri-early", priority: 10, createdAt: now }),
    mkTask({ taskId: "mid-pri", priority: 5, createdAt: now + 50 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  // Each card becomes its own task (different changeIds or no adjacency)
  const ids = tasks.map(t => t.cardIds[0]);
  assert.deepEqual(ids, ["high-pri-early", "high-pri-late", "mid-pri", "low-pri-late"]);
});

// ── ④ TaskQueue ────────────────────────────────────────────────────────────────

function mkQueueTask(overrides = {}) {
  return {
    taskId: `qt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    cards: [],
    cardIds: [],
    roleFamily: "implement",
    changeId: "ch-1",
    priority: 0,
    createdAt: Date.now(),
    status: "queued",
    canStart: true,
    ...overrides,
  };
}

test("④ TaskQueue: FIFO order by default", () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);

  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q1");
  assert.equal(first.index, 0);
});

test("④' TaskQueue: priority overrides FIFO", () => {
  const t1 = mkQueueTask({ taskId: "low", priority: 0, createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "high", priority: 10, createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "high");
});

test("④'' TaskQueue: promote moves task to front", () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);

  queue.promote("q3");
  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q3");
});

test("④''' TaskQueue: pauseChange prevents tasks from that change starting", () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  queue.pauseChange("ch-1");
  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q2"); // ch-1 paused, ch-2 starts

  queue.resumeChange("ch-1");
  const firstAfterResume = queue.nextStartable();
  assert.equal(firstAfterResume.task.taskId, "q1");
});

test("④ pause/drain covers every change in a cross-change batch", () => {
  const now = Date.now();
  const cards = [
    mkReviewTask({ taskId: "r1", changeId: "ch-1", createdAt: now }),
    mkReviewTask({ taskId: "r2", changeId: "ch-2", createdAt: now + 1 }),
  ];
  const [task] = buildTasksFromPool(projectCardPool(cards));
  assert.deepEqual(task.cardIds, ["r1", "r2"]); // 批化把两张不同 change 的卡放进同一任务

  const queue = new TaskQueue([task]);
  queue.pauseChange("ch-2"); // 暂停的对象不是 task.changeId(=ch-1)，而是批内第二张卡
  assert.equal(queue.nextStartable(), null, "pause 必须挡住含该 change 卡的跨 change 任务");

  queue.resumeChange("ch-2");
  assert.equal(queue.nextStartable().task.taskId, task.taskId);

  queue.drainChange("ch-2");
  assert.equal(queue.all().length, 0, "drain 必须收回含该 change 卡的跨 change 任务");
});

test("④'''' TaskQueue: pin assigns task to specific slot", () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  queue.pin("q2", 2);
  // Slot 1 should get q1 (q2 pinned to slot 2)
  const forSlot1 = queue.nextStartable({ slotId: 1 });
  assert.equal(forSlot1.task.taskId, "q1");

  // Slot 2 should get q2
  const forSlot2 = queue.nextStartable({ slotId: 2 });
  assert.equal(forSlot2.task.taskId, "q2");
});

test("④''''' TaskQueue: reprioritize re-sorts queue", () => {
  const t1 = mkQueueTask({ taskId: "q1", priority: 0, createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", priority: 5, createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  assert.equal(queue.nextStartable().task.taskId, "q2"); // high priority first

  queue.reprioritize("q1", 10);
  assert.equal(queue.nextStartable().task.taskId, "q1"); // now q1 is highest
});

test("④'''''' TaskQueue: remove takes task out of queue", () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  queue.remove("q1");
  assert.equal(queue.all().length, 1);
  assert.equal(queue.all()[0].taskId, "q2");
});

test("④''''''' TaskQueue: drainChange removes all tasks for a change", () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-1", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", changeId: "ch-2", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);

  queue.drainChange("ch-1");
  assert.equal(queue.all().length, 1);
  assert.equal(queue.all()[0].taskId, "q3");
});

// ── ⑤ SlotRunner ────────────────────────────────────────────────────────────────

test("⑤ SlotRunner: fills free slots from queue on creation", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 2);
  assert.equal(runner.freeCount, 0);
  const statuses = runner.getAllSlotsStatus();
  const running = statuses.filter(s => s.status === "running" || s.status === "starting");
  assert.equal(running.length, 2);
});

test("⑤' SlotRunner: task end → immediate refill (same tick)", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree(); // q1 starts
  assert.equal(runner.busyCount, 1);

  await runner.onTaskComplete(1, { success: true }); // q1 ends, q2 should start immediately
  assert.equal(runner.busyCount, 1);
  const slot = runner.getSlotStatus(1);
  assert.equal(slot.taskId, "q2");
});

test("⑤'' SlotRunner: task start failure → task requeued, slot refilled", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree(); // q1 starts
  await runner.onTaskStartFailed(1, { reason: "launch failed" }); // q1 fails to start

  // q1 should be back in queue (canStart = true)
  const slot = runner.getSlotStatus(1);
  assert.equal(slot.taskId, "q2"); // q2 should now be running
  // 启动失败回收（spec「事件驱动的槽位回填」）：q1 不得丢，必须回到队列
  assert.deepEqual(queue.all().map(t => t.taskId), ["q1"]);
  assert.equal(queue.all()[0].canStart, true);

  await runner.onTaskComplete(1, { success: true }); // q2 ends → q1 retried
  assert.equal(runner.getSlotStatus(1).taskId, "q1");
});

test("⑤''''''' SlotRunner: onTaskStart throw → task requeued (not lost), error propagates", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const queue = new TaskQueue([t1]);
  const runner = new SlotRunner({
    slots: 1,
    queue,
    onTaskStart: async () => { throw new Error("launch boom"); },
  });

  await assert.rejects(() => runner.fillAllFree(), /launch boom/);
  assert.equal(runner.freeCount, 1); // slot reverted to free
  assert.deepEqual(queue.all().map(t => t.taskId), ["q1"]);
  assert.equal(queue.all()[0].canStart, true);
});

test("⑤''' SlotRunner: pool empty → observable event, slots stay free", async () => {
  const queue = new TaskQueue([]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 0);
  assert.equal(runner.freeCount, 2);

  const events = runner.getEvents();
  const emptyEvents = events.filter(e => e.kind === "pool_empty");
  assert.ok(emptyEvents.length >= 1);
});

test("⑤'''' SlotRunner: new task enqueued → fills free slot", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const queue = new TaskQueue([t1]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree(); // q1 starts in slot 1, slot 2 free
  assert.equal(runner.freeCount, 1);

  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  await runner.onTaskEnqueued(t2); // should fill slot 2

  assert.equal(runner.busyCount, 2);
  assert.equal(runner.freeCount, 0);
});

test("⑤''''' SlotRunner: pauseChange respected during refill", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree(); // both start
  assert.equal(runner.busyCount, 2);

  // Simulate: slot 1 task ends, but ch-1 is now paused
  queue.pauseChange("ch-1");
  await runner.onTaskComplete(1, { success: true });

  // Slot 1 should stay free (q1 paused), slot 2 still has q2
  assert.equal(runner.busyCount, 1);
  assert.equal(runner.freeCount, 1);
  assert.equal(runner.getSlotStatus(1).status, "free");
});

test("⑤'''''' SlotRunner: pin respected on refill", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  queue.pin("q2", 1); // pin q2 to slot 1

  await runner.fillAllFree();
  // Slot 1 should get q2 (pinned), slot 2 gets q1
  assert.equal(runner.getSlotStatus(1).taskId, "q2");
  assert.equal(runner.getSlotStatus(2).taskId, "q1");
});

// spec「事件驱动的槽位回填」：调控事件（resume/promote）也必须是回填触发源，
// 不能只靠任务结束事件——否则恢复一个被暂停的 change 后它要等到别的任务结束才启动。
test("⑤控 SlotRunner: 调控事件（resume）→ onQueueReordered 立即回填空闲槽", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  queue.pauseChange("ch-1");
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree(); // 只有 q2 启动；另一槽因 ch-1 暂停保持空闲
  assert.equal(runner.busyCount, 1);
  assert.equal(runner.freeCount, 1);

  queue.resumeChange("ch-1"); // 主动调控：恢复 change
  await runner.onQueueReordered(); // 调控事件必须触发回填

  assert.equal(runner.busyCount, 2);
  const running = runner.getAllSlotsStatus().filter(s => s.task).map(s => s.task.taskId).sort();
  assert.deepEqual(running, ["q1", "q2"]);
  assert.ok(runner.getEvents().some(e => e.kind === "queue_reordered"));
});

// spec 场景「池喂满」：≥18 个可启动任务 × 18 空闲槽位 → 全部启动，且无零可派卡任务
test("⑤''''''' spec 池喂满: 18 tasks x 18 slots all start, each carries ≥1 dispatchable card", async () => {
  // 18 个 change 各 1 张 ready implement 卡（implement 同 change 才批，1 卡/任务 → 恰好 18 任务）
  const ledger = Array.from({ length: 18 }, (_, i) =>
    mkTask({ taskId: `sat-${i + 1}`, changeId: `ch-sat-${i + 1}`, createdAt: 1000 + i })
  );
  const { cardPool, queue, runner } = await createTaskPoolFromLedger(ledger, { slots: 18 });
  assert.equal(cardPool.length, 18);
  assert.equal(queue.all().length, 18, "18 张可派卡应恰好批成 18 个任务");

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 18);
  assert.equal(runner.freeCount, 0);
  assert.equal(queue.all().length, 0);

  // 台账（此处以启动事件/槽位状态为代理）中不存在零可派卡任务：每个已启动任务携 ≥1 张真可派卡
  const dispatchableIds = new Set(cardPool.map(c => c.taskId));
  assert.equal(runner.getEvents().filter(e => e.kind === "task_started").length, 18);
  for (const s of runner.getAllSlotsStatus()) {
    assert.ok(["running", "starting"].includes(s.status), `slot ${s.slotId} 应已启动`);
    assert.ok(Array.isArray(s.task.cards) && s.task.cards.length >= 1, `slot ${s.slotId} 任务必须携卡`);
    for (const card of s.task.cards) {
      assert.ok(dispatchableIds.has(card.taskId), `卡 ${card.taskId} 必须在可派投影里`);
    }
  }

  // 结束即回填：池已空 → 槽位变空闲且产生 pool_empty 可观测事件（不许静默）
  await runner.onTaskComplete(1, { success: true });
  assert.equal(runner.busyCount, 17);
  assert.equal(runner.freeCount, 1);
  assert.ok(runner.getEvents().some(e => e.kind === "pool_empty" && e.slotId === 1));
});

// ── ⑥ Integration: createTaskPoolFromLedger ────────────────────────────────────

test("⑥ createTaskPoolFromLedger: end-to-end with real task shapes", async () => {
  const now = Date.now();
  const ledgerTasks = [
    mkTask({ taskId: "impl-1", kind: "implement", changeId: "ch-1", needs: [], status: "queued", priority: 5, createdAt: now }),
    mkTask({ taskId: "impl-2", kind: "implement", changeId: "ch-1", needs: ["impl-1"], status: "queued", priority: 5, createdAt: now + 1 }),
    mkReviewTask({ taskId: "rev-1", changeId: "ch-2", status: "ready", priority: 3, createdAt: now + 2 }),
    mkReviewTask({ taskId: "rev-2", changeId: "ch-3", status: "ready", priority: 3, createdAt: now + 3 }),
    mkTask({ taskId: "blocked-1", kind: "implement", changeId: "ch-4", status: "blocked", createdAt: now + 4 }), // should not enter pool
    mkTask({ taskId: "needs-pending", kind: "implement", changeId: "ch-5", needs: ["missing"], status: "queued", createdAt: now + 5 }), // needs not satisfied
  ];

  const { cardPool, queue, runner } = await createTaskPoolFromLedger(ledgerTasks, {
    needsStatus: { "impl-1": "done" }, // only impl-1 satisfied
    slots: 3,
  });

  // Card pool: impl-1, impl-2 (needs satisfied), rev-1, rev-2
  // blocked-1 excluded, needs-pending excluded (missing not done)
  assert.equal(cardPool.length, 4);
  const poolIds = cardPool.map(c => c.taskId).sort();
  assert.deepEqual(poolIds, ["impl-1", "impl-2", "rev-1", "rev-2"]);

  // Tasks built: impl-1+impl-2 batched (adjacent, same change), rev-1+rev-2 batched (cross-change)
  assert.equal(queue.all().length, 2);
  const task1 = queue.all()[0];
  const task2 = queue.all()[1];
  const allCardIds = [...task1.cardIds, ...task2.cardIds].sort();
  assert.deepEqual(allCardIds, ["impl-1", "impl-2", "rev-1", "rev-2"]);

  // Runner fills slots
  await runner.fillAllFree();
  assert.equal(runner.busyCount, 2); // 2 tasks, 3 slots
  assert.equal(runner.freeCount, 1);
});

test("⑥' createTaskPoolFromLedger: paused changes excluded from queue", async () => {
  const now = Date.now();
  const ledgerTasks = [
    mkTask({ taskId: "t1", changeId: "ch-1", status: "queued", createdAt: now }),
    mkTask({ taskId: "t2", changeId: "ch-2", status: "queued", createdAt: now + 1 }),
  ];

  const { queue, runner } = await createTaskPoolFromLedger(ledgerTasks, {
    pausedChanges: new Set(["ch-1"]),
    slots: 2,
  });

  assert.equal(queue.all().length, 1); // paused change produces no task
  assert.equal(queue.all()[0].changeId, "ch-2");

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 1); // only ch-2 starts
  assert.equal(runner.getSlotStatus(1).task.changeId, "ch-2");
});

test("⑥'' createTaskPoolFromLedger: batchRules from env", async () => {
  const now = Date.now();
  const ledgerTasks = [
    mkReviewTask({ taskId: "r1", changeId: "ch-1", createdAt: now }),
    mkReviewTask({ taskId: "r2", changeId: "ch-2", createdAt: now + 1 }),
    mkReviewTask({ taskId: "r3", changeId: "ch-3", createdAt: now + 2 }),
  ];

  // Override maxCards to 2 via env
  const { queue } = await createTaskPoolFromLedger(ledgerTasks, {
    batchRules: { ...DEFAULT_BATCH_RULES, review: { ...DEFAULT_BATCH_RULES.review, maxCards: 2 } },
    slots: 3,
  });

  // 3 review cards, max 2 per task → 2 tasks
  assert.equal(queue.all().length, 2);
  const sizes = queue.all().map(t => t.cardIds.length).sort();
  assert.deepEqual(sizes, [1, 2]);
});

// ── ⑦ Negative scenarios (spec load-bearing) ──────────────────────────────────

test("⑦ needs-blocked change produces zero tasks (负例自证)", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "t1", changeId: "ch-blocked", needs: ["missing-dep"], status: "queued", createdAt: now }),
    mkTask({ taskId: "t2", changeId: "ch-blocked", needs: ["missing-dep"], status: "queued", createdAt: now + 1 }),
  ];
  // needsStatus missing "missing-dep" → both blocked
  const pool = projectCardPool(cards, { needsStatus: {} });
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 0);
});

test("⑦''' real-ledger needs string: needs-blocked change produces zero tasks (负例自证)", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "l1", changeId: "ch-ledger-blocked", needs: '["missing-dep"]', status: "queued", createdAt: now }),
    mkTask({ taskId: "l2", changeId: "ch-ledger-blocked", needs: "missing-dep", status: "queued", createdAt: now + 1 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: {} });
  assert.equal(pool.length, 0);
  assert.equal(buildTasksFromPool(pool).length, 0);
});

test("⑦' pause change → no tasks from that change enter runner", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-paused", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-active", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  queue.pauseChange("ch-paused");
  await runner.fillAllFree();

  assert.equal(runner.busyCount, 1);
  assert.equal(runner.getSlotStatus(1).task.changeId, "ch-active");
});

test("⑦'' zero-dispatchable-cards task never starts (slot empty event)", async () => {
  const queue = new TaskQueue([]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree();
  const events = runner.getEvents();
  const emptyEvents = events.filter(e => e.kind === "pool_empty");
  assert.ok(emptyEvents.length >= 1);
});

// ── ⑧ Configurability: new role family via config only ────────────────────────

test("⑧ new role family only needs config, no code change", () => {
  const customRules = {
    ...DEFAULT_BATCH_RULES,
    "custom-role": { minCards: 1, maxCards: 4, sameChange: false, needsAdjacent: false, crossChange: true },
  };
  const rules = parseBatchRules(JSON.stringify(customRules));
  assert.equal(rules["custom-role"].maxCards, 4);
  assert.equal(rules["custom-role"].crossChange, true);
});

// ── ⑨ Batch building preserves card identity & gate independence ──────────────

test("⑨ each card in batch retains its own gate path (cards not merged)", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "t1", changeId: "ch-1", acceptance: [{ id: "a1" }], createdAt: now }),
    mkTask({ taskId: "t2", changeId: "ch-1", needs: ["t1"], acceptance: [{ id: "a2" }], createdAt: now + 1 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: { t1: "done" } });
  const tasks = buildTasksFromPool(pool);

  assert.equal(tasks.length, 1);
  const batch = tasks[0];
  assert.equal(batch.cardIds.length, 2);
  // Cards are separate objects with their own acceptance
  const card1 = batch.cards.find(c => c.taskId === "t1");
  const card2 = batch.cards.find(c => c.taskId === "t2");
  assert.deepEqual(card1.acceptance, [{ id: "a1" }]);
  assert.deepEqual(card2.acceptance, [{ id: "a2" }]);
});

// ── ⑩ TaskQueue: promoted + pinned + paused interaction ───────────────────────

test("⑩ promote overrides pause for other changes but not own", () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  queue.pauseChange("ch-1");
  queue.promote("q1"); // promote paused task

  // Promoted task still paused → next is q2
  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q2");

  queue.resumeChange("ch-1");
  const firstAfter = queue.nextStartable();
  assert.equal(firstAfter.task.taskId, "q1");
});

test("⑩' pin to slot + pause other change: pinned task starts in its slot", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  queue.pin("q1", 2); // q1 to slot 2
  queue.pauseChange("ch-2"); // pause q2

  await runner.fillAllFree();

  // Slot 1: free (q2 paused)
  // Slot 2: q1 (pinned)
  assert.equal(runner.getSlotStatus(1).status, "free");
  assert.equal(runner.getSlotStatus(2).taskId, "q1");
});

// ── ⑪ validateBatchRules: deadlock rejection (spec 负例) ──────────────────────

test("⑪ validateBatchRules: implement maxCards>1 without sameChange+needsAdjacent rejected", () => {
  // implement 批上限>1 但允许跨 change 或不需要 needs 相邻 → 死锁
  const bad = validateBatchRules({
    ...DEFAULT_BATCH_RULES,
    implement: { ...DEFAULT_BATCH_RULES.implement, maxCards: 3, sameChange: false },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "implement_needs_boundary");

  const bad2 = validateBatchRules({
    ...DEFAULT_BATCH_RULES,
    implement: { ...DEFAULT_BATCH_RULES.implement, maxCards: 2, needsAdjacent: false },
  });
  assert.equal(bad2.ok, false);
  assert.equal(bad2.code, "implement_needs_boundary");
});

test("⑪' validateBatchRules: maxCards>10 rejected", () => {
  const bad = validateBatchRules({
    ...DEFAULT_BATCH_RULES,
    review: { ...DEFAULT_BATCH_RULES.review, maxCards: 11 },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "cards_cap_exceeded");
});

test("⑪'' validateBatchRules: minCards>maxCards rejected", () => {
  const bad = validateBatchRules({
    ...DEFAULT_BATCH_RULES,
    review: { ...DEFAULT_BATCH_RULES.review, minCards: 5, maxCards: 3 },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "min_exceeds_max");
});

test("⑪''' validateBatchRules: valid rules pass", () => {
  const good = validateBatchRules(DEFAULT_BATCH_RULES);
  assert.equal(good.ok, true);
  assert.equal(good.batchRules.implement.maxCards, 3);
});

test("⑪'''' validateBatchRules: non-integer cards rejected", () => {
  const bad = validateBatchRules({
    ...DEFAULT_BATCH_RULES,
    review: { ...DEFAULT_BATCH_RULES.review, maxCards: 2.5 },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "cards_count_invalid");
});

// ── ⑫ Config-plane: readPoolPolicy + validatePoolPolicyUpdate ─────────────────

test("⑫ readPoolPolicy: missing file → honest defaults (spec 缺配置即默认)", () => {
  const { batchRules, slots, source } = readPoolPolicy({ file: "/nonexistent/path.json" });
  assert.equal(source, "default");
  assert.equal(batchRules.implement.maxCards, 3);
  assert.equal(slots.count, 10);
  assert.equal(slots.maxConcurrent, 10);
});

test("⑫' validatePoolPolicyUpdate: role update merges onto current rules", () => {
  const v = validatePoolPolicyUpdate({
    role: "review",
    rule: { maxCards: 3 },
    file: "/nonexistent/path.json",
  });
  assert.equal(v.ok, true);
  assert.equal(v.batchRules.review.maxCards, 3);
  assert.equal(v.batchRules.review.crossChange, true); // default preserved
});

test("⑫'' validatePoolPolicyUpdate: no role+no slots → rejected", () => {
  const v = validatePoolPolicyUpdate({ file: "/nonexistent/path.json" });
  assert.equal(v.ok, false);
  assert.equal(v.code, "update_required");
});

test("⑫''' validatePoolPolicyUpdate: implement maxCards>1 with sameChange:false → rejected", () => {
  const v = validatePoolPolicyUpdate({
    role: "implement",
    rule: { maxCards: 3, sameChange: false },
    file: "/nonexistent/path.json",
  });
  assert.equal(v.ok, false);
  assert.equal(v.code, "implement_needs_boundary");
});

// ── ⑬ Mixed role families in one batch (cross-family isolation) ─────────────

test("⑬ mixed role families: implement and review cards do not cross-batch", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "impl-1", changeId: "ch-1", createdAt: now }),
    mkReviewTask({ taskId: "rev-1", changeId: "ch-2", createdAt: now + 1 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  // Each role family gets its own batch — never mixed
  assert.equal(tasks.length, 2);
  const implTask = tasks.find(t => t.roleFamily === "implement");
  const revTask = tasks.find(t => t.roleFamily === "review");
  assert.ok(implTask, "implement task must exist");
  assert.ok(revTask, "review task must exist");
  assert.equal(implTask.cardIds.length, 1);
  assert.equal(revTask.cardIds.length, 1);
});

// ── ⑭ All-blocked ledger → zero tasks (empty pool guard) ────────────────────

test("⑭ all-blocked ledger produces zero tasks (empty pool)", () => {
  const now = Date.now();
  const cards = [
    mkTask({ taskId: "t1", status: "blocked", changeId: "ch-1", createdAt: now }),
    mkTask({ taskId: "t2", status: "done", changeId: "ch-2", createdAt: now + 1 }),
    mkTask({ taskId: "t3", status: "cancelled", changeId: "ch-3", createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards);
  assert.equal(pool.length, 0);
  assert.equal(buildTasksFromPool(pool).length, 0);
});

// ── ⑮ SlotRunner: slots=0 is a no-op (not a crash) ────────────────────────────

test("⑮ SlotRunner: zero slots → no tasks start, task stays in queue", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const queue = new TaskQueue([t1]);
  const runner = new SlotRunner({ slots: 0, queue });

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 0);
  assert.equal(runner.freeCount, 0);
  assert.equal(queue.all().length, 1, "task stays in queue when no slots exist");
});
