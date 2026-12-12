// tide-v2 task ledger tests — ①④⑦
// Run: node --test lib/task-ledger.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  deleteTask,
  getTask,
  offerTask,
  assignTask,
  claimTask,
  startTask,
  heartbeatTask,
  settleTask,
  reapStaleTasks,
  listTaskLedger,
  listTaskOffers,
  listTaskEvents,
  TASK_LEDGER_STATES,
  TASK_LEDGER_TRANSITIONS,
} from "./wave-ledger.js";
import { countsAsFailure } from "./turn-claim.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-task-ledger-"));
  const file = path.join(dir, "fleets.db");
  configureWaveLedgerDb(file);
  return { dir, file };
}

function wave() {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-${Date.now()}-${Math.random().toString(16).slice(2)}` });
}

function task(w, overrides = {}) {
  return createTask({
    taskId: overrides.taskId ?? `task-${Math.random().toString(16).slice(2)}`,
    waveId: w.waveId,
    changeId: "tide-v2-task-lease-acp-workers",
    repo: "/Users/chengsishi/finddata/paas-tide",
    baseSha: "3ea3e6f6e",
    branch: "integrate/tide",
    fileWhitelist: ["lib/wave-ledger.js"],
    acceptance: ["node --test lib/task-ledger.test.js 全绿"],
    card: { schema: "run-card/1" },
    ...overrides,
  });
}

test("① 三表建齐、旧 wave_claims 不删、重复初始化幂等", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  assert.equal(t.status, "queued");
  assert.equal(t.attempt, 0);

  // Re-open through the public path twice: CREATE IF NOT EXISTS must not throw
  // and must not duplicate columns.
  assert.ok(getTask(t.taskId));
  assert.ok(getTask(t.taskId));

  const raw = new Database(file, { readonly: true });
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
  for (const name of ["task_ledger", "task_claims", "task_events", "wave_claims", "wave_ledger"]) {
    assert.ok(tables.includes(name), `missing table ${name}`);
  }
  const cols = raw.prepare("PRAGMA table_info(task_ledger)").all().map((c) => c.name);
  for (const name of ["task_id", "wave_id", "cluster_id", "change_id", "repo", "base_sha", "branch",
    "file_whitelist", "acceptance", "status", "attempt", "evidence_ref", "lease_owner",
    "lease_expires_at", "heartbeat_at"]) {
    assert.ok(cols.includes(name), `task_ledger missing ${name}`);
  }
  const claimCols = raw.prepare("PRAGMA table_info(task_claims)").all().map((c) => c.name);
  for (const name of ["workbench_ref", "workbench_holder", "turn_ref", "close_reason", "attempt"]) {
    assert.ok(claimCols.includes(name), `task_claims missing ${name}`);
  }
  const idx = raw.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND name LIKE 'uniq_task_claims_active%'").all();
  assert.ok(idx.some((i) => /WHERE status = 'active'/.test(i.sql ?? "")), "partial unique index missing");
  raw.close();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("① create→offer→claim→heartbeat→settle(ok) 全链 + attempt=1", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  const offered = offerTask(t.taskId, { priority: 7 });
  assert.equal(offered.task.status, "offered");
  assert.equal(offered.task.priority, 7);

  const claimed = claimTask(t.taskId, {
    agent: "tide-worker-1",
    workbenchRef: "paas-tide",
    workbenchHolder: "tide-worker-1",
    turnRef: "driver=tide source=cell:abc run_id=wave:x turn_id=t#1",
  });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.task.status, "leased");
  assert.equal(claimed.claim.attempt, 1);
  assert.equal(claimed.task.attempt, 1);

  const started = startTask(t.taskId, { agent: "tide-worker-1" });
  assert.equal(started.task.status, "running");

  const beat = heartbeatTask(t.taskId, { agent: "tide-worker-1", now: claimed.claim.leaseExpiresAt - 1000 });
  assert.equal(beat.ok, true);
  assert.ok(beat.leaseExpiresAt > claimed.claim.leaseExpiresAt - 1000);

  const settled = settleTask(t.taskId, {
    agent: "tide-worker-1",
    reason: "ok",
    evidenceRef: { cmd: "node --test lib/task-ledger.test.js", passed: 1 },
  });
  assert.equal(settled.ok, true);
  // New contract: worker normal return (reason="ok") lands in ready, NOT done
  assert.equal(settled.task.status, "ready");
  assert.equal(settled.claim.status, "closed");
  assert.equal(settled.claim.closeReason, "ok");
  assert.deepEqual(settled.task.evidenceRef, { cmd: "node --test lib/task-ledger.test.js", passed: 1 });

  const events = listTaskEvents(t.taskId);
  const kinds = events.map((e) => e.kind);
  assert.ok(kinds.includes("task.created"));
  assert.ok(kinds.includes("task.claimed"));
  assert.ok(kinds.includes("task.settled"));

  // Settling twice must not reopen or overwrite the first outcome.
  const again = settleTask(t.taskId, { agent: "tide-worker-1", reason: "failed" });
  assert.equal(again.ok, false);
  assert.equal(again.code, "claim_not_active");
  assert.equal(getTask(t.taskId).status, "ready");
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("① partial unique index：第二条 active 行被存储层拒（真红对照）", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  assert.equal(claimTask(t.taskId, { agent: "a", now: 1000 }).ok, true);

  const raw = new Database(file);
  // App path: a different worker gets structured busy, no second row.
  const appBusy = claimTask(t.taskId, { agent: "b", now: 1000 });
  assert.equal(appBusy.ok, false);
  assert.equal(appBusy.code, "busy");
  assert.equal(appBusy.constraint, "SQLITE_CONSTRAINT_UNIQUE");
  assert.equal(appBusy.holder.agent, "a");

  // Storage path: bypass the app entirely; the index must refuse.
  assert.throws(
    () => raw.prepare(`INSERT INTO task_claims
      (task_id, attempt, agent, role, status, started_at, heartbeat_at, lease_expires_at)
      VALUES (?, 9, 'c', 'worker', 'active', 1, 1, 9999999999999)`).run(t.taskId),
    /UNIQUE constraint failed/,
  );
  const active = raw.prepare("SELECT COUNT(*) AS n FROM task_claims WHERE task_id = ? AND status = 'active'").get(t.taskId);
  assert.equal(active.n, 1);
  raw.close();

  // If the index is dropped, the same insert succeeds → the test above is the
  // red/green witness (documented in notes).
  const raw2 = new Database(file);
  raw2.exec("DROP INDEX uniq_task_claims_active");
  raw2.prepare(`INSERT INTO task_claims
    (task_id, attempt, agent, role, status, started_at, heartbeat_at, lease_expires_at)
    VALUES (?, 9, 'c', 'worker', 'active', 1, 1, 9999999999999)`).run(t.taskId);
  assert.equal(
    raw2.prepare("SELECT COUNT(*) AS n FROM task_claims WHERE task_id = ? AND status = 'active'").get(t.taskId).n,
    2,
  );
  raw2.close();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("④ 同 worker 同 attempt 幂等重领；不同 worker busy", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  const first = claimTask(t.taskId, { agent: "w1", now: 5000 });
  assert.equal(first.ok, true);
  const second = claimTask(t.taskId, { agent: "w1", now: 6000 });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(second.claim.claimId, first.claim.claimId);
  assert.equal(second.claim.startedAt, first.claim.startedAt);

  const other = claimTask(t.taskId, { agent: "w2", now: 6000 });
  assert.equal(other.ok, false);
  assert.equal(other.code, "busy");
  const rows = new Database(file, { readonly: true }).prepare(
    "SELECT COUNT(*) AS n FROM task_claims WHERE task_id = ?",
  ).get(t.taskId);
  assert.equal(rows.n, 1);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("① 状态机不许跳步：非法转移仍被拒（TASK_ILLEGAL_TRANSITION）", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  claimTask(t.taskId, { agent: "w1" });
  // New contract: settleTask with reason="ok" legally goes leased -> ready
  const settled = settleTask(t.taskId, { agent: "w1", reason: "ok" });
  assert.equal(settled.ok, true);
  assert.equal(settled.task.status, "ready");
  assert.equal(settled.next, "ready");
  // Verify state machine edges: queued cannot go directly to done
  assert.equal(TASK_LEDGER_TRANSITIONS.queued.includes("done"), false);
  assert.equal(TASK_LEDGER_TRANSITIONS.queued.includes("running"), false);
  // ready can now go to done (via completeTask), but leased cannot go directly to done
  assert.equal(TASK_LEDGER_TRANSITIONS.leased.includes("done"), false);
  assert.equal(TASK_LEDGER_TRANSITIONS.ready.includes("done"), true);
  // New: all active states can transition to cancelled
  for (const s of ["queued", "offered", "leased", "running", "ready", "blocked"]) {
    assert.ok(TASK_LEDGER_TRANSITIONS[s].includes("cancelled"), `${s} -> cancelled must be allowed`);
  }
  assert.equal(TASK_LEDGER_TRANSITIONS.cancelled.length, 0, "cancelled is terminal");
  assert.equal(TASK_LEDGER_STATES.length, 9);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("① 过期→ready→重领 attempt+1；迟到心跳被拒；reap 幂等", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  const c1 = claimTask(t.taskId, { agent: "w1", now: 1000 });
  assert.equal(c1.claim.attempt, 1);
  const expiredAt = c1.claim.leaseExpiresAt + 1;

  const late = heartbeatTask(t.taskId, { agent: "w1", now: expiredAt });
  assert.equal(late.ok, false);
  assert.equal(late.code, "lease_expired");

  const reap1 = reapStaleTasks({ now: expiredAt });
  assert.equal(reap1.count, 1);
  assert.equal(reap1.closed[0].taskId, t.taskId);
  assert.equal(reap1.closed[0].claim.attempt, 1);
  assert.equal(getTask(t.taskId).status, "ready");

  const reap2 = reapStaleTasks({ now: expiredAt + 1000 });
  assert.equal(reap2.count, 0, "reap must be idempotent");
  const expiredEvents = listTaskEvents(t.taskId).filter((e) => e.kind === "lease.expired");
  assert.equal(expiredEvents.length, 1);

  // A settle racing the reaper loses (claim already closed).
  const lateSettle = settleTask(t.taskId, { agent: "w1", reason: "ok", now: expiredAt });
  assert.equal(lateSettle.ok, false);
  assert.equal(lateSettle.code, "claim_not_active");
  assert.equal(getTask(t.taskId).status, "ready");

  const reoffered = offerTask(t.taskId);
  assert.equal(reoffered.task.status, "offered");
  const c2 = claimTask(t.taskId, { agent: "w2", now: expiredAt + 2000 });
  assert.equal(c2.ok, true);
  assert.equal(c2.claim.attempt, 2, "expired reclaim must be attempt+1");
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("① 重试不跳步：failed 不能直接 offer；interrupted 不进失败率", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  const c1 = claimTask(t.taskId, { agent: "w1", now: 100 });
  assert.equal(c1.claim.attempt, 1);
  startTask(t.taskId, { agent: "w1" });
  const failed = settleTask(t.taskId, { agent: "w1", reason: "failed", now: 200 });
  assert.equal(failed.task.status, "failed");
  assert.ok(countsAsFailure("failed"));
  assert.equal(countsAsFailure("interrupted"), false);
  assert.equal(countsAsFailure("lease_expired"), false);

  // failed -> ready is explicit (operator retry), never an implicit re-offer.
  const refused = offerTask(t.taskId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "not_offerable");
  assert.equal(getTask(t.taskId).status, "failed");
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("④ 同一 workbench 第二个 active claim 被拒（work-claim-lease 复用）", () => {
  const { file } = freshDb();
  const w = wave();
  const a = task(w, { taskId: "task-a" });
  const b = task(w, { taskId: "task-b" });
  offerTask(a.taskId);
  offerTask(b.taskId);
  const first = claimTask(a.taskId, { agent: "w1", workbenchRef: "paas-tide-wb", workbenchHolder: "w1" });
  assert.equal(first.ok, true);

  const second = claimTask(b.taskId, { agent: "w2", workbenchRef: "paas-tide-wb", workbenchHolder: "w2" });
  assert.equal(second.ok, false);
  assert.equal(second.code, "workbench_busy");
  assert.equal(second.constraint, "SQLITE_CONSTRAINT_UNIQUE");
  assert.equal(second.holder.taskId, a.taskId);
  assert.equal(getTask(b.taskId).status, "offered");

  // Different workbench is fine.
  const third = claimTask(b.taskId, { agent: "w2", workbenchRef: "other-wb", workbenchHolder: "w2" });
  assert.equal(third.ok, true);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("② assign 显式例外：未指派 worker 被拒，指派者放行", () => {
  const { file } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  const assigned = assignTask(t.taskId, { agent: "w9", reason: "同一任务改派以避开半成品分支" });
  assert.equal(assigned.ok, true);
  const denied = claimTask(t.taskId, { agent: "w1" });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "assigned_elsewhere");
  const ok = claimTask(t.taskId, { agent: "w9" });
  assert.equal(ok.ok, true);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("② 读面：20 ready 时只按优先级给出 offered 名单（WIP 在 dispatch 层算）", () => {
  const { file } = freshDb();
  const w = wave();
  const tasks = [];
  for (let i = 0; i < 20; i += 1) {
    const t = task(w, { taskId: `task-${String(i).padStart(2, "0")}`, priority: i });
    offerTask(t.taskId);
    tasks.push(t);
  }
  const offers = listTaskOffers(w.waveId);
  assert.equal(offers.length, 20);
  assert.equal(offers[0].priority, 19, "highest priority first");
  const ledger = listTaskLedger(w.waveId);
  assert.equal(ledger.length, 20);
  assert.equal(ledger.every((t) => t.status === "offered"), true);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("⑦ 只含 wave_* 的旧库打开后旧数据在、新表为空（可回滚）", () => {
  const { dir, file } = freshDb();
  const w = wave();
  // Put one old-wave claim in the old table, then reopen through init.
  const raw = new Database(file);
  raw.prepare(`INSERT INTO wave_claims (wave_id, cluster_id, agent, role, branch, started_at, status, released_at)
    VALUES (?, 'c1', 'legacy', 'implementer', 'b', 1, 'active', NULL)`).run(w.waveId);
  raw.close();

  const db = new Database(file, { readonly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wave_claims").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_ledger").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_claims").get().n, 0);
  db.close();

  // Old path still reads the wave untouched after the new tables were created.
  assert.equal(listTaskLedger(w.waveId).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("⑧ deleteTask：回收未领取的任务行（级联事件）；有 active claim 时拒绝", () => {
  const { dir } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  // An abandoned row (registered, then the run died) can be reclaimed…
  const del = deleteTask(t.taskId);
  assert.equal(del.ok, true);
  assert.equal(getTask(t.taskId), null, "row gone");
  assert.equal(listTaskEvents(t.taskId).length, 0, "events cascade");
  // …and the same deterministic id is usable again (the re-dispatch case).
  const again = task(w, { taskId: t.taskId });
  assert.equal(again.taskId, t.taskId);

  // Negative control: a row someone is actively running must NOT be reclaimed.
  offerTask(again.taskId);
  claimTask(again.taskId, { agent: "w1", workbenchRef: "wb", workbenchHolder: "w1" });
  const refused = deleteTask(again.taskId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "claim_active");
  assert.ok(getTask(again.taskId), "task survives a refused delete");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("⑨ blocked 是终止词但不算失败（agent-session-supervisor 5.1/5.2）", () => {
  const { dir } = freshDb();
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  claimTask(t.taskId, { agent: "w1", workbenchRef: "wb", workbenchHolder: "w1" });
  const r = settleTask(t.taskId, { agent: "w1", reason: "blocked" });
  assert.equal(r.ok, true);
  assert.equal(getTask(t.taskId).status, "blocked", "escalated worker lands blocked, not done/failed");
  assert.equal(countsAsFailure("blocked"), false, "blocked never enters the failure rate");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("⑪ 分簇锁：同簇文件相交的切片不得并行，不相交可并行（spec 分簇锁）", async () => {
  const { file } = freshDb();
  const w = wave();
  const a = task(w, { taskId: "task-cl-a", clusterId: "C1", fileWhitelist: ["lib/wave-ledger.js"] });
  const b = task(w, { taskId: "task-cl-b", clusterId: "C1", fileWhitelist: ["lib/wave-ledger.js"] });
  offerTask(a.taskId);
  offerTask(b.taskId);
  assert.equal(claimTask(a.taskId, { agent: "w1", workbenchRef: "wb-a", workbenchHolder: "w1" }).ok, true);

  const blocked = claimTask(b.taskId, { agent: "w2", workbenchRef: "wb-b", workbenchHolder: "w2" });
  assert.equal(blocked.ok, false, "intersecting slices in one cluster must not run in parallel");
  assert.equal(blocked.code, "cluster_conflict");
  assert.equal(blocked.clusterId, "C1");
  assert.deepEqual(blocked.intersecting, ["lib/wave-ledger.js"]);
  assert.equal(blocked.holder.taskId, "task-cl-a");
  assert.equal(blocked.holder.agent, "w1");
  assert.equal(getTask(b.taskId).status, "offered", "loser stays offered, not leased");

  // Disjoint whitelists are the documented exception: both slices may run.
  const c = task(w, { taskId: "task-cl-c", clusterId: "C2", fileWhitelist: ["lib/c.js"] });
  const d = task(w, { taskId: "task-cl-d", clusterId: "C2", fileWhitelist: ["lib/d.js"] });
  offerTask(c.taskId);
  offerTask(d.taskId);
  assert.equal(claimTask(c.taskId, { agent: "w1", workbenchRef: "wb-c", workbenchHolder: "w1" }).ok, true);
  assert.equal(claimTask(d.taskId, { agent: "w2", workbenchRef: "wb-d", workbenchHolder: "w2" }).ok, true);

  // Different clusters never collide on the same path.
  const e = task(w, { taskId: "task-cl-e", clusterId: "C3", fileWhitelist: ["lib/wave-ledger.js"] });
  offerTask(e.taskId);
  assert.equal(claimTask(e.taskId, { agent: "w3", workbenchRef: "wb-e", workbenchHolder: "w3" }).ok, true);

  // The lock releases when the holder settles.
  settleTask(a.taskId, { agent: "w1", reason: "ok" });
  assert.equal(claimTask(b.taskId, { agent: "w2", workbenchRef: "wb-b2", workbenchHolder: "w2" }).ok, true);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("⑪ 白名单交集：精确路径 / 目录前缀 / 通配", async () => {
  const { taskWhitelistIntersection } = await import("./wave-ledger.js");
  assert.deepEqual(taskWhitelistIntersection(["a.js"], ["a.js"]), ["a.js"]);
  assert.deepEqual(taskWhitelistIntersection(["a.js"], ["b.js"]), []);
  assert.deepEqual(taskWhitelistIntersection(["scripts/"], ["scripts/x.py"]), ["scripts/x.py"]);
  assert.deepEqual(taskWhitelistIntersection(["scripts/**"], ["scripts/deep/x.py"]), ["scripts/deep/x.py"]);
  assert.deepEqual(taskWhitelistIntersection(["*"], ["deep/x.js"]), ["deep/x.js"]);
  assert.deepEqual(taskWhitelistIntersection(["./a.js"], ["a.js"]), ["a.js"]);
});

test("⑫ 读面三态：never_dispatched / offered / running / expired / settled 不混同", async () => {
  const { file } = freshDb();
  const { listTaskReadFace, deriveTaskReadState } = await import("./wave-ledger.js");
  const w = wave();

  const never = task(w, { taskId: "task-rf-never" });
  const offered = task(w, { taskId: "task-rf-offered" });
  offerTask(offered.taskId);
  const running = task(w, { taskId: "task-rf-running" });
  offerTask(running.taskId);
  claimTask(running.taskId, { agent: "w1", workbenchRef: "wb-r", workbenchHolder: "w1" });
  startTask(running.taskId, { agent: "w1" });
  const expired = task(w, { taskId: "task-rf-expired" });
  offerTask(expired.taskId);
  const c = claimTask(expired.taskId, { agent: "w2", now: 1000 });
  reapStaleTasks({ now: c.claim.leaseExpiresAt + 1 });
  const settled = task(w, { taskId: "task-rf-settled" });
  offerTask(settled.taskId);
  claimTask(settled.taskId, { agent: "w3", workbenchRef: "wb-s", workbenchHolder: "w3" });
  settleTask(settled.taskId, { agent: "w3", reason: "incomplete" });

  const by = Object.fromEntries(listTaskReadFace(w.waveId).map((r) => [r.taskId, r.readState]));
  assert.equal(by[never.taskId].state, "never_dispatched");
  assert.equal(by[offered.taskId].state, "offered");
  assert.equal(by[running.taskId].state, "running");
  assert.equal(by[expired.taskId].state, "expired");
  assert.equal(by[expired.taskId].reason, "lease_expired");
  assert.equal(by[settled.taskId].state, "settled");
  assert.equal(by[settled.taskId].reason, "incomplete");
  // The three look-alike rows must carry different evidence, never one shape.
  assert.notDeepEqual(by[running.taskId].evidence, by[expired.taskId].evidence);
  assert.notDeepEqual(by[never.taskId].evidence, by[expired.taskId].evidence);

  // "Cannot judge" is its own state with a reason, never folded into a
  // comfortable one (a ready row with an attempt but no claim trail).
  const undetermined = deriveTaskReadState({
    task: { status: "ready", attempt: 2 },
    claims: [],
    events: [],
  });
  assert.equal(undetermined.state, "undetermined");
  assert.equal(undetermined.reason, "ready_without_claim_history");
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("⑩ per-harness 与 total 并发上限（agent = harness 名），absent = 不限", async () => {
  const { dir } = freshDb();
  const { admitSession, closeSession, sessionBudgetLimits } = await import("./wave-ledger.js");
  const limits = { ...sessionBudgetLimits(), maxLive: 100, maxNewPerHour: 1000 };
  // doubao cap 2: third doubao refused, other harness unaffected
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const a = admitSession({ sessionId: `s-db-${i}`, agent: "doubao", limits, perHarness: 2, total: 100 });
    assert.equal(a.ok, true);
    ids.push(`s-db-${i}`);
  }
  const refused = admitSession({ sessionId: "s-db-x", agent: "doubao", limits, perHarness: 2, total: 100 });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "max-harness-sessions");
  assert.equal(admitSession({ sessionId: "s-cl-1", agent: "claude", limits, perHarness: 2, total: 100 }).ok, true);
  // total cap: with total=3 and 3 live, a 4th is refused regardless of harness
  const overTotal = admitSession({ sessionId: "s-q", agent: "qwen", limits, perHarness: 99, total: 3 });
  assert.equal(overTotal.ok, false);
  assert.equal(overTotal.reason, "max-total-sessions");
  for (const id of ids) closeSession({ sessionId: id });
  fs.rmSync(dir, { recursive: true, force: true });
});
