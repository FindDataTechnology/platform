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
  createTask, offerTask, getTask, listTaskEvents, claimTask, startTask, settleTask, completeTask, recordTaskEvent, ensureBudgetRowOn,
  STALE_OFFERED_MIN_AGE_MS,
  needsDoneOnly, recordReview, listReviews, listReviewsAcrossWaves,
  listTaskLedgerAcrossWaves, listTaskEventsAcrossTasks, listReviewsAcrossAllWaves,
  refuseTaskForWriteFacePollution,
  WRITE_FACE_POLLUTED_REASON, WRITE_FACE_POLLUTED_EVENT, WRITE_FACE_PROBE_REVIEWER,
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

test("closeWave force + cancelLeftovers：强关遗留卡转 cancelled、关 claim、留审计", () => {
  const w = createWave({ capacity: 2 });
  createTask({
    taskId: "force-cancel-1", waveId: w.waveId, changeId: "force-cancel-change",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/force-cancel",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("force-cancel-1");
  claimTask("force-cancel-1", { agent: "w1", role: "implementer" });
  startTask("force-cancel-1", { agent: "w1" });
  const result = closeWave(w.waveId, {
    force: true,
    allowRunningRunner: true,
    cancelLeftovers: true,
    isAlive: () => true,
  });
  assert.deepEqual(result.cancelledTaskIds, ["force-cancel-1"]);
  assert.equal(getTask("force-cancel-1").status, "cancelled");
  const claim = getWaveDb().prepare("SELECT status, close_reason FROM task_claims WHERE task_id = ?").get("force-cancel-1");
  assert.equal(claim.status, "closed");
  assert.equal(claim.close_reason, "wave_force_closed");
  const events = listTaskEvents("force-cancel-1");
  assert.equal(events.filter((e) => e.kind === "task.wave_forced_closed").length, 1);
  assert.equal(events.filter((e) => e.kind === "task.cancelled" && e.detail.reason === "wave_force_closed").length, 1);
});

test("closeWave force 默认：从未尝试的 queued/offered 不记 forced_closed，仅回收排队", () => {
  const w = createWave({ capacity: 2 });
  createTask({
    taskId: "force-unattempted-1", waveId: w.waveId, changeId: "force-unattempted-change",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/force-unattempted",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("force-unattempted-1");
  // tide-offer-claim-window: a fresh offer must not be reclaimed out from
  // under an in-flight claimer; backdate past the handoff minimum age so this
  // still pins the "unattempted offered is reclaimed, never forced_closed" path.
  getWaveDb()
    .prepare("UPDATE task_ledger SET updated_at = updated_at - ? WHERE task_id = ?")
    .run(STALE_OFFERED_MIN_AGE_MS + 1000, "force-unattempted-1");
  const result = closeWave(w.waveId, { force: true, isAlive: () => false });
  assert.deepEqual(result.recordedForcedTaskIds, []);
  assert.equal(listTaskEvents("force-unattempted-1").filter((e) => e.kind === "task.wave_forced_closed").length, 0);
  assert.equal(getTask("force-unattempted-1").status, "queued");
});

test("closeWave force 默认：已 attempt 的卡仍记 forced_closed", () => {
  const w = createWave({ capacity: 2 });
  createTask({
    taskId: "force-attempted-1", waveId: w.waveId, changeId: "force-attempted-change",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/force-attempted",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("force-attempted-1");
  claimTask("force-attempted-1", { agent: "w1", role: "implementer" });
  const result = closeWave(w.waveId, { force: true, allowRunningRunner: true, isAlive: () => true });
  assert.deepEqual(result.recordedForcedTaskIds, ["force-attempted-1"]);
  assert.equal(listTaskEvents("force-attempted-1").filter((e) => e.kind === "task.wave_forced_closed").length, 1);
});

// ── F19 写面污染改判（tide-role-write-face-lockdown 2.2）──────────────────
//
// 判据是「改判链走到判定那一环」，不是「函数存在」：review 卡先落一条 pass，
// 再带 fail 探针调改判——台账必须 ready→blocked→failed、事件带文件名与 HEAD
// 前后，且一条更晚的 block 审核行压过先落的 pass（admit 的读面
// listReviewsAcrossWaves 按 taskId 只留最新一行）。负向对照：探针不是 fail、
// 卡不是 ready，两条都不得写 block 行——否则改判本身会变成第二套判据。

function f19ReadyReviewCard(waveId, taskId, changeId) {
  createTask({
    taskId, waveId, changeId, repo: "/tmp/repo", baseSha: "deadbeef",
    branch: "tide/f19", acceptance: [{ id: "a", text: "done" }], kind: "review",
  });
  assert.equal(offerTask(taskId).ok, true);
  assert.equal(claimTask(taskId, { agent: "rev-1", role: "reviewer" }).ok, true);
  assert.equal(startTask(taskId, { agent: "rev-1" }).ok, true);
  assert.equal(settleTask(taskId, { agent: "rev-1", reason: "ok" }).ok, true, "settle(ok) 落 ready");
  assert.equal(getTask(taskId).status, "ready", "审核卡必须先到 ready（done 走不进这个改判）");
}

// 与 server/tide-write-face.js::judgeWriteFacePollution 同形的 fail 探针输出。
function f19FailProbe({ files = ["server/compat_entry.py", "server/test-compat.py"], headMoved = false } = {}) {
  return {
    role: "reviewer",
    change: "f19-demo",
    status: "fail",
    ok: false,
    reasonCode: "review_face_polluted",
    reason: `review/verify 轮在 notes/ 之外留下 ${files.length} 个改动：${files.join(", ")}`,
    evidence: {
      files,
      notes: ["notes/review.md"],
      residue: [],
      delta: files.length + 1,
      headMoved,
      headBefore: "aaaaaaa1111",
      headAfter: headMoved ? "bbbbbbb2222" : "aaaaaaa1111",
    },
  };
}

test("F19 写面污染：pass 后改判 ⇒ failed + 事件 + 更晚 block 行压过 pass", () => {
  const w = createWave({ capacity: 2 });
  const changeId = "f19-demo";
  const taskId = "f19-rev-polluted";
  f19ReadyReviewCard(w.waveId, taskId, changeId);
  const pass = recordReview(w.waveId, { changeId, reviewer: "tide-reviewer", verdict: "pass", taskId });

  const probe = f19FailProbe();
  const refused = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe, now: pass.at + 5 });
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.equal(refused.from, "ready");
  assert.equal(refused.to, "failed");
  assert.equal(refused.reason, WRITE_FACE_POLLUTED_REASON);
  assert.equal(getTask(taskId).status, "failed", "污染轮不得留在 ready 等下一轮");

  const events = listTaskEvents(taskId);
  const polluted = events.filter((e) => e.kind === WRITE_FACE_POLLUTED_EVENT);
  assert.equal(polluted.length, 1, `改判必须留一条 ${WRITE_FACE_POLLUTED_EVENT}`);
  assert.deepEqual(polluted[0].detail.files, probe.evidence.files, "事件必须点名越界文件");
  assert.equal(polluted[0].detail.role, "reviewer");
  assert.equal(polluted[0].detail.headBefore, "aaaaaaa1111");
  assert.equal(polluted[0].detail.headAfter, "aaaaaaa1111");
  const hops = events.filter((e) => e.kind === "task.transition").slice(-2)
    .map((e) => `${e.detail.from}>${e.detail.to}`);
  assert.deepEqual(hops, ["ready>blocked", "blocked>failed"], "ready 无直达 failed 的边，必须走两跳");

  const rows = listReviews(w.waveId, { changeId, taskId });
  assert.equal(rows.length, 2);
  const latest = rows[rows.length - 1];
  assert.equal(latest.verdict, "block");
  assert.equal(latest.reviewer, WRITE_FACE_PROBE_REVIEWER);
  assert.ok(latest.reasons.some((r) => r.includes("server/compat_entry.py")), "block reasons 必须点名文件");

  // admit 的读面：跨波按 taskId 只留最新 at 的一行——先落的 pass 被压掉。
  const collapsed = listReviewsAcrossWaves(changeId, { taskId });
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].verdict, "block", "pass 若不被更晚的 block 压过，改判等于没写");
});

test("F19 写面污染：HEAD 动过同样改判，事件带前后快照", () => {
  const w = createWave({ capacity: 2 });
  const changeId = "f19-head";
  const taskId = "f19-rev-head";
  f19ReadyReviewCard(w.waveId, taskId, changeId);
  const probe = f19FailProbe({ files: [], headMoved: true });
  probe.reason = "review/verify 轮里 HEAD 动了（aaaaaaa → bbbbbbb）——审核回合不允许提交";
  const refused = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe, now: Date.now() + 1 });
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.equal(getTask(taskId).status, "failed");
  const ev = listTaskEvents(taskId).find((e) => e.kind === WRITE_FACE_POLLUTED_EVENT);
  assert.equal(ev.detail.headMoved, true);
  assert.equal(ev.detail.headBefore, "aaaaaaa1111");
  assert.equal(ev.detail.headAfter, "bbbbbbb2222");
  const block = listReviews(w.waveId, { changeId, taskId }).at(-1);
  assert.equal(block.verdict, "block");
  assert.ok(block.reasons.some((r) => r.includes("HEAD 动了")), "只动了 HEAD 时 reasons 也要说清是哪一种");
});

