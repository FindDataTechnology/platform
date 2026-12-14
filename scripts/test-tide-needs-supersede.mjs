// tide-legacy-card-supersede 1.1 判据：supersede 后下游 needs 必须放行
// Run: node --test scripts/test-tide-needs-supersede.mjs
//
// 正例：前置 cancelled 且带 task.legacy_card_superseded 事件 → 满足
// 负例：操作员取消（无该事件）→ 不满足（可能工作丢失，不得放行）
// 负例：普通 queued/running → 不满足（既有语义不变）
import test from "node:test";
import assert from "node:assert/strict";
import { makeNeedsSatisfied } from "./tide-run-backlog.mjs";

function readerOf({ tasks = {}, events = {} } = {}) {
  return {
    getTask: (id) => tasks[id] ?? null,
    listTaskEvents: (id) => events[id] ?? [],
    latestGateEvent: () => null,
  };
}

test("正例：cancelled + supersede 事件 → 满足", () => {
  const needs = makeNeedsSatisfied(readerOf({
    tasks: { leg: { taskId: "leg", status: "cancelled" } },
    events: { leg: [{ kind: "task.legacy_card_superseded", detail: { siblings: ["leg--1.1"] } }] },
  }));
  assert.equal(needs("leg", "cancelled"), true);
});

test("负例：操作员取消（无 supersede 事件）→ 不满足", () => {
  const needs = makeNeedsSatisfied(readerOf({
    tasks: { leg: { taskId: "leg", status: "cancelled" } },
    events: { leg: [{ kind: "task.cancelled", detail: { reason: "operator" } }] },
  }));
  assert.equal(needs("leg", "cancelled"), false);
});

test("负例：queued 前置 → 不满足", () => {
  const needs = makeNeedsSatisfied(readerOf({
    tasks: { dep: { taskId: "dep", status: "queued" } },
    events: {},
  }));
  assert.equal(needs("dep", "queued"), false);
});

test("done 前置不受影响 → 满足", () => {
  const needs = makeNeedsSatisfied(readerOf({}));
  assert.equal(needs("anything", "done"), true);
});
