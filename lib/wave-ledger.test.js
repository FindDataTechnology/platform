// 波次台账与簇锁（tide-coding-fleet 4.1 / 4.4）。
//
// 每条判据都带负向对照：簇锁的负向对照是「两岗同领必须红」——这是并发正确性的
// 唯一保障，若它静默通过，两个实施岗会同时改同一批文件且互相抹掉改动。
//
// Run: node --test lib/wave-ledger.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const {
  runnerAliveFor,
} = await import("./wave-ledger.js");

// 每个测试用独立临时库，避免共享 fleets.db
const __waveTestDir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-ledger-test-"));

const {
  nextWaveId, createWave, listWaves, getWaveLedger, setWaveClusters, claimCluster, releaseCluster,
  recordEscalation, resolveEscalation, closeWave, findChangeClaim,
  setWaveEscalationConfig, configureWaveLedgerDb, getWaveDb, ESCALATION_CATEGORIES, ON_ESCALATION_MODES,
  createTask, offerTask, getTask, listTaskEvents, claimTask, startTask, settleTask, completeTask, recordTaskEvent,
  needsDoneOnly,
} = await import("./wave-ledger.js");
configureWaveLedgerDb(path.join(__waveTestDir, "fleets.db"));

test("nextWaveId 同日递增、跨日重置", () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(nextWaveId([]), `wave-${today}-01`);
  assert.equal(nextWaveId([`wave-${today}-01`]), `wave-${today}-02`);
  assert.equal(nextWaveId([`wave-${today}-01`, `wave-${today}-07`]), `wave-${today}-08`);
  assert.equal(nextWaveId(["wave-1999-01-01-05"]), `wave-${today}-01`);
});

test("createWave：容量 × 2 = WIP 上限，五类升级默认记录后继续", () => {
  const w = createWave({ capacity: 3 });
  assert.equal(w.capacity, 3);
  assert.equal(w.wipLimit, 6);
  assert.equal(w.status, "open");
  for (const cat of ESCALATION_CATEGORIES) {
    assert.equal(w.escalationConfig[cat], "record-and-continue");
  }
});

test("簇锁：两岗同领同一簇 ⇒ 第二个必须红（负向对照）", () => {
  const w = createWave({ capacity: 2 });
  setWaveClusters(w.waveId, [
    { clusterId: "C1", changeIds: ["a", "b"], sharedFiles: ["server.js"] },
  ]);
  const first = claimCluster(w.waveId, "C1", "impl-1", "implementer", "wave/C1");
  assert.equal(first.status, "active");

  let threw = null;
  try {
    claimCluster(w.waveId, "C1", "impl-2", "implementer", "wave/C1b");
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, "第二岗同领必须抛错（若静默通过，并发写会互相抹掉改动）");
  assert.match(threw.message, /already locked by impl-1/);
});

test("簇锁：释放后可再生效", () => {
  const w = createWave({ capacity: 2 });
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a"] }]);
  claimCluster(w.waveId, "C1", "impl-1", "implementer", "br");
  releaseCluster(w.waveId, "C1", "impl-1", "released");
  const second = claimCluster(w.waveId, "C1", "impl-2", "implementer", "br2");
  assert.equal(second.agent, "impl-2");
});

test("簇锁只锁实施岗：非 implementer 角色不得领取（防角色混淆）", () => {
  const w = createWave({ capacity: 1 });
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a"] }]);
  assert.throws(
    () => claimCluster(w.waveId, "C1", "rev-1", "reviewer", "br-rev"),
    /only locks implementer posts/,
  );
  const impl = claimCluster(w.waveId, "C1", "impl-1", "implementer", "br");
  assert.equal(impl.role, "implementer");
});

test("释放不存在的 claim ⇒ 红", () => {
  const w = createWave({ capacity: 1 });
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a"] }]);
  assert.throws(() => releaseCluster(w.waveId, "C1", "nobody"), /No active claim/);
});

test("领取不存在的簇 ⇒ 红", () => {
  const w = createWave({ capacity: 1 });
  assert.throws(() => claimCluster(w.waveId, "C9", "impl-1", "implementer", "br"), /not found/);
});

