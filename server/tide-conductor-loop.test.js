// tide conductor loop — 自转驱动器
// Run: node --test server/tide-conductor-loop.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureWaveLedgerDb, createWave, offerTask, listTaskLedger,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { registerTideCard } from "./tide-dispatch.js";
import { startConductorLoop } from "./tide-conductor-loop.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-loop-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}
function waveWithTasks(n) {
  const w = createWave({ capacity: 3, wipMultiplier: 2, customId: `w-${Date.now()}-${Math.random()}` });
  for (let i = 0; i < n; i++) {
    const c = buildTideTaskCard({
      taskId: `task-${i}`, title: `t${i}`, prompt: `p${i}`, waveId: w.waveId,
      changeId: "c", repo: "/r", baseSha: "a".repeat(40), branch: "b",
      fileWhitelist: [`f${i}.js`], acceptance: [{ kind: "output-contains", expect: "ok" }], deadlineSeconds: 60,
    });
    registerTideCard(c);
    offerTask(`task-${i}`);
  }
  return w;
}
function fakePair(onManager = null) {
  const manager = { name: "mgr", async runTask(_t, { prompt }) {
    if (onManager) return onManager(prompt);
    // choose every offered task id present in the prompt
    const ids = [...String(prompt).matchAll(/task-\d+/g)].map((m) => m[0]);
    return { text: JSON.stringify({ chosen: [...new Set(ids)], reason: "all" }) };
  } };
  const worker = { name: "wrk", async runTask(t) { return { text: `done:${t.taskId}`, usage: {} }; } };
  return { managerRunner: manager, workerRunner: worker };
}

test("loop.tick：驱动一个 open 波次，任务被派发、台账转 done", async () => {
  freshDb();
  const w = waveWithTasks(2);
  const loop = startConductorLoop({
    runners: () => fakePair(),
    limits: { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4, windowMs: 3600_000 },
  });
  const out = await loop.tick();
  assert.equal(out.length, 1);
  assert.equal(out[0].dispatched, 2);
  // A normal worker return lands 'ready' (done is gate-only, wire-tide-gate 2.1).
  assert.deepEqual(listTaskLedger(w.waveId).map((t) => t.status), ["ready", "ready"]);
});

test("loop：in-flight 期间的第二次 tick 被跳过，不双派", async () => {
  freshDb();
  waveWithTasks(1);
  let release;
  const gate = new Promise((r) => (release = r));
  const loop = startConductorLoop({
    runners: () => ({
      managerRunner: { name: "m", async runTask() { await gate; return { text: '{"chosen":["task-0"],"reason":"x"}' }; } },
      workerRunner: { name: "w", async runTask(t) { return { text: "ok", usage: {} }; } },
    }),
    limits: { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4, windowMs: 3600_000 },
  });
  const first = loop.tick();
  const second = await loop.tick(); // must short-circuit
  assert.deepEqual(second, [{ skipped: "previous round in flight" }]);
  release();
  const firstOut = await first;
  assert.equal(firstOut[0].dispatched, 1);
});

test("loop：runner 构造抛错被记录为该波次 error，不中断", async () => {
  freshDb();
  const w = waveWithTasks(1);
  const loop = startConductorLoop({
    runners: () => { throw new Error("no adapter"); },
  });
  const out = await loop.tick();
  assert.equal(out.length, 1);
  assert.match(out[0].error, /no adapter/);
  // task untouched
  assert.equal(listTaskLedger(w.waveId)[0].status, "offered");
});

test("loop：includeWave 过滤掉不驱动的波次", async () => {
  freshDb();
  const w = waveWithTasks(1);
  const loop = startConductorLoop({
    runners: () => fakePair(),
    includeWave: () => false,
    limits: { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4, windowMs: 3600_000 },
  });
  const out = await loop.tick();
  assert.equal(out.length, 0);
  assert.equal(listTaskLedger(w.waveId)[0].status, "offered");
});

test("loop.start/stop 用注入 timer，不在测试里真起定时器", () => {
  freshDb();
  let scheduled = null, cleared = null;
  const loop = startConductorLoop({
    runners: () => fakePair(),
    setIntervalFn: (fn, ms) => { scheduled = { fn, ms }; return 123; },
    clearIntervalFn: (h) => { cleared = h; },
    intervalMs: 5000,
  });
  loop.start();
  assert.equal(scheduled.ms, 5000);
  loop.start(); // idempotent — does not reschedule
  assert.equal(typeof scheduled.fn, "function");
  loop.stop();
  assert.equal(cleared, 123);
});

test("loop：无 open 波次时 tick 返回空", async () => {
  freshDb();
  const loop = startConductorLoop({ runners: () => fakePair() });
  assert.deepEqual(await loop.tick(), []);
});
