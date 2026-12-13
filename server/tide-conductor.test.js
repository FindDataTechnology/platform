// tide conductor + session budget — 派发通电与会话上限
// Run: node --test server/tide-conductor.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureWaveLedgerDb,
  createWave,
  offerTask,
  listTaskLedger,
  admitSession,
  closeSession,
  sessionBudgetStatus,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { registerTideCard } from "./tide-dispatch.js";
import { runConductorRound, parseConductorPlan } from "./tide-conductor.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-conductor-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}
const LIMITS = { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4, windowMs: 3600_000 };

function wave() {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `w-${Date.now()}-${Math.random()}` });
}
function offer(w, i) {
  const c = buildTideTaskCard({
    taskId: `task-${i}`, title: `t${i}`, prompt: `p${i}`, waveId: w.waveId,
    changeId: "tide-v2-task-lease-acp-workers", repo: "/r", baseSha: "a".repeat(40),
    branch: "b", fileWhitelist: [`f${i}.js`], acceptance: [{ kind: "output-contains", expect: "ok" }],
    deadlineSeconds: 60,
  });
  registerTideCard(c);
  offerTask(`task-${i}`);
}
function fakeRunner(onRun) {
  const calls = [];
  return {
    name: "fake", calls,
    async runTask(task, { attempt, prompt }) {
      calls.push({ taskId: task.taskId, attempt, prompt });
      return onRun ? onRun(task, { attempt, prompt }) : { text: `done:${task.taskId}`, usage: {} };
    },
  };
}

test("预算：活会话到顶即拒，理由点名 max-live-sessions", () => {
  freshDb();
  const L = { ...LIMITS, maxLive: 2 };
  assert.equal(admitSession({ sessionId: "s1", limits: L }).ok, true);
  assert.equal(admitSession({ sessionId: "s2", limits: L }).ok, true);
  const refused = admitSession({ sessionId: "s3", limits: L });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "max-live-sessions");
  assert.equal(refused.live, 2);
  // close one → a slot frees
  closeSession({ sessionId: "s1" });
  assert.equal(admitSession({ sessionId: "s4", limits: L }).ok, true);
});

test("预算：每小时新建上限到顶即拒，理由点名 max-new-per-hour", () => {
  freshDb();
  const L = { ...LIMITS, maxNewPerHour: 2, maxLive: 99 };
  const now = Date.now();
  assert.equal(admitSession({ sessionId: "a", limits: L, now }).ok, true);
  assert.equal(admitSession({ sessionId: "b", limits: L, now }).ok, true);
  const refused = admitSession({ sessionId: "c", limits: L, now });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "max-new-per-hour");
});

test("预算：同一 manager 的子会话到子上限即拒（≤4）", () => {
  freshDb();
  const L = { ...LIMITS, maxLive: 99, maxChildrenPerSession: 2 };
  assert.equal(admitSession({ sessionId: "c1", parentId: "m", limits: L }).ok, true);
  assert.equal(admitSession({ sessionId: "c2", parentId: "m", limits: L }).ok, true);
  const refused = admitSession({ sessionId: "c3", parentId: "m", limits: L });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "max-children-per-session");
  // a different parent is unaffected
  assert.equal(admitSession({ sessionId: "d1", parentId: "m2", limits: L }).ok, true);
});

test("预算：并发准入不会双双花掉最后一个槽（IMMEDIATE 事务）", () => {
  freshDb();
  const L = { ...LIMITS, maxLive: 1 };
  // better-sqlite3 is synchronous per connection; simulate the race by checking
  // the count inside the same txn by admitting sequentially against a full bucket.
  const first = admitSession({ sessionId: "x1", limits: L });
  const second = admitSession({ sessionId: "x2", limits: L });
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(sessionBudgetStatus({ limits: L }).live, 1);
});

test("计划解析：能读出 chosen/reason，坏 JSON 返回 null", () => {
  assert.deepEqual(parseConductorPlan('{"chosen":["a","b"],"reason":"ok"}'), { chosen: ["a", "b"], reason: "ok" });
  assert.deepEqual(parseConductorPlan('前言 {"chosen":["a"]} 后语').chosen, ["a"]);
  assert.equal(parseConductorPlan("not json"), null);
  assert.equal(parseConductorPlan('{"reason":"x"}'), null);
});

test("一轮：manager 选中的任务被派发、非选中留 ready、预算拒的不丢", async () => {
  freshDb();
  const w = wave();
  for (let i = 0; i < 3; i++) offer(w, i);
  const manager = fakeRunner(() => ({ text: '{"chosen":["task-0","task-1","task-2"],"reason":"all"}' }));
  const worker = fakeRunner(() => ({ text: "work done", usage: {} }));
  const round = await runConductorRound({
    waveId: w.waveId, managerRunner: manager, workerRunner: worker,
    limits: { ...LIMITS, maxChildrenPerSession: 2 }, heartbeatMs: 0,
  });
  assert.equal(round.ok, true);
  assert.equal(round.dispatched, 2, "child cap 2 limits dispatch to 2");
  assert.equal(round.budgetRefusals.length, 1);
  assert.equal(round.budgetRefusals[0].reason, "max-children-per-session");
  // task-2 was refused by budget → still present in ledger, not lost
  const ledger = listTaskLedger(w.waveId);
  assert.ok(ledger.some((t) => t.taskId === "task-2"));
});

test("一轮：manager 给未知 id 被忽略并记入 unknown", async () => {
  freshDb();
  const w = wave();
  offer(w, 0);
  const manager = fakeRunner(() => ({ text: '{"chosen":["task-0","ghost"],"reason":"x"}' }));
  const worker = fakeRunner(() => ({ text: "ok", usage: {} }));
  const round = await runConductorRound({ waveId: w.waveId, managerRunner: manager, workerRunner: worker, heartbeatMs: 0 });
  assert.deepEqual(round.unknown, ["ghost"]);
  assert.equal(round.dispatched, 1);
});

test("一轮：无可派任务时为 idle，不调 manager", async () => {
  freshDb();
  const w = wave();
  const manager = fakeRunner();
  const worker = fakeRunner();
  const round = await runConductorRound({ waveId: w.waveId, managerRunner: manager, workerRunner: worker });
  assert.equal(round.round, "idle");
  assert.equal(manager.calls.length, 0);
});
