// tide conductor loop — 自转驱动器
// Run: node --test server/tide-conductor-loop.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureWaveLedgerDb, createWave, offerTask, listTaskLedger, listTaskEvents,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { registerTideCard } from "./tide-dispatch.js";
import { startConductorLoop, startConductorLoopFromEnv } from "./tide-conductor-loop.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-loop-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}
function waveWithTasks(n, prefix = "task") {
  const w = createWave({ capacity: 3, wipMultiplier: 2, customId: `w-${Date.now()}-${Math.random()}` });
  for (let i = 0; i < n; i++) {
    const c = buildTideTaskCard({
      taskId: `${prefix}-${i}`, title: `t${i}`, prompt: `p${i}`, waveId: w.waveId,
      changeId: "c", repo: "/r", baseSha: "a".repeat(40), branch: "b",
      fileWhitelist: [`f${i}.js`], acceptance: [{ kind: "output-contains", expect: "ok" }], deadlineSeconds: 60,
    });
    registerTideCard(c);
    offerTask(`${prefix}-${i}`);
  }
  return w;
}
function fakePair(onManager = null, idPattern = /task-\d+/g) {
  const manager = { name: "mgr", async runTask(_t, { prompt }) {
    if (onManager) return onManager(prompt);
    // choose every offered task id present in the prompt
    const ids = [...String(prompt).matchAll(idPattern)].map((m) => m[0]);
    return { text: JSON.stringify({ chosen: [...new Set(ids)], reason: "all" }) };
  } };
  const worker = { name: "wrk", async runTask(t) { return { text: `done:${t.taskId}`, usage: {} }; } };
  return { managerRunner: manager, workerRunner: worker };
}

test("loop.tick：驱动一个 open 波次，任务被派发、台账停在 ready（done 只由 gate 产生）", async () => {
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
      workerRunner: { name: "w", async runTask() { return { text: "ok", usage: {} }; } },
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

// ── 4.3: boot 入口 —— 显式 includeWave 白名单，非白名单 wave 不动 ────────────
test("4.3 boot：TIDE_CONDUCTOR_LOOP=1 + 白名单，只驱动白名单 wave", async () => {
  freshDb();
  const driven = waveWithTasks(1, "alpha");    // whitelisted
  const untouched = waveWithTasks(1, "beta");  // NOT whitelisted
  const started = startConductorLoopFromEnv({
    env: { TIDE_CONDUCTOR_LOOP: "1", TIDE_CONDUCTOR_WAVES: ` ${driven.waveId} , other-wave ` },
    runners: () => fakePair(null, /alpha-\d+/g),
    log: { warn() {} },
    start: false,
    limits: { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4, windowMs: 3600_000 },
  });
  assert.ok(started.loop, "whitelisted boot must produce a loop");
  assert.deepEqual(started.waves, [driven.waveId, "other-wave"]);

  const out = await started.loop.tick();
  assert.equal(out.length, 1, "only the whitelisted wave is read");
  assert.equal(out[0].waveId, driven.waveId);
  assert.equal(out[0].dispatched, 1);

  // Whitelisted wave: really dispatched (claim event) and settled to ready.
  assert.deepEqual(listTaskLedger(driven.waveId).map((t) => t.status), ["ready"]);
  assert.ok(
    listTaskEvents("alpha-0").some((e) => e.kind === "task.claimed"),
    "the driven task carries a real claim (dispatch) event",
  );

  // Non-whitelisted wave: untouched — still offered, never claimed.
  assert.deepEqual(listTaskLedger(untouched.waveId).map((t) => t.status), ["offered"]);
  assert.equal(listTaskEvents("beta-0").filter((e) => e.kind === "task.claimed").length, 0);
});

test("4.3 boot：未开 TIDE_CONDUCTOR_LOOP 不启动（默认关闭）", () => {
  const off = startConductorLoopFromEnv({ env: {}, start: false });
  assert.equal(off.loop, null);
  assert.match(off.reason, /disabled/);
});

test("4.3 boot：开了开关但没有白名单 → 拒绝启动并点名变量", () => {
  assert.throws(
    () => startConductorLoopFromEnv({ env: { TIDE_CONDUCTOR_LOOP: "1" }, start: false }),
    /TIDE_CONDUCTOR_WAVES_REQUIRED/,
  );
});
