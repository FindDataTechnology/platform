#!/usr/bin/env node
// tide-card-flow-pipeline 3.3 —— promotion sweep 换段抑制。
// 判据来自 specs/tide-card-flow-pipeline/spec.md「换段分批抑制」：
//   · 同一 change 一次 sweep 最多 1 张卡跨段进入，超出的保持 queued；
//   · 落 tasks.segment_switch_deferred，detail 带 change/segment/被推迟卡 id；
//   · 抑制按 change 计，不跨 change 连坐；同段重派不计入。
// 全部对本仓真函数对拍（不复制一份策略），故判据改了这里就红。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SEGMENT_SWITCH_DEFERRED,
  changeOfCard,
  offerQueuedCards,
  planSegmentSwitchDeferral,
  segmentOfCard,
  segmentSwitchOf,
} from "./tide-run-backlog.mjs";

// 真实台账形状：taskId / kind / needs / changeId / status。
const card = (taskId, kind, needs, changeId, status = "queued") => ({ taskId, kind, needs, changeId, status });

const byId = (tasks) => {
  const map = new Map(tasks.map((t) => [t.taskId, t]));
  return (id) => map.get(id) ?? null;
};

// ── 段识别：merge 卡 kind=review，靠 --merge 后缀 ────────────────────────────
test("segmentOfCard: merge 卡按 --merge 后缀归入 merge 段，不是 review", () => {
  assert.equal(segmentOfCard(card("bl-c--merge", "review", [], "c")), "merge");
  assert.equal(segmentOfCard(card("bl-c--1.1", "implement", [], "c")), "implement");
  assert.equal(segmentOfCard(card("bl-c--1.2", "review", [], "c")), "review");
  assert.equal(segmentOfCard(card("bl-c--2.1", "verify", [], "c")), "verify");
  assert.equal(segmentOfCard(card("bl-c--x", "unknown", [], "c")), null);
});

test("changeOfCard: 台账 changeId 优先，taskId 兜底", () => {
  assert.equal(changeOfCard(card("bl-c--1.1", "implement", [], "c")), "c");
  assert.equal(changeOfCard({ taskId: "bl-c2--1.1", kind: "implement", needs: [] }), "c2");
});

// ── 跨段判定：前进一步算，同段重派不算 ──────────────────────────────────────
test("segmentSwitchOf: implement→review 是跨段，同段 rework 不是", () => {
  const upstream = [
    card("bl-c--1.1", "implement", [], "c", "done"),
    card("bl-c--2.1", "review", ["bl-c--1.1"], "c", "done"),
    card("bl-c--2.2", "review", ["bl-c--2.1"], "c", "done"), // rework，同段
  ];
  const getTask = byId(upstream);
  assert.deepEqual(segmentSwitchOf(card("bl-c--2.3", "review", ["bl-c--1.1"], "c"), getTask), { from: "implement", to: "review" });
  assert.equal(segmentSwitchOf(card("bl-c--2.4", "review", ["bl-c--2.1"], "c"), getTask), null);
  assert.equal(segmentSwitchOf(card("bl-c--1.9", "implement", [], "c"), getTask), null); // 无上游
});

test("segmentSwitchOf: merge 卡从 verify 跨入 merge", () => {
  const upstream = [card("bl-c--2.1", "verify", [], "c", "done")];
  assert.deepEqual(
    segmentSwitchOf(card("bl-c--merge", "review", ["bl-c--2.1"], "c"), byId(upstream)),
    { from: "verify", to: "merge" },
  );
});

// ── Scenario 1：三张 review 同 sweep 齐备，只放 1 张，2 张保持 queued ───────
test("三张 review 同 sweep 齐备，恰好 1 张 admitted，另 2 张 deferred 且事件列全名单", () => {
  const imp = card("bl-c--1.1", "implement", [], "c", "done");
  const reviews = [1, 2, 3].map((n) => card(`bl-c--2.${n}`, "review", ["bl-c--1.1"], "c"));
  const all = [imp, ...reviews];
  const getTask = byId(all);
  const plan = planSegmentSwitchDeferral({ queued: reviews, getTask });

  assert.equal(plan.admitted.length, 1);
  assert.equal(plan.deferred.length, 2);
  assert.deepEqual(plan.deferred.map((d) => d.taskId), ["bl-c--2.2", "bl-c--2.3"]);
  assert.equal(plan.events.length, 1);
  assert.equal(plan.events[0].detail.change, "c");
  assert.equal(plan.events[0].detail.segment, "review");
  assert.deepEqual(plan.events[0].detail.deferred, ["bl-c--2.2", "bl-c--2.3"]);
});

