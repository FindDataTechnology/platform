// tide-pool —— 工作池排面 + 槽位算数的红绿对照（openspec: add-tide-work-pool-ordering）
//
// 每条都在挡一种「池读数骗人」的形态：
//   ① 直接拿台账序当池序（台账按 priority DESC 排，会把 queued 的高优卡顶到 running 前面）
//   ② 同毫秒并发建的卡按输入顺序漂 —— 同一本台账两次读给出两种排面
//   ③ blocked 被算成「占槽」—— 卡死的卡扣住本该给 ready 的额度
//   ④ 超满波次算出负数槽位、无波次直接抛
//   ⑤ 只测纯函数不测台账：真 sqlite 里真建波次/真建卡/真起步，读面拿到的是真行
//
// Run: node --test lib/tide-pool.test.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  offerTask,
  claimTask,
  startTask,
  listTaskLedger,
} from "./wave-ledger.js";
import {
  POOL_RANK,
  POOL_STATES,
  poolCeiling,
  reservedSlots,
  rankPoolRows,
  splitPoolRows,
  poolSlots,
  poolFaceView,
} from "./tide-pool.js";

// ── fixtures ────────────────────────────────────────────────────────────────

function row(taskId, status, priority = 0, createdAt = 1000, card = {}) {
  return { taskId, status, priority, createdAt, card, kind: "implement", changeId: `ch-${taskId}` };
}

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-pool-"));
  const file = path.join(dir, "fleets.db");
  configureWaveLedgerDb(file);
  return file;
}

function mkTask(waveId, taskId, { priority = 0, card = {} } = {}) {
  return createTask({
    taskId,
    waveId,
    changeId: `ch-${taskId}`,
    repo: "/repo/paas-tide", // absolute-ok: 测试夹具，该字段只被记录不被解析
    baseSha: "d7105db17",
    branch: "drive/add-tide-work-",
    fileWhitelist: ["lib/tide-pool.js"],
    acceptance: ["node --test lib/tide-pool.test.js"],
    priority,
    card,
  });
}

// ── ① 台账序 ≠ 池序（判据必须在真实形状上触发）────────────────────────────

test("① 状态序压过台账优先级序：running 低优卡排在 queued 高优卡之前", () => {
  const ledgerShaped = [
    row("queued-high", "queued", 9, 1000),
    row("running-low", "running", 0, 2000),
  ];
  // 台账原序（priority DESC）会让 queued-high 排第一；池序必须先报在跑的。
  const ranked = rankPoolRows(ledgerShaped).map((t) => t.taskId);
  assert.deepEqual(ranked, ["running-low", "queued-high"]);
  assert.notDeepEqual(
    ranked,
    [...ledgerShaped].sort((a, b) => b.priority - a.priority).map((t) => t.taskId),
    "池序与台账序相同则本判据在真实形状上触发不了",
  );
});

test("①' 五种池态按 running > leased > offered > ready > queued 全序", () => {
  const all = [
    row("q", "queued", 99),
    row("r", "ready", 99),
    row("o", "offered", 0),
    row("l", "leased", 0),
    row("run", "running", 0),
  ];
  assert.deepEqual(rankPoolRows(all).map((t) => t.taskId), ["run", "l", "o", "r", "q"]);
  assert.deepEqual([...POOL_STATES], ["running", "leased", "offered", "ready", "queued"]);
  assert.equal(POOL_RANK.queued > POOL_RANK.running, true);
});

// ── ② 同态内的次序必须确定 ────────────────────────────────────────────────

test("② 同状态内 priority DESC → createdAt ASC，且任务号做最后决胜", () => {
  const tasks = [
    row("b", "ready", 1, 2000),
    row("a", "ready", 5, 3000),
    row("z", "ready", 5, 3000), // 同优先级同毫秒：只剩 taskId 能决胜
    row("c", "ready", 5, 1000),
  ];
  assert.deepEqual(rankPoolRows(tasks).map((t) => t.taskId), ["c", "a", "z", "b"]);
});

test("②' 输入顺序不影响排面：倒序/打乱给同一结果", () => {
  const tasks = [
    row("t1", "offered", 3, 1000),
    row("t2", "offered", 3, 1000),
    row("t3", "running", 0, 5000),
    row("t4", "queued", 7, 10),
  ];
  const a = rankPoolRows(tasks).map((t) => t.taskId);
  const b = rankPoolRows([...tasks].reverse()).map((t) => t.taskId);
  const c = rankPoolRows([tasks[2], tasks[0], tasks[3], tasks[1]]).map((t) => t.taskId);
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
  assert.deepEqual(a, ["t3", "t1", "t2", "t4"]);
});

// ── ③ blocked 不是池工作，也不占池槽 ──────────────────────────────────────

test("③ blocked 不进 rows：单列并在报告里可点名", () => {
  const tasks = [row("run", "running"), row("stuck", "blocked", 9), row("q", "queued")];
  const { rows, blocked } = splitPoolRows(tasks);
  assert.deepEqual(rows.map((t) => t.taskId), ["run", "q"]);
  assert.deepEqual(blocked.map((t) => t.taskId), ["stuck"]);
});

