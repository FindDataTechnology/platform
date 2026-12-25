// tide-ci-pending-skip-blind 1.1 判据：
//   ciWait + lane 树有未提交交付 → 不 skip、事件带 delivery_uncollected。
//   ciWait + 无未提交交付 → 仍 skip（负例）。
//   有交付时走正常 reclaim 路径（deleteTask + register + offer）。
import test from "node:test";
import assert from "node:assert/strict";
const {
  reclaimAndRegister,
  hasUncollectedDelivery,
} = await import("./tide-run-backlog.mjs");

const CHANGE = "demo-change";
const IMPL = "bl-demo-change--1.1";

// ── hasUncollectedDelivery 纯函数 ──────────────────────────────────────────
test("hasUncollectedDelivery：有未提交的白名单内文件 → true", () => {
  assert.equal(
    hasUncollectedDelivery({
      dirty: ["scripts/foo.mjs", "docs/bar.md"],
      whitelist: ["scripts/foo.mjs"],
      changeId: CHANGE,
    }),
    true,
  );
});

test("hasUncollectedDelivery：无脏文件 → false（负例）", () => {
  assert.equal(
    hasUncollectedDelivery({ dirty: [], whitelist: ["scripts/foo.mjs"], changeId: CHANGE }),
    false,
  );
});

test("hasUncollectedDelivery：脏文件不在白名单 → false（负例）", () => {
  assert.equal(
    hasUncollectedDelivery({
      dirty: ["scripts/other.mjs"],
      whitelist: ["scripts/foo.mjs"],
      changeId: CHANGE,
    }),
    false,
  );
});

test("hasUncollectedDelivery：change 自身目录内的文件（tasks.md 等）也算交付面", () => {
  assert.equal(
    hasUncollectedDelivery({
      dirty: [`openspec/changes/${CHANGE}/tasks.md`],
      whitelist: [],
      changeId: CHANGE,
    }),
    true,
  );
});

test("hasUncollectedDelivery：dirty 条目为对象 {file} 形态也支持", () => {
  assert.equal(
    hasUncollectedDelivery({
      dirty: [{ file: "scripts/foo.mjs", status: " M" }],
      whitelist: ["scripts/foo.mjs"],
      changeId: CHANGE,
    }),
    true,
  );
});

test("hasUncollectedDelivery：非数组 dirty/whitelist → fail-open false", () => {
  assert.equal(hasUncollectedDelivery({ dirty: null, whitelist: ["x"] }), false);
  assert.equal(hasUncollectedDelivery({ dirty: ["x"], whitelist: null }), false);
});

// ── reclaimAndRegister 接线 ─────────────────────────────────────────────────

function makeDeps({ existingStatus = "ready", uncollected = false } = {}) {
  const tasks = new Map([[IMPL, { taskId: IMPL, status: existingStatus }]]);
  const events = [];
  const deleted = [];
  const registered = [];
  const offered = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: (id) => { tasks.delete(id); deleted.push(id); return { ok: true }; },
    registerTideCard: (card) => { const id = card?.taskId ?? card; registered.push(id); tasks.set(id, { taskId: id, status: "ready" }); },
    offerTask: (id) => { offered.push(id); return { ok: true }; },
    recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    needsSatisfied: () => true,
    forceRedo: new Set(),
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => true,
    hasUncollectedDelivery: () => uncollected,
    log: () => {},
  };
  const built = [{ taskId: IMPL, change: CHANGE, card: { taskId: IMPL } }];
  return { deps, built, tasks, events, deleted, registered, offered };
}

// ── 正例：ciWait + 未收编交付 → 不 skip ──────────────────────────────────
test("ciWait + 未收编交付 → 不 skip、走正常 reclaim、事件 delivery_uncollected", () => {
  const { deps, built, deleted, registered, events } = makeDeps({ uncollected: true });
  const out = reclaimAndRegister(built, deps);
  assert.equal((out.skipCiPending ?? []).length, 0, "不应 skip_ci_pending");
  assert.deepEqual(deleted, [IMPL], "应 deleteTask 走 reclaim");
  assert.deepEqual(registered, [IMPL], "应重注册");
  const ev = events.find((e) => e.kind === "task.delivery_uncollected");
  assert.ok(ev, "必须有 task.delivery_uncollected 事件");
  assert.equal(ev.detail.reason, "ci_pending_with_uncollected_delivery");
  assert.equal(ev.detail.change, CHANGE);
});

