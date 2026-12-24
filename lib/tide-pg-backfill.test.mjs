// ── tide-pg-backfill planner 单测（不连 PG / sqlite）────────────────────────
import test from "node:test";
import assert from "node:assert/strict";
import { planChangeBackfill, normalizeTaskRowForPg, TASK_LEDGER_COPY_COLUMNS } from "./tide-pg-backfill.js";

const taskRow = (taskId, over = {}) => ({
  task_id: taskId,
  wave_id: "w1",
  cluster_id: null,
  change_id: "c1",
  repo: "/srv/finddata/fd-memory",
  base_sha: "abc123",
  branch: "drive/c1",
  file_whitelist: '["a"]',
  acceptance: '[{"id":"strict"}]',
  deliverable: "none",
  status: "done",
  attempt: 1,
  priority: 0,
  evidence_ref: null,
  lease_owner: null,
  lease_expires_at: null,
  heartbeat_at: null,
  assign_to: null,
  assign_reason: null,
  card: '{"schema":"run-card/1"}',
  created_at: 100,
  updated_at: 200,
  waiting_reason: null,
  waiting_since: null,
  kind: "implement",
  needs: "[]",
  ...over,
});
const evRow = (id, taskId, at, over = {}) => ({ id, task_id: taskId, attempt: 0, kind: "task.gate", detail: '{"verdict":"pass"}', at, ...over });

test("backfill plan：只挑 PG 缺的 task、只搬它们的事件（按 at,id 排序）、wave 不在 PG 的跳过", () => {
  const tasks = [
    taskRow("t--1.1"),
    taskRow("t--1.2"),
    taskRow("t--2.1", { wave_id: "w-missing" }),
  ];
  const events = [
    evRow(9, "t--1.1", 300, { kind: "task.gate_settled" }),
    evRow(5, "t--1.1", 200, { kind: "task.gate" }),
    evRow(6, "t--1.2", 100, { kind: "task.gate" }),
    evRow(7, "t--2.1", 400, { kind: "task.gate" }), // wave 不在 PG → 它的 task 被跳过，事件也不能进
  ];
  const plan = planChangeBackfill({
    changeId: "c1",
    sqliteTasks: tasks,
    sqliteEvents: events,
    pgTaskIds: [],
    pgWaveIds: ["w1"],
  });
  assert.deepEqual(plan.tasks.map((t) => t.task_id), ["t--1.1", "t--1.2"]);
  assert.deepEqual(plan.events.map((e) => [e.task_id, e.at]), [["t--1.2", 100], ["t--1.1", 200], ["t--1.1", 300]]);
  assert.equal(plan.events[0]._srcId, 6);
  assert.equal(Object.hasOwn(plan.events[0], "id"), false, "sqlite id must not be copied");
  assert.deepEqual(plan.skipped, [{ taskId: "t--2.1", waveId: "w-missing", reason: "wave_not_in_pg" }]);
  assert.deepEqual(plan.counts, {
    sqliteTasks: 3,
    alreadyInPg: 0,
    missing: 3,
    toInsertTasks: 2,
    toInsertEvents: 3,
    eventsForExistingTasks: 0,
    skipped: 1,
  });
});

test("backfill plan：幂等——task 已在 PG 则整行跳过，事件也不重复插", () => {
  const tasks = [taskRow("t--1.1"), taskRow("t--1.2")];
  const events = [evRow(1, "t--1.1", 10), evRow(2, "t--1.2", 20)];
  const plan = planChangeBackfill({
    changeId: "c1",
    sqliteTasks: tasks,
    sqliteEvents: events,
    pgTaskIds: ["t--1.1", "t--1.2"],
    pgWaveIds: ["w1"],
  });
  assert.equal(plan.tasks.length, 0);
  assert.equal(plan.events.length, 0);
  assert.equal(plan.counts.alreadyInPg, 2);
  assert.equal(plan.counts.eventsForExistingTasks, 2);
  assert.equal(plan.skipped.length, 0);
});