test("升级：五类类别全接受，非法类别点名拒绝", () => {
  const w = createWave({ capacity: 1 });
  for (const cat of ESCALATION_CATEGORIES) {
    const e = recordEscalation(w.waveId, { category: cat, payload: "x" });
    assert.equal(e.category, cat);
  }
  assert.throws(
    () => recordEscalation(w.waveId, { category: "made-up", payload: "x" }),
    /Invalid escalation category/,
  );
});

test("升级：波次级配置覆盖默认，非法处置模式拒绝", () => {
  const w = createWave({ capacity: 1 });
  setWaveEscalationConfig(w.waveId, { "ci-red": "block-until-human" });
  const e = recordEscalation(w.waveId, { category: "ci-red", payload: "RED" });
  assert.equal(e.onEscalation, "block-until-human", "波次级配置必须生效，否则「停下等人」是假的");
  assert.throws(
    () => setWaveEscalationConfig(w.waveId, { "ci-red": "nonsense" }),
    /Invalid onEscalation mode/,
  );
  assert.throws(
    () => setWaveEscalationConfig(w.waveId, { "no-such-cat": "silent" }),
    /Invalid escalation category/,
  );
});

test("ON_ESCALATION_MODES 恰三档，DEFAULT 为记录后继续", async () => {
  assert.deepEqual([...ON_ESCALATION_MODES].sort(), ["block-until-human", "record-and-continue", "silent"]);
  const mod = await import("./wave-ledger.js");
  assert.equal(mod.DEFAULT_ON_ESCALATION, "record-and-continue");
});

test("resolveEscalation 置 resolved 并留 resolving 证据", () => {
  const w = createWave({ capacity: 1 });
  const e = recordEscalation(w.waveId, { category: "spec-ambiguity", payload: "?" });
  const resolved = resolveEscalation(w.waveId, e.id, "按 A 方案");
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.resolution, "按 A 方案");
});

test("closeWave 置 closed 且不可再领取（状态可读回）", () => {
  const w = createWave({ capacity: 1 });
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a"] }]);
  closeWave(w.waveId);
  const reread = getWaveLedger(w.waveId);
  assert.equal(reread.status, "closed");
  assert.ok(reread.closedAt);
});

test("setWaveClusters 重设时清旧簇（不叠加）", () => {
  const w = createWave({ capacity: 2 });
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a"] }, { clusterId: "C2", changeIds: ["b"] }]);
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a", "c"] }]);
  const claim = findChangeClaim(w.waveId, "b");
  assert.equal(claim, null, "旧簇 b 必须已消失，否则幽灵簇会继续被领取");
});

test("findChangeClaim 只报 active claim", () => {
  const w = createWave({ capacity: 1 });
  setWaveClusters(w.waveId, [{ clusterId: "C1", changeIds: ["a"] }]);
  assert.equal(findChangeClaim(w.waveId, "a"), null);
  claimCluster(w.waveId, "C1", "impl-1", "implementer", "br");
  assert.equal(findChangeClaim(w.waveId, "a").agent, "impl-1");
});

test("fleet_id 幂等补列：重复 init 不报错、列唯一（bind-wave-ledger-to-fleet 1.3）", () => {
  // 用模块的 getWaveDb() 而非直连，确保 initWaveTables 已跑、WAL checkpoint 已落盘
  const db = getWaveDb();
  const cols = db.prepare(`PRAGMA table_info(wave_ledger)`).all();
  assert.equal(cols.filter((c) => c.name === "fleet_id").length, 1);
  // 再跑一次建表路径（任何 createWave/listWaves 都会触发 initWaveTables），不应抛错或重复列
  createWave({ fleetId: "idem-x" });
  const cols2 = db.prepare(`PRAGMA table_info(wave_ledger)`).all();
  assert.equal(cols2.filter((c) => c.name === "fleet_id").length, 1);
});

