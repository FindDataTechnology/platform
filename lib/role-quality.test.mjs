// 岗位质量读数判据（criterion-must-fire-on-real-data）：夹具按 2026-12-15 真台账
// 事件形状构造（notice: task.claimed.detail.role / task.settled.detail.reason /
// evidenceRef.turnOutcome / evidenceRef.rounds），且每条判据都有一条真实形状的
// 负例证明它会红——只证绿不断言红的测试没有任何判别力。
import test from "node:test";
import assert from "node:assert/strict";
import {
  roleQualityOf,
  qualityAlarms,
  roleQualityRound,
  prevAlarmKeysOf,
  DEFAULT_THRESHOLDS,
} from "./role-quality.mjs";

const claimed = (taskId, role, { attempt = 1, at = 0 } = {}) => ({
  taskId, attempt, kind: "task.claimed", detail: { agent: "backlog-doubao", role }, at,
});
const okSettle = (taskId, { attempt = 1, at = 0, firstVerdict = "converged" } = {}) => ({
  taskId, attempt, kind: "task.settled", at,
  detail: {
    reason: "ok", target: "ready",
    evidenceRef: { rounds: [{ round: 1, verdict: firstVerdict, reason: firstVerdict === "converged" ? "deliverable_observed" : "opening_only_no_deliverable" }] },
  },
});
const incompleteSettle = (taskId, { attempt = 1, at = 0, timeout = false } = {}) => ({
  taskId, attempt, kind: "task.settled", at,
  detail: {
    reason: "incomplete", target: "ready",
    evidenceRef: timeout
      ? { rounds: [{ round: 1, verdict: "not_converged", reason: "turn_timeout" }], turnOutcome: "turn_timeout" }
      : { rounds: [{ round: 1, verdict: "not_converged", reason: "opening_only_no_deliverable" }] },
  },
});

test("roleQualityOf：分母 rounds=settle 数，ok/incomplete/timeout/openingOnly 按 role 聚合", () => {
  const events = [
    claimed("t1", "tide-implementer"), okSettle("t1"),
    claimed("t2", "tide-implementer"), incompleteSettle("t2", { timeout: true }),
    claimed("t3", "tide-implementer"), incompleteSettle("t3"),
    claimed("t4", "tide-verifier"), okSettle("t4"),
  ];
  const { perRole } = roleQualityOf(events, { minRounds: 3 });
  const impl = perRole["tide-implementer"];
  assert.equal(impl.rounds, 3, "分母 = 该 role 的 settle 数");
  assert.equal(impl.ok, 1);
  assert.equal(impl.incomplete, 2);
  assert.equal(impl.timeout, 1);
  assert.equal(impl.openingOnly, 1);
  assert.ok(Math.abs(impl.incompleteRate - 2 / 3) < 1e-9);
  assert.ok(Math.abs(impl.timeoutRate - 1 / 3) < 1e-9);
  assert.equal(impl.insufficient, false, "样本够时不出 insufficient");
  assert.equal(perRole["tide-verifier"].rounds, 1);
  assert.equal(perRole["tide-verifier"].insufficient, true, "1 < minRounds → insufficient");
});

test("roleQualityOf：首轮通过率分母只数有逐轮记录的回合（老形状不按未通过算）", () => {
  const legacy = { taskId: "t5", attempt: 1, kind: "task.settled", at: 0, detail: { reason: "ok" } }; // 无 rounds
  const events = [
    claimed("t1", "r"), okSettle("t1"),
    claimed("t2", "r"), okSettle("t2", { firstVerdict: "not_converged" }),
    claimed("t5", "r"), legacy,
  ];
  const r = roleQualityOf(events, { minRounds: 1 }).perRole.r;
  assert.equal(r.firstRoundEligible, 2, "只有两条 settle 带 rounds");
  assert.equal(r.firstRound, 1);
  assert.ok(Math.abs(r.firstRoundPassRate - 0.5) < 1e-9);
  assert.ok(Math.abs(r.okRate - 1) < 1e-9, "老形状带 reason=ok，仍进 ok 分母(rounds=3)");
});

test("roleQualityOf：小样本 role 标 insufficient 且所有率=null（负例：只给 5 回合不冒充结论）", () => {
  const events = [
    claimed("p1", "tide-proposer"), incompleteSettle("p1"),
    claimed("p2", "tide-proposer"), incompleteSettle("p2"),
  ];
  const p = roleQualityOf(events, { minRounds: 10 }).perRole["tide-proposer"];
  assert.equal(p.rounds, 2);
  assert.equal(p.incomplete, 2, "计数照实");
  assert.equal(p.insufficient, true);
  assert.equal(p.incompleteRate, null);
  assert.equal(p.okRate, null);
  assert.equal(p.firstRoundPassRate, null);
});

