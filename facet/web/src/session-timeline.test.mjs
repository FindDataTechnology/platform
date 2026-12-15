// 会话接力时间线的验收（openspec: facet-multi-agent-surface 1.3，timeline-segments-with-transition-markers）。
//
// 判据由执行给出，而不是靠眼看：
//   · 同一 task 的两段会话 + 中间 task.harness_escalated → 两段 + 中间「换人」标注。
//   · task.rework 标注「回炉」。
//   · 单段会话只出单段、无标注。
//   · 事件序即时间线序：乱序输入按 at 排序。
//   · 负例：没有会话身份的 task.session 不成段；连续同 sessionId 行不刷屏。
//
// 夹具照抄台账 task_events 行的真实形状（{id,taskId,attempt,kind,detail,at}，
// kind 与 detail 的写法见 lib/wave-ledger.js / lib/no-deliverable-escalation.js）。
//
// Run: node --test facet/web/src/session-timeline.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { sessionTimelineOf, ESCALATION_LABEL, REWORK_LABEL } = await import("./session-timeline.ts");

const T0 = 1797000000000;

/** 一条台账事件行。 */
const row = (id, kind, detail, dt = 0, attempt = null) => ({
  id,
  taskId: "bl-chip--1.3",
  attempt,
  kind,
  detail,
  at: T0 + dt,
});

const sessionRow = (id, facetSessionId, dt, attempt = id) =>
  row(id, "task.session", { facetSessionId }, dt, attempt);

const escalatedRow = (id, dt, from = "doubao", to = "claude") =>
  row(id, "task.harness_escalated", { taskId: "bl-chip--1.3", from, to, streak: 2, via: "no-deliverable-escalation", reason: "opening_only_no_deliverable" }, dt);

test("两段会话 + 中间换人事件 → 段、标注「换人」、段（按时间序）", () => {
  const entries = sessionTimelineOf([
    sessionRow(1, "fac-first", 0),
    escalatedRow(2, 30_000),
    sessionRow(3, "fac-second", 60_000, 2),
  ]);

  assert.deepEqual(
    entries.map((e) => e.type),
    ["segment", "marker", "segment"],
    "两段 + 中间一条标注",
  );
  assert.deepEqual(
    entries.map((e) => (e.type === "segment" ? e.sessionId : e.label)),
    ["fac-first", "换人", "fac-second"],
  );

  const marker = entries[1];
  assert.equal(marker.event, "task.harness_escalated");
  assert.equal(marker.label, ESCALATION_LABEL);
  assert.equal(marker.detail.from, "doubao", "标注带着「从谁换到谁」，视图不用回读台账");
  assert.equal(marker.detail.to, "claude");

  assert.equal(entries[0].at, T0);
  assert.equal(entries[2].at, T0 + 60_000);
  assert.equal(entries[2].attempt, 2, "段带 attempt，详情面能指回那一轮");
});

test("rework 事件标注「回炉」", () => {
  const entries = sessionTimelineOf([
    sessionRow(1, "fac-a", 0),
    row(2, "task.rework", { route: "implementer", failing: ["acceptance"], reason: "gate_fail", to: "ready" }, 10_000),
    sessionRow(3, "fac-b", 20_000, 2),
  ]);
  assert.deepEqual(
    entries.map((e) => (e.type === "segment" ? e.sessionId : e.label)),
    ["fac-a", "回炉", "fac-b"],
  );
  assert.equal(entries[1].event, "task.rework");
  assert.equal(entries[1].label, REWORK_LABEL);
});

test("单段会话 → 只出单段、无标注", () => {
  const entries = sessionTimelineOf([sessionRow(1, "fac-only", 0)]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, "segment");
  assert.equal(entries[0].sessionId, "fac-only");
});

test("乱序输入按 at 排序：事件序即时间线序", () => {
  const shuffled = [
    sessionRow(3, "fac-second", 60_000, 2),
    escalatedRow(2, 30_000),
    sessionRow(1, "fac-first", 0),
  ];
  const entries = sessionTimelineOf(shuffled);
  assert.deepEqual(
    entries.map((e) => (e.type === "segment" ? e.sessionId : e.label)),
    ["fac-first", "换人", "fac-second"],
    "输入乱序不改变输出顺序",
  );
  const ats = entries.map((e) => e.at);
  assert.deepEqual(ats, [...ats].sort((a, b) => a - b), "输出严格按 at 升序");
});

test("负例：没有会话身份的 task.session 不成段；连续同 sessionId 不刷屏", () => {
  const noId = sessionTimelineOf([
    row(1, "task.session", {}, 0),
    row(2, "task.session", { acpSessionId: "" }, 5),
  ]);
  assert.deepEqual(noId, [], "三个 id 都没有 → 没有去处，不编一个段出来");

  const sameTwice = sessionTimelineOf([
    sessionRow(1, "fac-dup", 0),
    sessionRow(2, "fac-dup", 10_000),
  ]);
  assert.equal(sameTwice.length, 1, "连续同 id 的两条留痕合成一段");

  const interleaved = sessionTimelineOf([
    sessionRow(1, "fac-x", 0),
    escalatedRow(2, 5_000),
    sessionRow(3, "fac-x", 10_000),
  ]);
  assert.equal(interleaved.length, 3, "中间隔了标注 → 两次进场各占一段，不合并");
});

test("会话身份三级回退：facet → flotilla → acp", () => {
  const entries = sessionTimelineOf([
    row(1, "task.session", { flotillaSessionId: "flo-1" }, 0),
    row(2, "task.session", { acpSessionId: "acp-1" }, 10_000),
    row(3, "task.session", { facetSessionId: "fac-1", flotillaSessionId: "flo-2" }, 20_000),
  ]);
  assert.deepEqual(
    entries.map((e) => e.sessionId),
    ["flo-1", "acp-1", "fac-1"],
    "facet 优先，其次 flotilla，最后 acp（与 server/tide-dispatch 写的 detail 同序）",
  );
});

test("空输入 → []（视图层据此不说有接力）", () => {
  assert.deepEqual(sessionTimelineOf([]), []);
  assert.deepEqual(sessionTimelineOf(null), []);
  assert.deepEqual(sessionTimelineOf(undefined), []);
});