test("F19 写面污染负向：探针 pass/unknown ⇒ 拒绝改判，不写 block 行", () => {
  const w = createWave({ capacity: 2 });
  const changeId = "f19-neg-probe";
  const taskId = "f19-rev-neg-probe";
  f19ReadyReviewCard(w.waveId, taskId, changeId);
  recordReview(w.waveId, { changeId, reviewer: "tide-reviewer", verdict: "pass", taskId });

  const passedProbe = { ...f19FailProbe(), status: "pass", ok: true, reason: null, reasonCode: null };
  const onPass = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe: passedProbe });
  assert.equal(onPass.ok, false);
  assert.equal(onPass.code, "probe_not_fail");
  assert.equal(getTask(taskId).status, "ready", "pass 的探针不得改判");
  assert.equal(listTaskEvents(taskId).filter((e) => e.kind === WRITE_FACE_POLLUTED_EVENT).length, 0);
  assert.equal(listReviews(w.waveId, { changeId, taskId }).length, 1, "不得追加 block 行");

  const unknownProbe = { ...f19FailProbe(), status: "unknown", ok: null, reason: "读不到快照", reasonCode: null };
  const onUnknown = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe: unknownProbe });
  assert.equal(onUnknown.ok, false, "unknown 是判不了，不是判过——改判也就无从谈起");
  assert.equal(onUnknown.code, "probe_not_fail");
  assert.equal(getTask(taskId).status, "ready");

  const onMissing = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe: null });
  assert.equal(onMissing.ok, false);
  assert.equal(onMissing.code, "probe_not_fail");
});