// ── 负例：ciWait + 无未收编交付 → 仍 skip ────────────────────────────────
test("ciWait + 无未收编交付 → 仍 skip_ci_pending、负例", () => {
  const { deps, built, deleted, registered, events } = makeDeps({ uncollected: false });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.skipCiPending, [IMPL], "应 skip_ci_pending");
  assert.deepEqual(deleted, [], "不应 deleteTask");
  assert.deepEqual(registered, [], "不应重注册");
  assert.ok(!events.some((e) => e.kind === "task.delivery_uncollected"), "不应有 delivery_uncollected 事件");
  assert.ok(events.some((e) => e.kind === "task.skip_ci_pending"), "应有 task.skip_ci_pending 事件");
});

// ── 回归：非 ciWait 卡不受影响 ─────────────────────────────────────────────
test("非 ciWait 卡（无 ciOnlyPendingOf）→ 照旧 reclaim，不受 hasUncollectedDelivery 影响", () => {
  const tasks = new Map([[IMPL, { taskId: IMPL, status: "ready" }]]);
  const deleted = [];
  const registered = [];
  const events = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: (id) => { tasks.delete(id); deleted.push(id); return { ok: true }; },
    registerTideCard: (card) => { const id = card?.taskId ?? card; registered.push(id); },
    offerTask: () => ({ ok: true }),
    recordEvent: (id, kind) => events.push({ id, kind }),
    needsSatisfied: () => true,
    forceRedo: new Set(),
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => false,
    hasUncollectedDelivery: () => true, // 有交付，但不是 ciWait，不影响
    log: () => {},
  };
  const built = [{ taskId: IMPL, change: CHANGE, card: { taskId: IMPL } }];
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.reclaimed, [IMPL], "非 ciWait 卡应走 reclaim");
  assert.deepEqual(deleted, [IMPL]);
});

// ── 回归：--force-redo 绕过 ciWait（含有交付） ───────────────────────────
test("--force-redo + done 卡 + 有交付 → force_redo（forced 优先）", () => {
  const tasks = new Map([[IMPL, { taskId: IMPL, status: "done" }]]);
  const deleted = [];
  const registered = [];
  const events = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: (id) => { tasks.delete(id); deleted.push(id); return { ok: true }; },
    registerTideCard: (card) => { const id = card?.taskId ?? card; registered.push(id); },
    offerTask: () => ({ ok: true }),
    recordEvent: (id, kind) => events.push({ id, kind }),
    needsSatisfied: () => true,
    forceRedo: new Set([IMPL]),
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => true,
    hasUncollectedDelivery: () => true,
    log: () => {},
  };
  const built = [{ taskId: IMPL, change: CHANGE, card: { taskId: IMPL } }];
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.forced, [IMPL]);
  assert.deepEqual(deleted, [IMPL], "force_redo 也删行重注册");
  assert.deepEqual(registered, [IMPL]);
});

test("skip_ci_pending 事件按卡去重：连续等待同一状态只记一条，状态变化再记", () => {
  const tasks = new Map([[IMPL, { taskId: IMPL, status: "ready" }]]);
  const events = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: () => ({ ok: true }),
    registerTideCard: () => {},
    offerTask: () => {},
    recordEvent: (id, kind, opts) => events.push({ taskId: id, kind, detail: opts?.detail }),
    listTaskEvents: (id) => events.filter((e) => e.taskId === id),
    needsSatisfied: () => true,
    forceRedo: new Set(),
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => true,
    hasUncollectedDelivery: () => false,
    log: () => {},
  };
  const built = [{ taskId: IMPL, change: CHANGE, card: { taskId: IMPL } }];
  reclaimAndRegister(built, deps);
  reclaimAndRegister(built, deps);
  assert.equal(events.filter((e) => e.kind === "task.skip_ci_pending").length, 1, "连续两次 skip 只记一条事件");
  tasks.get(IMPL).status = "blocked";
  reclaimAndRegister(built, deps);
  assert.equal(events.filter((e) => e.kind === "task.skip_ci_pending").length, 2, "卡状态变化后允许再记一条");
});

// ── 回归：无 hasUncollectedDelivery 依赖 → fail-open 照旧 skip ─────────────
test("无 hasUncollectedDelivery 依赖 → fail-open 照旧 skip_ci_pending", () => {
  const tasks = new Map([[IMPL, { taskId: IMPL, status: "ready" }]]);
  const deleted = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: (id) => { tasks.delete(id); deleted.push(id); return { ok: true }; },
    registerTideCard: () => {},
    offerTask: () => {},
    recordEvent: () => {},
    needsSatisfied: () => true,
    forceRedo: new Set(),
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => true,
    // hasUncollectedDelivery 未提供
    log: () => {},
  };
  const built = [{ taskId: IMPL, change: CHANGE, card: { taskId: IMPL } }];
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.skipCiPending, [IMPL], "无探测时 fail-open 照旧 skip");
  assert.deepEqual(deleted, []);
});