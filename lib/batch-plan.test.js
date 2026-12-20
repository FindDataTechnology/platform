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

test("five same-class small cards merge into one batch", () => {
  const candidates = [1, 2, 3, 4, 5].map((i) =>
    card({ id: `${i}`, changeId: `ch-${i}`, files: files(Math.min(i, 3), `c${i}`) })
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
  const candidates = [1, 2, 3, 4, 5, 6, 7].map((i) => card({ id: `${i}`, files: files(1, `c${i}`) }));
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

test("batch harness: 大卡占比不再切 claude——缺省走配置优先序（2026-12-19 裁决）", () => {
  const big = { acceptance: ["a", "b", "c"], files: files(1) }; // acc>=3 → big
  const small = { acceptance: ["a"], files: [] };
  const batch = { cards: [big, big, big, small, small] }; // 3/5 = 60% 大卡
  // 旧行为 majority→claude；现行为 default→doubao（体量只影响死线，不影响谁跑）。
  assert.deepEqual(batchHarnessOf(batch), { harness: "doubao-cdp", via: "default" });
  // 调用方注入别的缺省（配置 priority 首位）→ 跟着走。
  assert.deepEqual(batchHarnessOf(batch, { defaultHarness: "codex" }), { harness: "codex", via: "default" });
});

test("batch harness: 小卡批也走缺省 doubao", () => {
  const big = { acceptance: ["a", "b", "c"], files: files(1) };
  const small = { acceptance: ["a"], files: [] };
  const batch = { cards: [big, big, small, small, small] }; // 2/5 = 40%
  assert.deepEqual(batchHarnessOf(batch), { harness: "doubao-cdp", via: "default" });
});

test("batch harness: exactly 50% big → 仍是缺省 doubao（体量不参与决策）", () => {
  const big = { acceptance: ["a", "b", "c"], files: [] };
  const small = { acceptance: ["a"], files: [] };
  const batch = { cards: [big, big, big, small, small, small] }; // 50%
  assert.deepEqual(batchHarnessOf(batch), { harness: "doubao-cdp", via: "default" });
});

test("batch harness: card-level declared wins over batch decision", () => {
  const small = { acceptance: ["a"], files: [] };
  const declared = { ...small, harness: "claude" }; // 全部小卡，但声明 claude
  assert.deepEqual(batchHarnessOf({ cards: [declared, small, small] }), {
    harness: "claude",
    via: "declared",
  });
});

test("batch harness: 声明冲突（防御性）取首个声明，不回落 majority", () => {
  // 声明不一致的批在 batchPlanOf 层已被拆开；直接喂混合批时取首个声明（具名）。
  const c1 = { acceptance: ["a"], files: [], harness: "claude" };
  const c2 = { acceptance: ["a"], files: [], harness: "doubao" };
  assert.deepEqual(batchHarnessOf({ cards: [c1, c2] }), { harness: "claude", via: "declared-conflict" });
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

// ── 输入形状/参数边界钉测：drive 真实卡片可缺省字段（batchCardFor 会产出
//    files:[]、harness:null；读不到计划时元数据全空），这些分支必须真判。 ──

test("empty and falsy candidates yield no batches", () => {
  assert.deepEqual(batchPlanOf(), { batches: [], held: [] });
  const { batches, held } = batchPlanOf([null, undefined, card()]);
  assert.equal(held.length, 0);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].cards.length, 1);
});

test("cards without repo merge under the empty repo key", () => {
  const a = card({ id: "1", files: files(1, "a") });
  const b = card({ id: "2", files: files(2, "b") });
  delete a.repo;
  delete b.repo;
  const { batches } = batchPlanOf([a, b]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].repo, "");
});

test("files-less card conflicts with no one and merges in", () => {
  const withFiles = card({ id: "1", files: ["x.js"] });
  const noFiles = card({ id: "2" });
  delete noFiles.files;
  const { batches } = batchPlanOf([withFiles, noFiles]);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].cards.map((c) => c.id), ["1", "2"]);
});