test("F19 写面污染负向：queued 卡不改判；failed 后再调不重复写事件/block 行；无卡返回 not_found", () => {
  const w = createWave({ capacity: 2 });
  const changeId = "f19-neg-state";
  const queued = "f19-rev-queued";
  createTask({
    taskId: queued, waveId: w.waveId, changeId, repo: "/tmp/repo", baseSha: "deadbeef",
    branch: "tide/f19", acceptance: [{ id: "a", text: "done" }], kind: "review",
  });
  const early = refuseTaskForWriteFacePollution(queued, { role: "reviewer", probe: f19FailProbe() });
  assert.equal(early.ok, false);
  assert.equal(early.code, "not_ready");
  assert.equal(getTask(queued).status, "queued", "还没跑的卡不得被算进失败分母");

  const taskId = "f19-rev-idem";
  f19ReadyReviewCard(w.waveId, taskId, changeId);
  const first = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe: f19FailProbe() });
  assert.equal(first.ok, true);
  const second = refuseTaskForWriteFacePollution(taskId, { role: "reviewer", probe: f19FailProbe() });
  assert.equal(second.ok, false);
  assert.equal(second.code, "not_ready");
  assert.equal(listTaskEvents(taskId).filter((e) => e.kind === WRITE_FACE_POLLUTED_EVENT).length, 1, "事件只有一条");
  assert.equal(listReviews(w.waveId, { changeId, taskId }).length, 1, "block 行只有一条");

  const ghost = refuseTaskForWriteFacePollution("f19-no-such-task", { role: "reviewer", probe: f19FailProbe() });
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, "not_found");
});