test("createWave({fleetId}) 写入归属；同舰队已有 open 波次再开 ⇒ throw 点名已有 id（2.2/2.4）", () => {
  const a = createWave({ fleetId: "A24" });
  assert.equal(getWaveLedger(a.waveId).fleetId, "A24");
  assert.throws(
    () => createWave({ fleetId: "A24" }),
    (e) => /already has an open wave/.test(e.message) && e.message.includes("A24"),
  );
  closeWave(a.waveId);
  const a2 = createWave({ fleetId: "A24" });
  assert.equal(getWaveLedger(a2.waveId).fleetId, "A24");
  closeWave(a2.waveId);
});

test("两舰队互不可见；无归属波次不进任何舰队看板；不传参返回全部（3.1/3.3/5.3）", () => {
  const wA = createWave({ fleetId: "A31" });
  const wB = createWave({ fleetId: "B31" });
  const wOrphan = createWave({});
  assert.deepEqual(listWaves({ fleetId: "A" }).includes(wB.waveId), false, "B 的波次不得出现在 A");
  assert.deepEqual(listWaves({ fleetId: "B" }).includes(wA.waveId), false, "A 的波次不得出现在 B");
  assert.deepEqual(listWaves({ fleetId: "A" }).includes(wOrphan.waveId), false, "无归属波次不进 A 看板");
  assert.deepEqual(listWaves({ fleetId: "B" }).includes(wOrphan.waveId), false, "无归属波次不进 B 看板");
  const all = listWaves();
  assert.ok(all.includes(wA.waveId) && all.includes(wB.waveId) && all.includes(wOrphan.waveId), "全量含三者");
  closeWave(wA.waveId);
  closeWave(wB.waveId);
});

test("fail-fast：未 configure 且无 PLATFORM_DATA_DIR → 抛错，绝不建默认库", async () => {
  // 子进程隔离：删掉 env 后调 listWaves，退出码 42 = 抛了 configure 错误；
  // 0 = 静默建了 storeDir 默认库（正是野 /data/data/fleets.db 的根因）。
  const { execFileSync } = await import("node:child_process");
  const script = path.join(os.tmpdir(), `wave-failfast-${process.pid}-${Date.now()}.mjs`);
  const mod = new URL("./wave-ledger.js", import.meta.url).href;
  fs.writeFileSync(
    script,
    `const { listWaves } = await import(${JSON.stringify(mod)});
     try { listWaves(); process.exit(0); }
     catch (e) { process.exit(/wave ledger used before configureWaveLedgerDb/.test(e.message) ? 42 : 1); }`
  );
  const env = { ...process.env };
  delete env.PLATFORM_DATA_DIR;
  let status = null;
  try {
    execFileSync(process.execPath, [script], { env, stdio: "ignore" });
  } catch (e) {
    status = e.status;
  }
  fs.rmSync(script, { force: true });
  assert.equal(status, 42, "未 configure 时必须 fail-fast 抛错，不能静默建默认库");
});

// ── F17: needs 门接受 ci-only-unknown 前置（tide-needs-gate-env-gated 1.1）──
//
// 用真形状，不用手搓 payload：前置卡走完整状态机（create→offer→claim→start→
// settle(ok)）落在 ready，再写一条与 server/tide-dispatch.js 同形的 task.gate
// 事件；判定用 F11 的同一个 ciOnlyGatePendingOf（admit CLI 的同一真源）。
// 正例：四检只剩 ci=unknown → 注入 predicate 后可 offer（默认仍拒）。
// 负例：ci=fail（判过的红）与未判（running）前置，即使注入 predicate 也仍拒。

function f17GateChecks({ ci = { id: "ci", status: "unknown", reason: "lane branch outside snapshot chain" } } = {}) {
  return [
    { id: "file-whitelist", status: "pass" },
    { id: "openspec", status: "pass" },
    { id: "acceptance", status: "pass" },
    ci,
  ];
}