test("card without needs key is dispatchable", () => {
  const a = card({ id: "1" });
  delete a.needs;
  const { batches, held } = batchPlanOf([a]);
  assert.equal(held.length, 0);
  assert.equal(batches.length, 1);
});

test("needs naming a pool taskId from another change holds the card", () => {
  // taskId 全局唯一：他 change 的卡在池里，按 taskId 必须挡住
  const dep = card({ id: "1.1", changeId: "ch-a", taskId: "bl-ch-a--1.1" });
  const user = card({ id: "2.1", changeId: "ch-b", taskId: "bl-ch-b--2.1", needs: ["bl-ch-a--1.1"] });
  const { batches, held } = batchPlanOf([dep, user]);
  assert.deepEqual(held.map((c) => c.taskId), ["bl-ch-b--2.1"]);
  assert.deepEqual(batches.flatMap((b) => b.cards.map((c) => c.id)), ["1.1"]);
});

test("same bare id in another change does not block needs", () => {
  const other = card({ id: "1", changeId: "ch-a", taskId: "bl-ch-a--1" });
  const mine = card({ id: "2", changeId: "ch-b", taskId: "bl-ch-b--2", needs: ["1"] });
  const { batches, held } = batchPlanOf([other, mine]);
  assert.equal(held.length, 0);
  assert.deepEqual(batches.flatMap((b) => b.cards.map((c) => c.taskId)).sort(), ["bl-ch-a--1", "bl-ch-b--2"]);
});

test("doneTaskIds satisfies needs even while the dep stays in the pool", () => {
  const dep = card({ id: "1" });
  const user = card({ id: "2", needs: ["1"] });
  const { batches, held } = batchPlanOf([dep, user], { doneTaskIds: new Set(["1"]) });
  assert.equal(held.length, 0);
  assert.deepEqual(batches.flatMap((b) => b.cards.map((c) => c.id)).sort(), ["1", "2"]);
});

test("invalid maxBatchSize falls back to cap 5; fractional floors", () => {
  const six = [1, 2, 3, 4, 5, 6].map((i) => card({ id: `${i}`, files: files(1, `z${i}`) }));
  assert.deepEqual(batchPlanOf(six, { maxBatchSize: 0 }).batches.map((b) => b.cards.length), [5, 1]);
  assert.deepEqual(batchPlanOf(six, { maxBatchSize: NaN }).batches.map((b) => b.cards.length), [5, 1]);
  const five = six.slice(0, 5);
  assert.deepEqual(batchPlanOf(five, { maxBatchSize: 2.9 }).batches.map((b) => b.cards.length), [2, 2, 1]);
});

test("batch.changes dedupes and omits cards without changeId", () => {
  const a = card({ id: "1", changeId: "ch-1", files: files(1, "a") });
  const b = card({ id: "2", changeId: "ch-1", files: files(2, "b") });
  const c = card({ id: "3", changeId: "", files: files(3, "c") });
  const { batches } = batchPlanOf([a, b, c]);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].changes, ["ch-1"]);
});

test("batchHarnessOf accepts a bare card array", () => {
  const big = { acceptance: ["a", "b", "c"], files: [] };
  const small = { acceptance: ["a"], files: [] };
  assert.deepEqual(batchHarnessOf([big, big, big, small, small]), { harness: "doubao-cdp", via: "default" });
});

test("batchHarnessOf on an empty or missing batch → doubao by default", () => {
  assert.deepEqual(batchHarnessOf({ cards: [] }), { harness: "doubao-cdp", via: "default" });
  assert.deepEqual(batchHarnessOf(undefined), { harness: "doubao-cdp", via: "default" });
});

test("padded declared harness is trimmed and anchors the batch", () => {
  const a = card({ id: "1", harness: " claude ", files: files(1, "a") });
  const b = card({ id: "2", harness: "claude", files: files(2, "b") });
  const { batches } = batchPlanOf([a, b]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].harness, "claude");
  assert.equal(batches[0].via, "declared");
});