test("F19 写面污染改判走到 admit 判事那一环：pass 时 admit 绿，改判后同一读面拒", async () => {
  const { mergeGateFor } = await import("../server/tide-task-plan.js");
  const w = createWave({ capacity: 3 });
  const changeId = "f19-admit";
  const reviewCard = "f19-admit--2.1";
  const verifyCard = "f19-admit--3.1";

  f19ReadyReviewCard(w.waveId, reviewCard, changeId);
  f19ReadyReviewCard(w.waveId, verifyCard, changeId);
  recordReview(w.waveId, { changeId, reviewer: "tide-reviewer", verdict: "pass", taskId: reviewCard });
  recordReview(w.waveId, { changeId, reviewer: "tide-verifier", verdict: "pass", taskId: verifyCard });

  const tasks = [
    { taskId: "f19-admit--1.1", changeId, kind: "implement", status: "done", evidenceRef: { gateVerdict: "pass" } },
    { taskId: reviewCard, changeId, kind: "review", status: "done" },
    { taskId: verifyCard, changeId, kind: "verify", status: "done" },
  ];
  const reviewsBefore = listReviewsAcrossWaves(changeId);
  const before = mergeGateFor({ changeId, tasks, reviews: reviewsBefore });
  assert.equal(before.ok, true, `改判前 admit 必须绿（否则这条对照证明不了任何事）：${JSON.stringify(before.missing)}`);

  const refused = refuseTaskForWriteFacePollution(reviewCard, {
    role: "reviewer",
    probe: f19FailProbe(),
    now: Date.now() + 10,
  });
  assert.equal(refused.ok, true, JSON.stringify(refused));

  // admit 的同一读面：tasks 行是快照（admit 从台账读，但判据读的 reviews 是新鲜的）
  const after = mergeGateFor({ changeId, tasks, reviews: listReviewsAcrossWaves(changeId) });
  assert.equal(after.ok, false, "改判后 admit 必须拒——先落的 pass 不得继续当结论");
  assert.ok(after.missing.includes(`${reviewCard}:review`), `missing 必须点名这张卡的 review：${JSON.stringify(after.missing)}`);
  const reviewEvidence = after.evidence.review.find((r) => r.taskId === reviewCard);
  assert.equal(reviewEvidence.verdict, "block");
  assert.ok(reviewEvidence.reasons.some((r) => r.includes("server/compat_entry.py")), "admit 的 evidence 要带文件名");
});