// ── Scenario 2：A 用掉名额不连坐 B ──────────────────────────────────────────
test("change A 已用掉跨段名额，change B 的卡正常进入，不被连坐", () => {
  const aImp = card("bl-a--1.1", "implement", [], "a", "done");
  const bImp = card("bl-b--1.1", "implement", [], "b", "done");
  const aReviews = [1, 2].map((n) => card(`bl-a--2.${n}`, "review", ["bl-a--1.1"], "a"));
  const bReview = card("bl-b--2.1", "review", ["bl-b--1.1"], "b");
  const getTask = byId([aImp, bImp, ...aReviews, bReview]);
  const plan = planSegmentSwitchDeferral({ queued: [...aReviews, bReview], getTask });

  assert.deepEqual(plan.admitted.map((t) => t.taskId), ["bl-a--2.1", "bl-b--2.1"]);
  assert.deepEqual(plan.deferred.map((d) => d.taskId), ["bl-a--2.2"]);
  assert.equal(plan.events.length, 1);
  assert.equal(plan.events[0].detail.change, "a");
  assert.equal(plan.events[0].detail.deferred.length, 1);
});

// ── Scenario 3：同段重派不受 1 张上限 ───────────────────────────────────────
test("同段重派不计入抑制：三张 verify 同段重派全部放行、零事件", () => {
  const review = card("bl-c--2.1", "review", [], "c", "done");
  const reworks = [1, 2, 3].map((n) => card(`bl-c--3.${n}`, "verify", ["bl-c--2.1"], "c"));
  // needs 直接指向同段卡，使其判为同段重派（验证判据不会误伤 rework）。
  const sameSegment = [1, 2, 3].map((n) => {
    const t = card(`bl-c--3.${n}`, "verify", [`bl-c--3.${n === 1 ? 2 : 1}`], "c");
    return t;
  });
  const getTask = byId([review, ...reworks, ...sameSegment]);
  const plan = planSegmentSwitchDeferral({ queued: sameSegment, getTask });

  assert.equal(plan.admitted.length, 3);
  assert.equal(plan.deferred.length, 0);
  assert.equal(plan.events.length, 0);
});

// ── needs 门：未满足的卡不占名额 ────────────────────────────────────────────
test("needs 门未过的跨段卡不占名额，另一个 change 不受影响", () => {
  const imp = card("bl-c--1.1", "implement", [], "c", "done");
  const blocked = card("bl-c--2.1", "review", ["bl-c--missing"], "c"); // 悬空 needs
  const otherImp = card("bl-b--1.1", "implement", [], "b", "done");
  const other = card("bl-b--2.1", "review", ["bl-b--1.1"], "b");
  const getTask = byId([imp, blocked, otherImp, other]);
  const plan = planSegmentSwitchDeferral({
    queued: [blocked, other],
    getTask,
    canOffer: (t) => (t.needs ?? []).every((id) => Boolean(getTask(id))),
  });
  assert.deepEqual(plan.admitted.map((t) => t.taskId), ["bl-c--2.1", "bl-b--2.1"]);
  assert.equal(plan.events.length, 0);
});

// ── 接线：offerQueuedCards 真调用面能把卡截回 queued 并落事件 ───────────────
test("offerQueuedCards: 同一 sweep 的 3 张 review 只 offer 1 张，另 2 张保持 queued 且落事件", () => {
  const imp = card("bl-c--1.1", "implement", [], "c", "done");
  const reviews = [1, 2, 3].map((n) => card(`bl-c--2.${n}`, "review", ["bl-c--1.1"], "c"));
  const all = [imp, ...reviews];
  const getTask = byId(all);
  const offered = [];
  const events = [];
  const result = offerQueuedCards({
    waveId: "w1",
    listTaskLedger: () => reviews,
    getTask,
    needsSatisfied: (id, status) => status === "done",
    offerTask: (taskId) => { offered.push(taskId); return { ok: true }; },
    recordEvent: (taskId, kind, opts) => events.push({ taskId, kind, ...opts }),
  });

  assert.deepEqual(offered, ["bl-c--2.1"]);
  assert.equal(result.offered.length, 1);
  assert.deepEqual(result.deferred, ["bl-c--2.2", "bl-c--2.3"]);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, SEGMENT_SWITCH_DEFERRED);
  assert.equal(events[0].kind, "tasks.segment_switch_deferred");
  assert.deepEqual(events[0].detail.deferred, ["bl-c--2.2", "bl-c--2.3"]);
  // 被推迟的卡从未进入 offerTask，状态在台账侧自然仍是 queued。
  assert.equal(getTask("bl-c--2.2").status, "queued");
  assert.equal(getTask("bl-c--2.3").status, "queued");
});

// ── 判据能在真实形状上变红：无抑制时会全放，有抑制必留 2 张 ────────────────
test("红侧证据：同形状 3 张卡去掉 needs 跨段边则 3 张全 admitted，差别只由判据产生", () => {
  const imp = card("bl-c--1.1", "implement", [], "c", "done");
  const cross = [1, 2, 3].map((n) => card(`bl-c--2.${n}`, "review", ["bl-c--1.1"], "c"));
  const same = [1, 2, 3].map((n) => card(`bl-c--9.${n}`, "review", [], "c"));
  const getTask = byId([imp, ...cross, ...same]);
  const red = planSegmentSwitchDeferral({ queued: cross, getTask });
  const green = planSegmentSwitchDeferral({ queued: same, getTask });
  assert.equal(red.deferred.length, 2, "跨段形状必须真的触发抑制，否则判据恒绿");
  assert.equal(green.deferred.length, 0, "非跨段形状不应触发抑制");
});