test("backfill plan：部分 task 已在 PG 时只补剩下的，已有 task 的事件不重插", () => {
  const tasks = [taskRow("t--1.1"), taskRow("t--1.2")];
  const events = [evRow(1, "t--1.1", 10), evRow(2, "t--1.2", 20)];
  const plan = planChangeBackfill({
    changeId: "c1",
    sqliteTasks: tasks,
    sqliteEvents: events,
    pgTaskIds: ["t--1.1"],
    pgWaveIds: ["w1"],
  });
  assert.deepEqual(plan.tasks.map((t) => t.task_id), ["t--1.2"]);
  assert.deepEqual(plan.events.map((e) => e.task_id), ["t--1.2"]);
  assert.equal(plan.counts.eventsForExistingTasks, 1);
});

test("normalizeTaskRowForPg：NOT NULL 的 jsonb 列 NULL 按 PG 默认值补、evidence_ref 保持 null", () => {
  const r = normalizeTaskRowForPg(taskRow("t", { file_whitelist: null, acceptance: "", card: null, needs: null, evidence_ref: null, attempt: null }));
  assert.equal(r.ok, true);
  assert.equal(r.row.file_whitelist, "[]");
  assert.equal(r.row.acceptance, "[]");
  assert.equal(r.row.card, "{}");
  assert.equal(r.row.needs, "[]");
  assert.equal(r.row.evidence_ref, null);
  assert.equal(r.row.attempt, 0);
  assert.equal(r.row.deliverable, "none");
  for (const col of TASK_LEDGER_COPY_COLUMNS) assert.ok(Object.hasOwn(r.row, col), `missing column ${col}`);
});

test("backfill plan：坏 JSON / 缺必填字段 → 明确 skipped，不塞脏行", () => {
  const tasks = [
    taskRow("t--badjson", { file_whitelist: "{not json" }),
    taskRow("t--norepo", { repo: "" }),
    taskRow("t--good"),
  ];
  const events = [
    evRow(1, "t--good", 10, { detail: "oops{" }),
    evRow(2, "t--good", 20, { kind: null }),
    evRow(3, "t--good", 30),
  ];
  const plan = planChangeBackfill({ changeId: "c1", sqliteTasks: tasks, sqliteEvents: events, pgTaskIds: [], pgWaveIds: ["w1"] });
  assert.deepEqual(plan.tasks.map((t) => t.task_id), ["t--good"]);
  assert.deepEqual(plan.skipped.map((s) => [s.taskId, s.reason]), [
    ["t--badjson", "invalid_json:file_whitelist"],
    ["t--norepo", "missing_required:repo"],
    ["t--good", "event:invalid_json:detail"],
    ["t--good", "event:missing_required:kind"],
  ]);
  assert.deepEqual(plan.events.map((e) => e.at), [30]);
});
const waveRow = (waveId, over = {}) => ({
  wave_id: waveId,
  started_at: 1000,
  capacity: 4,
  wip_limit: 8,
  status: "closed",
  escalation_config: '{"ci-red":"record-and-continue"}',
  closed_at: 1100,
  created_at: 1000,
  updated_at: 1100,
  fleet_id: "tide-backlog",
  change_id: null,
  change_ids: "[]",
  ...over,
});
const claimRow = (id, taskId, over = {}) => ({
  id,
  task_id: taskId,
  attempt: 0,
  agent: "implement#1",
  role: "worker",
  workbench_ref: null,
  workbench_holder: null,
  turn_ref: null,
  status: "closed",
  started_at: 1000,
  heartbeat_at: 1050,
  lease_expires_at: 1300,
  closed_at: 1100,
  close_reason: "done",
  flotilla_session: null,
  flotilla_acp_session: null,
  ...over,
});