test("回填行必须记卡级 harness：复用段 worker（running 卡 + 无 open 行）→ session_budget.agent 非空", () => {
  // 病历（2026-12-19 实测）：bl-crawl-capability-portable--1.2 的全部 session_budget
  // 行 agent 为空——ensureBudgetRowOn 的 INSERT 写死 NULL。复用段 worker 的卡不会走
  // admit，只走这条回填，于是「claim=backlog-doubao / session 空」永不收敛。
  // 负例自证：修复前该行 agent 为 null。
  const w = createWave({ capacity: 1 });
  const waveId = w.waveId;
  const taskId = `bf-agent-${Date.now()}`;
  createTask({
    taskId, waveId, changeId: "bf-demo", repo: "/tmp/repo", baseSha: "deadbeef",
    branch: "tide/bf", acceptance: [{ id: "a", text: "done" }],
  });
  assert.equal(offerTask(taskId).ok, true);
  assert.equal(claimTask(taskId, { agent: "backlog-doubao", role: "tide-implementer" }).ok, true);
  assert.equal(startTask(taskId, { agent: "backlog-doubao" }).ok, true);

  // 模拟「行被 reaper 关掉、卡还在 running」= 段 worker 复用时的真实形态。
  getWaveDb().prepare("UPDATE session_budget SET closed_at=? WHERE task_id=?").run(Date.now(), taskId);
  const again = startTask(taskId, { agent: "backlog-doubao" });
  assert.equal(again.ok, true);
  assert.equal(again.reused, true, "running 卡走复用回填路径");

  const row = getWaveDb().prepare("SELECT agent FROM session_budget WHERE session_id=?").get(again.budgetBackfill);
  assert.ok(row, `回填必须留一行 open 账（sessionId=${again.budgetBackfill}）`);
  assert.equal(row.agent, "backlog-doubao", "回填行必须记 agent，不能是 NULL");
  const ev = listTaskEvents(taskId).filter((e) => e.kind === "session.budget_backfill").pop();
  const d = typeof ev.detail === "string" ? JSON.parse(ev.detail) : ev.detail;
  assert.equal(d.agent, "backlog-doubao", "事件 detail 也带 agent（读面可判）");
});

test("复用段 worker 的卡也要有账面：ensureBudgetRowOn 直接回填并记 agent", () => {
  const w = createWave({ capacity: 1 });
  const taskId = `bf-reuse-${Date.now()}`;
  createTask({
    taskId, waveId: w.waveId, changeId: "bf-reuse", repo: "/tmp/repo", baseSha: "deadbeef",
    branch: "tide/bf2", acceptance: [{ id: "a", text: "done" }],
  });
  offerTask(taskId);
  claimTask(taskId, { agent: "backlog-claude", role: "tide-implementer" });
  startTask(taskId, { agent: "backlog-claude" });
  // 模拟段 worker 复用：上一张卡的账面被关掉，这张卡进 running 但无 open 行。
  getWaveDb().prepare("UPDATE session_budget SET closed_at=? WHERE task_id=?").run(Date.now(), taskId);
  const row = getWaveDb().prepare("SELECT * FROM task_ledger WHERE task_id=?").get(taskId);
  // A DIFFERENT `now` than the one startTask used: session_id is
  // `task:<id>:<now>`, so reusing the same millisecond makes INSERT OR IGNORE
  // silently keep the row that startTask wrote ("backlog-claude") and the
  // assertion then reads a row this call never inserted (measured: same-ms
  // collision reds this test while the implementation is correct).
  const sid = ensureBudgetRowOn(getWaveDb(), row, Date.now() + 1, "claude");
  assert.ok(sid, "必须回填一行");
  const got = getWaveDb().prepare("SELECT agent FROM session_budget WHERE session_id=?").get(sid);
  assert.equal(got.agent, "claude", "回填行记卡级 harness，不是 NULL");
});