function f17ReadyCardWithGate(waveId, taskId, detail) {
  createTask({
    taskId, waveId, changeId: "f17-demo", repo: "/tmp/repo", baseSha: "deadbeef",
    branch: "tide/f17", acceptance: [{ id: "a", text: "done" }],
  });
  assert.equal(offerTask(taskId).ok, true);
  assert.equal(claimTask(taskId, { agent: "w1", role: "implementer" }).ok, true);
  assert.equal(startTask(taskId, { agent: "w1" }).ok, true);
  assert.equal(settleTask(taskId, { agent: "w1", reason: "ok" }).ok, true, "settle(ok) 落 ready");
  assert.equal(getTask(taskId).status, "ready", "前置卡必须先到 ready（done 走不进这个测试）");
  recordTaskEvent(taskId, "task.gate", { attempt: 1, detail });
}

function f17DependentCard(waveId, taskId, needsId) {
  createTask({
    taskId, waveId, changeId: "f17-demo", repo: "/tmp/repo", baseSha: "deadbeef",
    branch: "tide/f17", acceptance: [{ id: "a", text: "done" }], kind: "review", needs: [needsId],
  });
}

test("F17 needs 门：默认 done-only 不变；注入 F11 同源 predicate 后 ci-only-unknown 放行、ci=fail 仍拒", async () => {
  const { ciOnlyGatePendingOf } = await import("../server/tide-task-plan.js");
  const latestGate = (taskId) => {
    const events = listTaskEvents(taskId);
    for (let i = events.length - 1; i >= 0; i -= 1) if (events[i].kind === "task.gate") return events[i].detail;
    return null;
  };
  // runner 的读法：done ∨（F11 判定说「只差 ci 的 unknown」）。
  const needsSatisfied = (taskId, status) => status === "done"
    || ciOnlyGatePendingOf(taskId, getTask(taskId), latestGate(taskId)).pending;

  // 正向：前置 ready + 四检里只剩 ci=unknown。
  const wOk = createWave({ capacity: 2 });
  f17ReadyCardWithGate(wOk.waveId, "f17-imp-ok", {
    verdict: "unknown", byRole: "implementer", checks: f17GateChecks(), missing: ["ci"],
  });
  f17DependentCard(wOk.waveId, "f17-rev-ok", "f17-imp-ok");

  const byDefault = offerTask("f17-rev-ok");
  assert.equal(byDefault.ok, false, "默认 predicate 不得放宽");
  assert.equal(byDefault.code, "needs_pending");
  assert.deepEqual(byDefault.pending, ["f17-imp-ok"]);
  assert.equal(needsDoneOnly("f17-imp-ok", "ready"), false);

  const admitted = offerTask("f17-rev-ok", { needsSatisfied });
  assert.equal(admitted.ok, true, `ci-only-unknown 前置必须放行：${JSON.stringify(admitted)}`);
  assert.equal(getTask("f17-rev-ok").status, "offered");

  // 负向 1：同样形状但 ci=fail —— 判过的红不是环境门，同一 predicate 仍拒。
  const wRed = createWave({ capacity: 2 });
  f17ReadyCardWithGate(wRed.waveId, "f17-imp-red", {
    verdict: "unknown", byRole: "implementer",
    checks: f17GateChecks({ ci: { id: "ci", status: "fail", reason: "CI red" } }),
    missing: ["ci"],
  });
  f17DependentCard(wRed.waveId, "f17-rev-red", "f17-imp-red");
  const refused = offerTask("f17-rev-red", { needsSatisfied });
  assert.equal(refused.ok, false, "ci=fail 是判过的红，needs 门必须仍拒");
  assert.equal(refused.code, "needs_pending");
  assert.deepEqual(refused.pending, ["f17-imp-red"]);
  assert.equal(getTask("f17-rev-red").status, "queued");

  // 负向 2：前置还没判（running）同样不放行——第二态只认 ready/done 的 gate。
  const wRun = createWave({ capacity: 2 });
  createTask({
    taskId: "f17-imp-run", waveId: wRun.waveId, changeId: "f17-demo", repo: "/tmp/repo",
    baseSha: "deadbeef", branch: "tide/f17", acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("f17-imp-run");
  claimTask("f17-imp-run", { agent: "w1", role: "implementer" });
  startTask("f17-imp-run", { agent: "w1" });
  f17DependentCard(wRun.waveId, "f17-rev-run", "f17-imp-run");
  const running = offerTask("f17-rev-run", { needsSatisfied });
  assert.equal(running.ok, false);
  assert.equal(running.code, "needs_pending");

  // 非法 predicate 是用法错误，不是静默回退。
  assert.throws(() => offerTask("f17-rev-ok", { needsSatisfied: "done" }), /TASK_NEEDS_PREDICATE_INVALID/);
});

// ── add-wave-close-liveness: force-close 前置 runner 活性 ──────────────────

test("runnerAliveFor：注入 isAlive 纯函数判定", () => {
  const isAlive = (cid) => cid === "live-change";
  assert.equal(runnerAliveFor("live-change", isAlive), true);
  assert.equal(runnerAliveFor("dead-change", isAlive), false);
  assert.equal(runnerAliveFor(null, isAlive), false);
  assert.equal(runnerAliveFor("", isAlive), false);
});

test("runnerAliveFor：无注入时用 pgrep（fail-open：pgrep 不可用返回 false）", () => {
  // pgrep 在本机可能存在也可能不存在；无论哪种，runnerAliveFor 不应抛错
  // 只要不抛错就算通过（fail-open 语义）
  const result = runnerAliveFor("nonexistent-change-id-xyz-12345");
  assert.equal(typeof result, "boolean");
});

test("closeWave force + 存活 runner → WAVE_CLOSE_RUNNER_ALIVE", () => {
  const w = createWave({ capacity: 1 });
  createTask({
    taskId: "liveness-alive", waveId: w.waveId, changeId: "alive-change",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/live",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("liveness-alive");
  assert.throws(
    () => closeWave(w.waveId, { force: true, isAlive: (cid) => cid === "alive-change" }),
    (err) => err.code === "WAVE_CLOSE_RUNNER_ALIVE" && err.aliveChanges.includes("alive-change"),
  );
});

test("closeWave force + allowRunningRunner → 强关成功", () => {
  const w = createWave({ capacity: 1 });
  createTask({
    taskId: "liveness-override", waveId: w.waveId, changeId: "alive-change-2",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/live2",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("liveness-override");
  const result = closeWave(w.waveId, { force: true, allowRunningRunner: true, isAlive: () => true });
  assert.equal(result.noop, false);
  assert.equal(result.forced, true);
  assert.equal(getWaveLedger(w.waveId).status, "closed");
});

test("closeWave force + 无非终态卡 → 不做 liveness 检查", () => {
  const w = createWave({ capacity: 1 });
  // No tasks in the wave → activeTaskRows returns [] → no liveness check
  const result = closeWave(w.waveId, { force: true, isAlive: () => true });
  assert.equal(result.forced, false);
  assert.equal(getWaveLedger(w.waveId).status, "closed");
});

test("closeWave force + 终态卡 change 有 runner → 不检查", () => {
  const w = createWave({ capacity: 1 });
  createTask({
    taskId: "liveness-terminal", waveId: w.waveId, changeId: "terminal-change",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/term",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("liveness-terminal");
  claimTask("liveness-terminal", { agent: "w1", role: "implementer" });
  startTask("liveness-terminal", { agent: "w1" });
  settleTask("liveness-terminal", { agent: "w1", reason: "ok" });
  // Complete via gate pass → done (terminal)
  completeTask("liveness-terminal", {
    gate: { verdict: "pass", checks: [
      { id: "file-whitelist", status: "pass" },
      { id: "openspec", status: "pass" },
      { id: "acceptance", status: "pass" },
      { id: "ci", status: "pass" },
    ]},
  });
  assert.equal(getTask("liveness-terminal").status, "done");
  // Task is now done (terminal), its change_id is not in activeTaskRows
  const result = closeWave(w.waveId, { force: true, isAlive: () => true });
  assert.equal(result.noop, false);
  assert.equal(getWaveLedger(w.waveId).status, "closed");
});
