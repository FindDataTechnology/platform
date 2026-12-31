// lib/schedule-shadow-wire.test.mjs —— tide-coordinator-scheduling 1.2 接线红绿对照。
// 验收：shadow-mode-wired（node --test lib/schedule-shadow-wire.test.mjs）。
// 判据源：openspec/changes/tide-coordinator-scheduling/specs/tide-coordinator-scheduling/spec.md
//   Scenario: shadow compares against mechanical order
//   —— TIDE_SCHEDULE_SHADOW=1：每拍 compareSchedule(机械 ranked, 协调岗计划) 并写
//      schedule.shadow wave_event（含一致率与分歧清单）；=0 时不进任何新分支（字节等价）。
//   Scenario: authority requires evidence and can roll back
//   —— TIDE_SCHEDULE_AUTHORITY=coordinator 时 launch 顺序来自计划；默认机械，逐字节等价。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const drive = await import("../scripts/tide-drive.mjs");
const runner = await import("../scripts/tide-run-backlog.mjs");

const plan = (...batches) => ({ batches: batches.map((changes) => ({ changes })) });

// ── 开关面 ──────────────────────────────────────────────────────────────────

test("TIDE_SCHEDULE_SHADOW：只在显式开启词上开；缺省/关词一律关（字节等价负例）", () => {
  assert.equal(drive.scheduleShadowEnabled({}), false);
  for (const v of ["0", "off", "false", "no", "", "disabled"]) {
    assert.equal(drive.scheduleShadowEnabled({ TIDE_SCHEDULE_SHADOW: v }), false, v);
  }
  for (const v of ["1", "on", "true", "yes", " 1 "]) {
    assert.equal(drive.scheduleShadowEnabled({ TIDE_SCHEDULE_SHADOW: v }), true, v);
  }
});

test("TIDE_SCHEDULE_AUTHORITY：只有 coordinator 精确值接管；其余一律机械（回滚面）", () => {
  assert.equal(drive.scheduleAuthorityOf({}), "mechanical");
  assert.equal(drive.scheduleAuthorityOf({ TIDE_SCHEDULE_AUTHORITY: "mechanical" }), "mechanical");
  assert.equal(drive.scheduleAuthorityOf({ TIDE_SCHEDULE_AUTHORITY: " Coordinator " }), "coordinator");
  assert.equal(drive.scheduleAuthorityOf({ TIDE_SCHEDULE_AUTHORITY: "shadow" }), "mechanical");
});

test("计划路径：TIDE_SCHEDULE_PLAN 覆盖，缺省落 ~/.facet/dispatch/schedule-plan.json", () => {
  assert.match(drive.schedulePlanPathOf({}), /\.facet\/dispatch\/schedule-plan\.json$/);
  assert.equal(drive.schedulePlanPathOf({ TIDE_SCHEDULE_PLAN: "/tmp/p.json" }), "/tmp/p.json");
});

// ── 计划读取（协调岗回合的产物面）─────────────────────────────────────────

test("readSchedulePlan：不存在 / 坏 JSON 都不抛，present=false 带可见原因", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sched-wire-"));
  assert.deepEqual(drive.readSchedulePlan(path.join(dir, "absent.json")), { present: false, proposed: null, error: null });
  const bad = path.join(dir, "bad.json");
  writeFileSync(bad, "{not json");
  const r = drive.readSchedulePlan(bad);
  assert.equal(r.present, false);
  assert.equal(r.proposed, null);
  assert.ok(r.error, "坏 JSON 必须带原因，不许静默当缺席");
  const good = path.join(dir, "good.json");
  writeFileSync(good, JSON.stringify(plan(["ch-a"])));
  const g = drive.readSchedulePlan(good);
  assert.equal(g.present, true);
  assert.deepEqual(g.proposed, plan(["ch-a"]));
});

// ── 影子事件（每拍 compare → 可回放 detail）─────────────────────────────────