test("批量集合读面：跨波任务 / 跨任务事件 / 全量审核行与逐波读者同口径", () => {
  const w1 = createWave({ capacity: 2 });
  const w2 = createWave({ capacity: 2 });
  createTask({ taskId: "b1", waveId: w1.waveId, changeId: "bc-1", repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/b", acceptance: [{ id: "a", text: "done" }] });
  createTask({ taskId: "b2", waveId: w1.waveId, changeId: "bc-2", repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/b", acceptance: [{ id: "a", text: "done" }] });
  createTask({ taskId: "b3", waveId: w2.waveId, changeId: "bc-3", repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/b", acceptance: [{ id: "a", text: "done" }] });
  recordTaskEvent("b1", "task.gate", { attempt: 1, detail: { verdict: "pass", checks: [] } });
  recordTaskEvent("b3", "task.gate", { attempt: 1, detail: { verdict: "fail", checks: [] } });
  recordReview(w1.waveId, { changeId: "bc-1", reviewer: "rev", verdict: "pass", taskId: "b1" });

  const byWave = new Map();
  for (const t of listTaskLedgerAcrossWaves([w1.waveId, w2.waveId])) {
    const arr = byWave.get(t.waveId) ?? [];
    arr.push(t.taskId);
    byWave.set(t.waveId, arr);
  }
  assert.deepEqual(byWave.get(w1.waveId).sort(), ["b1", "b2"]);
  assert.deepEqual(byWave.get(w2.waveId), ["b3"]);

  const eventsByTask = new Map();
  for (const e of listTaskEventsAcrossTasks(["b1", "b2", "b3"])) {
    const arr = eventsByTask.get(e.taskId) ?? [];
    arr.push(e);
    eventsByTask.set(e.taskId, arr);
  }
  // createTask 自带一条 task.created 事件；b1 另加一条 gate。
  const b1Events = eventsByTask.get("b1");
  assert.equal(b1Events.length, 2);
  assert.equal(b1Events.find((e) => e.kind === "task.gate").detail.verdict, "pass");
  const b2Events = eventsByTask.get("b2") ?? [];
  assert.equal(b2Events.some((e) => e.kind === "task.gate"), false);
  assert.equal(eventsByTask.get("b3").find((e) => e.kind === "task.gate").detail.verdict, "fail");

  // kindPrefix 精确下推：只取 task.gate*，不把 task.created 等全量事件拉回内存。
  const gateOnly = listTaskEventsAcrossTasks(["b1", "b2", "b3"], { kindPrefix: "task.gate" });
  assert.deepEqual(gateOnly.map((e) => `${e.taskId}:${e.kind}`).sort(), ["b1:task.gate", "b3:task.gate"]);
  assert.equal(listTaskEventsAcrossTasks(["b1", "b2", "b3"], { kinds: ["task.created"] }).length, 3);

  const reviewsByWave = new Map();
  for (const r of listReviewsAcrossAllWaves()) {
    const arr = reviewsByWave.get(r.waveId) ?? [];
    arr.push(r);
    reviewsByWave.set(r.waveId, arr);
  }
  assert.equal(reviewsByWave.get(w1.waveId).length, 1);
  assert.equal(reviewsByWave.has(w2.waveId), false);

  // 空入参不发空 IN 语句，返回 []。
  assert.deepEqual(listTaskLedgerAcrossWaves([]), []);
  assert.deepEqual(listTaskEventsAcrossTasks([]), []);
  assert.ok(Array.isArray(listReviewsAcrossAllWaves()));
});

test("slimGateDetail：board 读面只留 verdict + checks（acceptance 全留，其余证据丢掉）", () => {
  const w = createWave({ capacity: 2 });
  createTask({ taskId: "slim1", waveId: w.waveId, changeId: "bc-slim", repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/s", acceptance: [{ id: "a", text: "done" }] });
  const acceptance = { id: "acceptance", status: "pass", reason: null, evidence: { items: [{ id: "S-x.A1", status: "pass" }] } };
  const whitelist = { id: "file-whitelist", status: "pass", reason: "recorded", evidence: { outside: ["a", "b", "c"], outsideTotal: 3 } };
  recordTaskEvent("slim1", "task.gate", { attempt: 1, detail: { verdict: "pass", missing: ["m"], byRole: { r: 1 }, checks: [whitelist, acceptance] } });

  // 默认读面（逐任务 / 旧调用方）：detail 原样，不回归。
  const full = listTaskEventsAcrossTasks(["slim1"], { kindPrefix: "task.gate" })[0];
  assert.deepEqual(full.detail, { verdict: "pass", missing: ["m"], byRole: { r: 1 }, checks: [whitelist, acceptance] });

  // slim：非 acceptance 的 evidence 丢掉（只留 id/status/reason），acceptance 整条保留作故事证据。
  const slim = listTaskEventsAcrossTasks(["slim1"], { kindPrefix: "task.gate", slimGateDetail: true })[0];
  assert.deepEqual(slim.detail, {
    verdict: "pass",
    checks: [
      { id: "file-whitelist", status: "pass", reason: "recorded" },
      acceptance,
    ],
  });
  assert.equal(slim.kind, "task.gate");
  assert.equal(slim.taskId, "slim1");
});