test("non-string harness declaration is ignored", () => {
  const a = card({ id: "1", harness: 42, files: files(1, "a") });
  const b = card({ id: "2", files: files(2, "b") });
  const { batches } = batchPlanOf([a, b]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].via, "default");
});

test("isBigCard tolerates null/empty card", () => {
  assert.equal(isBigCard(null), false);
  assert.equal(isBigCard({}), false);
});


const mk = (id, repo, files) => ({ taskId: `bl-${id}--1.1`, kind: "implement", repo, changeId: id, files, acceptance: ["a"], needs: [], harness: null });
const cards = [mk("ci1", "r1", ["lib/ci-tiering.mjs"]), mk("ci2", "r1", ["scripts/tide-ci-reader.mjs"]), mk("mm1", "r1", ["lib/mattermost-notify.js"])];
const aff = (c) => {
  if ((c.files ?? []).some((f) => /ci-tier|tide-ci-reader/.test(f))) return ["tide-ci"];
  if ((c.files ?? []).some((f) => /mattermost/.test(f))) return ["wire"];
  return ["core"];
};

test("domain-first：同族先并，异族退回同仓兜底并标 axis=project", () => {
  const { batches } = batchPlanOf(cards, { affinityOf: aff, affinityPolicy: "domain-first" });
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].changes.sort(), ["ci1", "ci2", "mm1"]);
  assert.equal(batches[0].axis, "project", "有跨族成员 → 系统兜底轴");
});

test("domain-only：异族绝不并", () => {
  const { batches } = batchPlanOf(cards, { affinityOf: aff, affinityPolicy: "domain-only" });
  const ci = batches.find((b) => b.changes.includes("ci1"));
  assert.deepEqual(ci.changes.sort(), ["ci1", "ci2"]);
  assert.ok(batches.some((b) => b.changes.length === 1 && b.changes[0] === "mm1"));
  for (const b of batches) assert.equal(b.axis, "domain");
});

test("project-only：只看同仓，不看领域", () => {
  const { batches } = batchPlanOf(cards, { affinityOf: aff, affinityPolicy: "project-only" });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].changes.length, 3);
});

test("没有 affinityOf 时退化为纯项目聚批（向后兼容）", () => {
  const { batches } = batchPlanOf(cards.map((c) => ({ ...c })), { affinityOf: null });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].changes.length, 3);
});

test("big cards stand alone and never mix with small cards", () => {
  const smallA = card({ id: "1", changeId: "ch-a", files: files(1, "a") });
  const smallB = card({ id: "2", changeId: "ch-b", files: files(2, "b") });
  const big = card({ id: "3", changeId: "ch-big", files: files(1, "big"), acceptance: ["a", "b", "c"] });
  const { batches } = batchPlanOf([smallA, big, smallB]);
  const bigBatch = batches.find((b) => b.cards.some((c) => c.changeId === "ch-big"));
  assert.equal(bigBatch.cards.length, 1, "big card 必须单独成批");
  assert.equal(bigBatch.size, "big");
  assert.equal(bigBatch.axis, "standalone");
  const smallBatch = batches.find((b) => b.cards.some((c) => c.changeId === "ch-a"));
  assert.deepEqual(smallBatch.changes.sort(), ["ch-a", "ch-b"], "小 change 继续合批");
  assert.equal(smallBatch.cards.some((c) => c.changeId === "ch-big"), false, "大卡不得混进小批");
});

test("two big cards do not merge, even in the same domain and repo", () => {
  const a = card({ id: "1", changeId: "big-a", files: files(4, "a") }); // files≥4 → big
  const b = card({ id: "2", changeId: "big-b", acceptance: ["a", "b", "c"] }); // acc≥3 → big
  const { batches } = batchPlanOf([a, b]);
  assert.equal(batches.length, 2);
  assert.ok(batches.every((x) => x.cards.length === 1 && x.size === "big"));
});