test("scheduleShadowEventOf：detail 含一致率与分歧清单，可回放；detail 不嵌时间戳（去重靠它）", () => {
  const mechanical = ["ch-a", "ch-b", "ch-c"];
  const proposed = plan(["ch-b", "ch-a"]);
  const ev1 = drive.scheduleShadowEventOf({ mechanical, proposed, planPresent: true, now: 1 });
  const ev2 = drive.scheduleShadowEventOf({ mechanical, proposed, planPresent: true, now: 999 });
  assert.equal(ev1.kind, "schedule.shadow");
  assert.equal(ev1.detail, ev2.detail, "detail 不含时间（否则每拍一行，去重失效）");
  const d = JSON.parse(ev1.detail);
  assert.equal(d.planPresent, true);
  assert.deepEqual(d.mechanical, mechanical);
  assert.deepEqual(d.plan, ["ch-b", "ch-a"]);
  assert.deepEqual(d.disagree.map((x) => x.kind).sort(), ["missing", "order", "order"]);
  assert.equal(d.agreementRate, 0);
  assert.equal(ev1.comparison.agreementRate, 0);
});

test("负例：协调岗计划为空 → 一致率 0 且分歧=全部机械项（不静默通过）", () => {
  const mechanical = ["ch-a", "ch-b"];
  for (const proposed of [null, undefined, { batches: [] }]) {
    const ev = drive.scheduleShadowEventOf({ mechanical, proposed, planPresent: false });
    const d = JSON.parse(ev.detail);
    assert.equal(d.agreementRate, 0);
    assert.equal(d.planPresent, false);
    assert.deepEqual(d.disagree, [
      { changeId: "ch-a", kind: "missing", mechanicalIndex: 0 },
      { changeId: "ch-b", kind: "missing", mechanicalIndex: 1 },
    ]);
  }
});

// ── 事件写入（真 sqlite 跑一遍：SQL 有效 + 同 detail 不重复追加）──────────────

test("buildScheduleShadowInsert：真 sqlite 可执行；同拍同 detail 只落一行（可回放不刷屏）", () => {
  const db = path.join(mkdtempSync(path.join(tmpdir(), "sched-wire-")), "t.db");
  const run = (sql) => execFileSync("sqlite3", [db, sql], { encoding: "utf8" }).trim();
  run("CREATE TABLE wave_events (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, kind TEXT, detail TEXT, at INTEGER);");
  run(drive.buildScheduleShadowInsert({ detail: '{"rate":0.5}', now: 1 }));
  run(drive.buildScheduleShadowInsert({ detail: '{"rate":0.5}', now: 2 }));
  assert.equal(run("SELECT COUNT(*) FROM wave_events WHERE kind='schedule.shadow'"), "1", "同 detail 不许重复追加");
  run(drive.buildScheduleShadowInsert({ detail: '{"rate":1}', now: 3 }));
  assert.equal(run("SELECT COUNT(*) FROM wave_events WHERE kind='schedule.shadow'"), "2", "detail 变化必须落新行");
  assert.equal(run("SELECT wave_id FROM wave_events LIMIT 1"), "drive");
});

// ── 接管开关：launch 顺序来自计划 ───────────────────────────────────────────

const ranked = () => [
  { changeId: "ch-a", mode: "pool" },
  { changeId: "ch-b", mode: "pool" },
  { changeId: "ch-c", mode: "pool" },
  { changeId: "ch-d", mode: "pool" },
];

test("applyScheduleAuthority：计划内项按计划序前置，计划外项保持机械序垫后；对象原样不动", () => {
  const items = ranked();
  const r = drive.applyScheduleAuthority({ ranked: items, plan: plan(["ch-c", "ch-a"]) });
  assert.equal(r.applied, true);
  assert.deepEqual(r.ranked.map((p) => p.changeId), ["ch-c", "ch-a", "ch-b", "ch-d"]);
  for (const p of r.ranked) assert.ok(items.includes(p), "launch 对象必须原样复用，不重造");
});

test("回滚字节等价：plan 缺席 / 机械模式 → 原数组原顺序返回（负例）", () => {
  const items = ranked();
  for (const p of [null, undefined]) {
    const r = drive.applyScheduleAuthority({ ranked: items, plan: p });
    assert.equal(r.applied, false);
    assert.equal(r.ranked, items, "未接管时必须是同一个数组（零新分配）");
    assert.deepEqual(r.ranked.map((x) => x.changeId), ["ch-a", "ch-b", "ch-c", "ch-d"]);
  }
});