test("ledger plan：先补缺失 wave，再补其上 task，随后 events/claims 才跟着进；认不出的 task 的 claim 跳过", async () => {
  const { planLedgerBackfill } = await import("./tide-pg-backfill.js");
  const plan = planLedgerBackfill({
    scope: "all",
    sqliteWaves: [waveRow("w-missing"), waveRow("w-exist")],
    sqliteTasks: [taskRow("t--1.1", { wave_id: "w-missing" }), taskRow("t--1.2", { wave_id: "w-nowhere" })],
    sqliteEvents: [evRow(1, "t--1.1", 10), evRow(2, "t--1.2", 20)],
    sqliteClaims: [claimRow(5, "t--1.1"), claimRow(3, "t--1.1"), claimRow(8, "t--1.2"), claimRow(9, "t--1.1")],
    pgWaveIds: ["w-exist"],
    pgTaskIds: [],
    pgClaimIds: [9],
  });
  assert.deepEqual(plan.waves.map((w) => w.wave_id), ["w-missing"]);
  assert.equal(plan.waves[0].escalation_config, '{"ci-red":"record-and-continue"}');
  assert.deepEqual(plan.tasks.map((t) => t.task_id), ["t--1.1"], "task whose wave was backfilled becomes insertable");
  assert.deepEqual(plan.events.map((e) => e.task_id), ["t--1.1"]);
  assert.deepEqual(plan.claims.map((c) => c.id), [3, 5], "claims ordered by id, claim 9 already in PG skipped");
  assert.deepEqual(plan.skipped, [
    { taskId: "t--1.2", waveId: "w-nowhere", reason: "wave_not_in_pg" },
    { claimId: 8, taskId: "t--1.2", reason: "task_not_in_pg" },
  ]);
  assert.deepEqual(plan.counts, {
    sqliteWaves: 2,
    wavesAlreadyInPg: 1,
    wavesToInsert: 1,
    sqliteTasks: 2,
    tasksAlreadyInPg: 0,
    tasksToInsert: 1,
    eventsToInsert: 1,
    eventsForExistingTasks: 0,
    sqliteClaims: 4,
    claimsAlreadyInPg: 1,
    claimsToInsert: 2,
    skipped: 2,
  });
});

test("ledger plan：删掉 wave 补齐后的幂等态——全在 PG 时 toInsert 全 0", async () => {
  const { planLedgerBackfill } = await import("./tide-pg-backfill.js");
  const plan = planLedgerBackfill({
    scope: "all",
    sqliteWaves: [waveRow("w1")],
    sqliteTasks: [taskRow("t--1.1")],
    sqliteEvents: [evRow(1, "t--1.1", 10)],
    sqliteClaims: [claimRow(5, "t--1.1")],
    pgWaveIds: ["w1"],
    pgTaskIds: ["t--1.1"],
    pgClaimIds: ["5"],
  });
  assert.equal(plan.waves.length + plan.tasks.length + plan.events.length + plan.claims.length, 0);
  assert.equal(plan.counts.eventsForExistingTasks, 1);
  assert.equal(plan.skipped.length, 0);
});

test("normalizeWaveRowForPg / normalizeClaimRowForPg：坏数据明确跳过", async () => {
  const { normalizeWaveRowForPg, normalizeClaimRowForPg } = await import("./tide-pg-backfill.js");
  assert.deepEqual(normalizeWaveRowForPg(waveRow("w", { escalation_config: "oops{" })), { ok: false, reason: "invalid_json:escalation_config" });
  assert.deepEqual(normalizeWaveRowForPg(waveRow("w", { started_at: null })), { ok: false, reason: "missing_required:started_at" });
  const w = normalizeWaveRowForPg(waveRow("w", { status: null, change_ids: null }));
  assert.equal(w.ok, true);
  assert.equal(w.row.status, "open");
  assert.equal(w.row.change_ids, "[]");
  assert.deepEqual(normalizeClaimRowForPg(claimRow(1, "t", { lease_expires_at: null })), { ok: false, reason: "missing_required:lease_expires_at" });
  assert.deepEqual(normalizeClaimRowForPg(claimRow(1, "t", { agent: "" })), { ok: false, reason: "missing_required:agent" });
  const c = normalizeClaimRowForPg(claimRow(7, "t", { role: null, heartbeat_at: null }));
  assert.equal(c.ok, true);
  assert.equal(c.row.role, "worker");
  assert.equal(c.row.heartbeat_at, null);
});