test("③' blocked 不消耗 ceiling：卡死一张卡不该让 ready 少一个槽", () => {
  const wave = { capacity: 2, wipLimit: 2 };
  const tasks = [row("run", "running"), row("stuck", "blocked"), row("stuck2", "blocked")];
  const slots = poolSlots(wave, tasks);
  assert.equal(slots.active, 1, "blocked 不计入 active");
  assert.equal(slots.freeToPool, 1, "ceiling 2 − active 1，而不是 2 − 3 地板 0");
  assert.equal(slots.reserved, 1);
  assert.equal(slots.freeToOffer, 1, "capacity 2 − reserved 1");
});

// ── ④ 槽位算数的边界 ──────────────────────────────────────────────────────

test("④ ceiling 取 wipLimit，缺省回退 capacity×2，无波次为 0", () => {
  assert.equal(poolCeiling({ capacity: 3, wipLimit: 5 }), 5);
  assert.equal(poolCeiling({ capacity: 3 }), 6);
  assert.equal(poolCeiling({ capacity: 3, wipLimit: null }), 6);
  assert.equal(poolCeiling(null), 0);
  assert.deepEqual(poolSlots(null, []), { ceiling: 0, reserved: 0, active: 0, freeToPool: 0, freeToOffer: 0 });
});

test("④' 超满波次槽位地板 0，不出负数；reserved 只认 running/leased", () => {
  const wave = { capacity: 1, wipLimit: 2 };
  const tasks = [
    row("r1", "running"),
    row("r2", "running"),
    row("l1", "leased"),
    row("o1", "offered"),
  ];
  const slots = poolSlots(wave, tasks);
  assert.equal(slots.reserved, 3);
  assert.equal(slots.active, 4);
  assert.equal(slots.freeToPool, 0);
  assert.equal(slots.freeToOffer, 0);
  assert.equal(reservedSlots([row("o", "offered"), row("q", "queued")]), 0);
});

test("④'' 真台账三态计数：queued/offered 不算 reserved", () => {
  freshDb();
  const kinds = ["queued", "offered", "leased", "running", "blocked", "done"];
  assert.equal(reservedSlots(kinds.map((s) => row(s, s))), 2);
});

// ── ⑤ 真 sqlite 读面：真波次 + 真建卡 + 真起步 ─────────────────────────────

test("⑤ 真台账上 pool 读面：在跑卡排在更高优的排队卡之前，槽位与波次一致", async () => {
  const file = freshDb();
  const wave = createWave({ capacity: 1, wipMultiplier: 2, customId: `wave-pool-${Date.now()}` });
  mkTask(wave.waveId, "task-queued-high", { priority: 9 });
  mkTask(wave.waveId, "task-running-low", { priority: 0, card: { source: { tide: { role: "implementer" } } } });
  mkTask(wave.waveId, "task-blocked", { priority: 5 });

  assert.equal(offerTask("task-running-low").ok, true);
  assert.equal(claimTask("task-running-low", { agent: "w1" }).ok, true);
  assert.equal(startTask("task-running-low", { agent: "w1" }).ok, true);
  assert.equal(offerTask("task-queued-high").ok, true);
  assert.equal(offerTask("task-blocked").ok, true);
  assert.equal(claimTask("task-blocked", { agent: "w2" }).ok, true);
  assert.equal(startTask("task-blocked", { agent: "w2" }).ok, true);
  // 真卡死：settle(reason=blocked) 是 running → blocked 的唯一生产者路径。
  const { settleTask } = await import("./wave-ledger.js");
  assert.equal(settleTask("task-blocked", { agent: "w2", reason: "blocked" }).ok, true);

  const ledgerIds = listTaskLedger(wave.waveId).map((t) => t.taskId);
  assert.deepEqual(ledgerIds, ["task-queued-high", "task-blocked", "task-running-low"], "台账原序：priority DESC");

  const { readPoolFace } = await import("./tide-pool.js");
  const face = await readPoolFace({ waveId: wave.waveId, dbPath: file });
  assert.equal(face.rows[0].taskId, "task-running-low", "在跑的卡必须先报");
  assert.deepEqual(face.rows.map((r) => r.taskId), ["task-running-low", "task-queued-high"]);

  const view = poolFaceView(face);
  assert.equal(view.rows[0].role, "implementer", "role 从 card.source.tide 读出");
  assert.equal(view.blocked.length, 1, "真 blocked 行进 blocked 面");
  assert.equal(view.blocked[0].taskId, "task-blocked");
  assert.equal(view.slots.ceiling, 2, "wipLimit = capacity × wipMultiplier");
  assert.equal(view.slots.reserved, 1);
  assert.equal(view.slots.active, 2, "blocked 不占 active");
  assert.equal(view.slots.freeToPool, 0);
  assert.equal(view.slots.freeToOffer, 0);
});

test("⑤' 无波次时读面返回空池零槽，不抛", async () => {
  const file = freshDb();
  const { readPoolFace } = await import("./tide-pool.js");
  const face = await readPoolFace({ dbPath: file });
  assert.equal(face.wave, null);
  assert.deepEqual(face.rows, []);
  assert.deepEqual(face.blocked, []);
  assert.deepEqual(face.slots, { ceiling: 0, reserved: 0, active: 0, freeToPool: 0, freeToOffer: 0 });
  assert.equal(poolFaceView(face).wave, null);
});