test("计划引用非候选 change 或携带立案字段 → 拒绝接管并留可见原因（机械序不动）", () => {
  const items = ranked();
  const ghost = drive.applyScheduleAuthority({ ranked: items, plan: plan(["ch-ghost"]) });
  assert.equal(ghost.applied, false);
  assert.match(ghost.reason, /ch-ghost/);
  const proposer = drive.applyScheduleAuthority({
    ranked: items,
    plan: { batches: [{ changes: ["ch-a"] }], newChanges: ["x"] },
  });
  assert.equal(proposer.applied, false);
  assert.match(proposer.reason, /newChanges/);
  assert.deepEqual(items.map((p) => p.changeId), ["ch-a", "ch-b", "ch-c", "ch-d"]);
});

// ── drive 接线钉（main() 的接线面由源码对拍，纯函数已在上面行为覆盖）──────────

test("drive 接线：影子比较挂在 sliceRound 之后（基准=机械 top-slice）；写 schedule.shadow；两开关都关时零新分支", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../scripts/tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*compareSchedule[^}]*\} from "\.\.\/lib\/schedule-shadow\.mjs"/, "compareSchedule 从 1.1 纯函数模块导入");
  const sliceAt = src.indexOf("const sliced = sliceRound(");
  const plannedAt = src.indexOf("const planned = ramped.planned");
  const shadowAt = src.indexOf("scheduleShadowEnabled(process.env)");
  const shadowCompareAt = src.indexOf("scheduleShadowEventOf({ mechanical: planned");
  assert.ok(sliceAt > 0 && plannedAt > sliceAt && shadowAt > 0, "切片与开关都在");
  assert.ok(shadowCompareAt > plannedAt, "影子比较必须读机械 top-slice（排在 sliceRound 之后）");
  assert.ok(shadowAt < sliceAt, "接管必须排在 sliceRound 之前（顺序改的是 ranked 链表）");
  assert.match(src, /buildScheduleShadowInsert\(\{ detail/, "事件写入走被测的 SQL 构造器");
  assert.match(src, /kind='schedule\.shadow'/, "wave_event kind 必须是 schedule.shadow（verify 卡按 kind LIKE 'schedule.shadow%' 取证）");
  assert.match(src, /scheduleShadowOn \|\| scheduleAuthority === "coordinator"/, "两开关都关 = 不读计划（字节等价负例）");
  assert.match(src, /applyScheduleAuthority\(\{ ranked: dispatchable/, "接管只重排 ranked 链表");
  assert.match(src, /dispatchable\.length = 0;[\s\S]{0,120}dispatchable\.push\(\.\.\.applied/, "接管结果原位替换进 dispatchable（后续过滤保持计划序）");
});

// ── 协调岗提示词（计划的生产侧：--role dispatcher 回合）─────────────────────

test("dispatcherPromptFor：产物=计划文件本身（路径 + validatePlan schema + 不立案边界），不是实施回合", () => {
  const p = runner.dispatcherPromptFor("demo-change", "openspec", { planPath: "/tmp/x/schedule-plan.json" });
  assert.match(p, /\/tmp\/x\/schedule-plan\.json/, "必须给出计划写入路径（drive 读到同一个文件）");
  assert.match(p, /"batches"/, "schema 以 batches 成员为纲（validatePlan 同形）");
  assert.match(p, /newChanges/, "立案字段被点名拒收（proposer 边界）");
  assert.match(p, /tide-drive\.mjs --dry-run --json/, "候选集来自当拍机械排期的 dry-run 输出");
  assert.doesNotMatch(p, /Implement OpenSpec change/, "调度回合不得拿实施岗提示词");
});

test("runner 接线：--role dispatcher 的两条派发路径都走 dispatcherPromptFor", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  assert.match(src, /function dispatcherPromptFor\(/, "提示词构造函数在");
  const hits = src.match(/ROLE === "dispatcher"/g) ?? [];
  assert.ok(hits.length >= 2, `plan 卡与 legacy 卡两条路径都要判 dispatcher 角色，实得 ${hits.length} 处`);
  assert.match(src, /ROLE === "dispatcher"\) \{[\s\S]{0,900}judgePromptForSpec\([^\n]*\) \?\?\s*dispatcherPromptFor\(change/, "plan 卡路径：实施卡拿调度提示词，review/verify 保留本岗判官提示词");
  assert.match(src, /ROLE === "dispatcher"\s*\n\s*\? dispatcherPromptFor/, "legacy 卡路径接线");
  assert.match(src, /process\.env\.TIDE_SCHEDULE_PLAN/, "路径与 drive 同一 env（否则计划写丢）");
});
