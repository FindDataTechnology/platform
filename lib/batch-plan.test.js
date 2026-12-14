// lib/batch-plan.test.js —— batchPlanOf / batchHarnessOf 的纯函数红绿对照
// （tide-batch-dispatch 1.1：batch-plan-pure / batch-harness-decision）。
// Run: node --test lib/batch-plan.test.js
import test from "node:test";
import assert from "node:assert/strict";

import { batchPlanOf, batchHarnessOf, isBigCard } from "./batch-plan.js";

/** 最小卡形状（与 server/tide-task-plan.js planCardSpecs 的字段对齐）。 */
function card(over = {}) {
  return {
    id: "1.1",
    taskId: "bl-demo--1.1",
    kind: "implement",
    changeId: "demo",
    repo: "repo-a",
    files: [],
    acceptance: [],
    needs: [],
    harness: null,
    ...over,
  };
}

// tag 让不同卡的假白名单互不冲突（同名 f0.js 会把无关的两卡误判成冲突）
const files = (n, tag = "f") => Array.from({ length: n }, (_, i) => `${tag}${i}.js`);

test("five same-class cards merge into one batch", () => {
  const candidates = [1, 2, 3, 4, 5].map((i) =>
    card({ id: `${i}`, changeId: `ch-${i}`, files: files(i, `c${i}`) })
  );
  const { batches, held } = batchPlanOf(candidates);
  assert.equal(held.length, 0);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].cards.length, 5);
  // 可跨 change：changes 收批内全部 change id
  assert.deepEqual([...batches[0].changes].sort(), ["ch-1", "ch-2", "ch-3", "ch-4", "ch-5"]);
});

test("whitelist-conflicting cards stay in different batches", () => {
  const a = card({ id: "1", files: ["x.js", "a.js"] });
  const b = card({ id: "2", files: ["x.js", "b.js"] }); // 共享 x.js
  const { batches } = batchPlanOf([a, b]);
  assert.equal(batches.length, 2);
  assert.deepEqual(new Set(batches.flatMap((x) => x.cards.map((c) => c.id))), new Set(["1", "2"]));
});

test("different-repo cards stay in different batches", () => {
  const a = card({ id: "1", repo: "repo-a", files: files(1, "a") });
  const b = card({ id: "2", repo: "repo-b", files: files(2, "b") }); // 白名单不冲突但跨仓
  const { batches } = batchPlanOf([a, b]);
  assert.equal(batches.length, 2);
});

test("different-kind cards stay in different batches", () => {
  const imp = card({ id: "1", kind: "implement", files: files(1, "i") });
  const rev = card({ id: "2", kind: "review", files: files(2, "r") });
  const { batches } = batchPlanOf([imp, rev]);
  assert.equal(batches.length, 2);
});

test("batch size cap is injected from the budget parameter", () => {
  const candidates = [1, 2, 3, 4, 5, 6, 7].map((i) => card({ id: `${i}`, files: files(i, `c${i}`) }));
  const { batches } = batchPlanOf(candidates, { maxBatchSize: 2 });
  assert.equal(batches.length, 4); // 7 → [2,2,2,1]
  assert.deepEqual(batches.map((b) => b.cards.length), [2, 2, 2, 1]);
});

test("card whose needs are not yet satisfied is held, not dispatched", () => {
  const one = card({ id: "1" });
  const two = card({ id: "2", needs: ["1"] }); // 依赖仍在候选池
  const { batches, held } = batchPlanOf([one, two]);
  assert.deepEqual(held.map((c) => c.id), ["2"]);
  assert.deepEqual(batches.flatMap((b) => b.cards.map((c) => c.id)), ["1"]);
});

test("card whose needs are satisfied (dep not in pool) merges in", () => {
  const two = card({ id: "2", needs: ["1"] }); // "1" 已完成，不在候选池
  const three = card({ id: "3", files: files(1) });
  const { batches, held } = batchPlanOf([two, three]);
  assert.equal(held.length, 0);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].cards.map((c) => c.id), ["2", "3"]);
});

test("cards declaring different harnesses do not merge", () => {
  const c1 = card({ id: "1", harness: "claude", files: files(1, "c1") });
  const c2 = card({ id: "2", harness: "claude", files: files(2, "c2") });
  const d1 = card({ id: "3", harness: "doubao", files: files(3, "d1") });
  const { batches } = batchPlanOf([c1, c2, d1]);
  assert.equal(batches.length, 2);
  const claude = batches.find((b) => b.harness === "claude");
  assert.deepEqual(claude.cards.map((c) => c.id), ["1", "2"]);
  const doubao = batches.find((b) => b.harness === "doubao");
  assert.deepEqual(doubao.cards.map((c) => c.id), ["3"]);
});

test("batch harness: >50% big cards → claude (majority weight)", () => {
  const big = { acceptance: ["a", "b", "c"], files: files(1) }; // acc>=3 → big
  const small = { acceptance: ["a"], files: [] };
  const batch = { cards: [big, big, big, small, small] }; // 3/5 = 60%
  assert.deepEqual(batchHarnessOf(batch), { harness: "claude", via: "majority" });
});

test("batch harness: ≤50% big cards → doubao", () => {
  const big = { acceptance: ["a", "b", "c"], files: files(1) };
  const small = { acceptance: ["a"], files: [] };
  const batch = { cards: [big, big, small, small, small] }; // 2/5 = 40%
  assert.deepEqual(batchHarnessOf(batch), { harness: "doubao", via: "majority" });
});

test("batch harness: exactly 50% big → doubao (strictly greater than half)", () => {
  const big = { acceptance: ["a", "b", "c"], files: [] };
  const small = { acceptance: ["a"], files: [] };
  const batch = { cards: [big, big, big, small, small, small] }; // 50%
  assert.deepEqual(batchHarnessOf(batch), { harness: "doubao", via: "majority" });
});

test("batch harness: card-level declared wins over batch decision", () => {
  const small = { acceptance: ["a"], files: [] };
  const declared = { ...small, harness: "claude" }; // 全部小卡，但声明 claude
  assert.deepEqual(batchHarnessOf({ cards: [declared, small, small] }), {
    harness: "claude",
    via: "declared",
  });
});

test("batch harness: a batch never mixes declared and majority", () => {
  // 声明不一致的批在 batchPlanOf 层已被拆开；batchHarnessOf 防御性回落 majority
  const c1 = { acceptance: ["a"], files: [], harness: "claude" };
  const c2 = { acceptance: ["a"], files: [], harness: "doubao" };
  assert.deepEqual(batchHarnessOf({ cards: [c1, c2] }), { harness: "doubao", via: "majority" });
});

test("isBigCard boundary: acc>=3 or files>=4", () => {
  assert.equal(isBigCard({ acceptance: ["a", "b", "c"] }), true);
  assert.equal(isBigCard({ acceptance: ["a", "b"] }), false);
  assert.equal(isBigCard({ files: files(4) }), true);
  assert.equal(isBigCard({ files: files(3) }), false);
});

test("declared card anchors a batch even when majority is otherwise small", () => {
  const anchor = card({ id: "1", harness: "claude", files: files(1, "a") });
  const tail = [2, 3].map((i) => card({ id: `${i}`, files: files(i, `t${i}`) })); // 未声明
  const { batches } = batchPlanOf([anchor, ...tail]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].harness, "claude");
  assert.equal(batches[0].via, "declared");
});