test("roleQualityOf：空事件返回空 map 不炸", () => {
  assert.deepEqual(roleQualityOf([]).perRole, {});
  assert.deepEqual(roleQualityOf(undefined).perRole, {});
  assert.deepEqual(roleQualityOf(null, { minRounds: 5 }).perRole, {});
});

test("roleQualityOf：同任务两 attempt 按 attempt 精确归属，不串 role", () => {
  const events = [
    claimed("t1", "tide-reviewer", { attempt: 1, at: 100 }),
    claimed("t1", "tide-verifier", { attempt: 2, at: 200 }),
    okSettle("t1", { attempt: 1, at: 150 }),
    incompleteSettle("t1", { attempt: 2, at: 250 }),
  ];
  const { perRole } = roleQualityOf(events, { minRounds: 1 });
  assert.equal(perRole["tide-reviewer"].rounds, 1);
  assert.equal(perRole["tide-reviewer"].ok, 1);
  assert.equal(perRole["tide-verifier"].rounds, 1);
  assert.equal(perRole["tide-verifier"].incomplete, 1);
});

test("roleQualityOf：无 claim 的 settle 丢弃（不可归属不猜）", () => {
  const { perRole } = roleQualityOf([okSettle("orphan")], { minRounds: 1 });
  assert.deepEqual(perRole, {});
});

test("qualityAlarms：跌破阈值产具名行 {role, metric, value, threshold}", () => {
  const readings = roleQualityOf([
    claimed("a1", "tide-implementer"), incompleteSettle("a1", { timeout: true }),
    claimed("a2", "tide-implementer"), incompleteSettle("a2"),
  ], { minRounds: 1 });
  const alarms = qualityAlarms(readings, { "tide-implementer": { incompleteRate: 0.3, timeoutRate: 0.5 } });
  assert.deepEqual(alarms, [
    { role: "tide-implementer", metric: "incompleteRate", value: 1, threshold: 0.3 },
  ], "incompleteRate=100%>30% 告警；timeoutRate=50% 恰等阈值不告警");
});

test("qualityAlarms：阈值内不产行（负例：全 ok 的 role 零告警）", () => {
  const readings = roleQualityOf([claimed("a1", "tide-implementer"), okSettle("a1")], { minRounds: 1 });
  const alarms = qualityAlarms(readings, DEFAULT_THRESHOLDS);
  assert.deepEqual(alarms, []);
});

test("qualityAlarms：insufficient 的 role 跳过（率是 null 不出假结论）", () => {
  const readings = roleQualityOf([
    claimed("p1", "tide-proposer"), incompleteSettle("p1"),
  ], { minRounds: 10 });
  assert.deepEqual(qualityAlarms(readings, DEFAULT_THRESHOLDS), [], "openingOnlyRate=100% 但样本 1<10 → 不告警");
});

test("qualityAlarms：good-when-high 的率反向判（okRate 跌破才算；持平不告警）", () => {
  const readings = roleQualityOf([claimed("a1", "tide-verifier"), okSettle("a1")], { minRounds: 1 });
  assert.deepEqual(qualityAlarms(readings, { "tide-verifier": { okRate: 0.95 } }), [],
    "okRate=100% ≥95% 不告警");
  assert.equal(qualityAlarms(readings, { "tide-verifier": { okRate: 1 } }).length, 0, "恰等不告警");
  assert.equal(qualityAlarms(readings, { "tide-verifier": { okRate: 1.01 } }).length, 1, "跌破才告警");
});

test("qualityAlarms：未配阈值的 role 不产行", () => {
  const readings = roleQualityOf([claimed("a1", "worker"), incompleteSettle("a1")], { minRounds: 1 });
  assert.deepEqual(qualityAlarms(readings, { "tide-implementer": { incompleteRate: 0.3 } }), []);
});

test("roleQualityRound：行集未变 → silent；变了 → print-and-emit；dry-run 只打印不落账", () => {
  const readings = roleQualityOf([
    claimed("a1", "tide-implementer"), incompleteSettle("a1"),
  ], { minRounds: 1 });
  const first = roleQualityRound({ readings });
  assert.equal(first.action, "print-and-emit");
  assert.equal(first.alarms.length, 1);
  assert.match(first.lines[0], /tide-implementer incompleteRate=100% 越过阈值 30%/);
  const dry = roleQualityRound({ readings, dryRun: true });
  assert.equal(dry.action, "print-only");
  const prev = prevAlarmKeysOf(JSON.stringify({ alarms: first.alarms }));
  assert.equal(roleQualityRound({ readings, prevAlarmKeys: prev }).action, "silent", "同一句告警不刷屏");
  const worse = roleQualityOf([
    claimed("a1", "tide-implementer"), incompleteSettle("a1"),
    claimed("a2", "tide-implementer"), incompleteSettle("a2"),
    claimed("a3", "tide-implementer"), okSettle("a3"),
  ], { minRounds: 1 });
  assert.equal(roleQualityRound({ readings: worse, prevAlarmKeys: prev }).action, "print-and-emit",
    "value 变了（100%→67%）要重新说");
  assert.equal(roleQualityRound({ readings: roleQualityOf([]) }).action, "silent", "无告警不产行");
});

test("prevAlarmKeysOf：坏行/缺行 → []（下拍重说，不静默丢告警）", () => {
  assert.deepEqual(prevAlarmKeysOf("not json"), []);
  assert.deepEqual(prevAlarmKeysOf("{}"), []);
  assert.deepEqual(prevAlarmKeysOf(null), []);
  assert.deepEqual(prevAlarmKeysOf(JSON.stringify({ alarms: [{ role: "r", metric: "m", value: 0.5 }] })), ["r:m:0.500"]);
});

// ── drive 巡检接线（threshold-alarm-wired：函数导出可测，drve 只做 IO）────────
test("roleQualityPatrol（scripts/tide-drive.mjs）：真台账行 → 读数 → 告警行 → emit 恰一次", async () => {
  const { roleQualityPatrol } = await import("../scripts/tide-drive.mjs");
  // 行形状 = roleQualityPatrol 自己发的 SQL 产物（char(9) 分隔），detail 是
  // 真台账形状的 JSON；query 用假面替代 sqlite3。
  const row = (taskId, attempt, kind, at, detail) => [taskId, String(attempt), kind, String(at), JSON.stringify(detail)].join("\t");
  const rows = {
    // 12 条 implementer settle：8 条 incomplete（>30%）→ 必须告警；verifier 全 ok → 不告警
    events: Array.from({ length: 12 }, (_, i) => [
      row(`t${i}`, 1, "task.claimed", 1000 + i * 10, { role: "tide-implementer" }),
      row(`t${i}`, 1, "task.settled", 1005 + i * 10, i < 8
        ? { reason: "incomplete", evidenceRef: { rounds: [{ verdict: "not_converged", reason: "turn_timeout" }] } }
        : { reason: "ok", evidenceRef: { rounds: [{ verdict: "converged", reason: "deliverable_observed" }] } }),
    ]).flat().concat(
      Array.from({ length: 11 }, (_, i) => [
        row(`v${i}`, 1, "task.claimed", 1000 + i * 10, { role: "tide-verifier" }),
        row(`v${i}`, 1, "task.settled", 1005 + i * 10, { reason: "ok", evidenceRef: { rounds: [{ verdict: "converged" }] } }),
      ]).flat(),
    ),
    prev: [],
  };
  const query = (q) => (/kind='drive.role_quality_alarm'/.test(q) ? rows.prev : rows.events);
  const emitted = [];
  const round = roleQualityPatrol({ query, emit: (detail, at) => emitted.push({ detail: JSON.parse(detail), at }), now: 10_000_000 });
  assert.equal(round.action, "print-and-emit");
  assert.equal(round.readings.perRole["tide-implementer"].rounds, 12, "真行解析进读数");
  assert.equal(emitted.length, 1, "告警事件恰一次");
  assert.deepEqual(emitted[0].detail.alarms.map((a) => [a.role, a.metric]), [
    ["tide-implementer", "incompleteRate"],
    ["tide-implementer", "timeoutRate"],
  ], "verifier 100% 不产行；implementer 两率都越线");

  // 负例：上一拍已落同一批告警 → 本拍静默且不再 emit（15s 泵不刷屏）
  const prevKeys = prevAlarmKeysOf(JSON.stringify(emitted[0].detail));
  const again = roleQualityPatrol({ query: (q) => (/kind='drive.role_quality_alarm'/.test(q) ? [JSON.stringify(emitted[0].detail)] : rows.events), emit: () => { throw new Error("must not emit"); }, now: 10_000_000 });
  assert.equal(again.action, "silent");
  // dry-run：只打印不落账
  const dry = roleQualityPatrol({ query, emit: () => { throw new Error("must not emit"); }, dryRun: true, now: 10_000_000 });
  assert.equal(dry.action, "print-only");
  assert.ok(prevKeys.length > 0);
});
