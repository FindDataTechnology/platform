// lib/blueprint-triage.test.js — the pure triage face
// (openspec: blueprint-change-protocol 1.1; proposal「分档判据」+「判据」).
// Run: node --test lib/blueprint-triage.test.js
//
// The fixtures are built by the REAL producer (`impactReport`) rather than by
// hand-writing the report shape: the card's whole risk is that triage consumes a
// shape only its own tests believe in. The CLI edge (git reads, exit codes) is
// pinned separately in scripts/tide-blueprint-triage.test.mjs.

import test from "node:test";
import assert from "node:assert/strict";

import { impactReport } from "./blueprint-impact.js";
import {
  REWRITE_ACTIONS,
  TRIAGE_ACTIONS,
  TRIAGE_GRADES,
  TRIAGE_SCHEMA,
  blueprintTriage,
} from "./blueprint-triage.js";

// ── fixtures ───────────────────────────────────────────────────────────────

/** Gherkin vocabulary (given/when/then), not a thenable. */
const acc = (id, then = `then-${id}`) => ({ id, given: "given", when: "when", then });

const story = (id, { acceptance = [acc(`acc-${id}`)], ...rest } = {}) => ({
  id,
  title: `title-${id}`,
  as_a: "求职者",
  i_want: `i-${id}`,
  so_that: `so-${id}`,
  status: "ready",
  acceptance,
  ...rest,
});

const doc = (stories, extra = {}) => ({ schema: "product-blueprint/v1", version: 1, user_stories: stories, ...extra });

const careerStories = (count) => Array.from({ length: count }, (_, index) => story(`us-${index}`));

/** n of 10 stories re-authored: the B档「改一条 scenario」shape. */
function revised(ids) {
  const before = careerStories(10);
  const after = before.map((row) => (ids.includes(row.id) ? story(row.id, { acceptance: [acc(`acc-${row.id}`, "改过的 then")] }) : row));
  return { before, after };
}

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} !≈ ${expected}`);

// ── 词表（四个动作、三个档位是契约本体） ───────────────────────────────────

test("词表：三档 + 四个动作 + C 档三选一，都从本模块导出给 CLI 用", () => {
  assert.deepEqual([...TRIAGE_GRADES], ["A", "B", "C"]);
  assert.deepEqual([...TRIAGE_ACTIONS], ["recheck", "reattach", "exempt", "retire"]);
  assert.deepEqual([...REWRITE_ACTIONS], ["reattach", "exempt", "retire"]);
  assert.equal(TRIAGE_SCHEMA, "blueprint-triage/v1");
});

// ── A 档：只增故事 ─────────────────────────────────────────────────────────

test("blueprintTriage：只增故事 = A 档，空 dispositions、不要求 change（真 impactReport 形状）", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc(careerStories(10)) }],
    to: [{ product: "career", doc: doc([...careerStories(10), story("us-fresh-a"), story("us-fresh-b")]) }],
  });
  const result = blueprintTriage(report, { storyCount: { before: 10 } });

  assert.equal(result.schema, TRIAGE_SCHEMA);
  assert.equal(result.grade, "A");
  assert.equal(result.requiresChange, false);
  assert.deepEqual(result.dispositions, []);
  assert.equal(result.pending, 0);
  assert.deepEqual(result.reasons, ["additive-only"]);
  assert.equal(result.totals.added, 2);
  assert.equal(result.totals.changed, 0);
  assert.equal(result.totals.removed, 0);
  assert.equal(result.totals.baseline, 10);
  assert.equal(result.totals.churn, 0);
});

// ── B 档：改一条 scenario ──────────────────────────────────────────────────

test("blueprintTriage：改一条 scenario = B 档，载体 change 标 recheck（proposal「B 修订」）", () => {
  const { before, after } = revised(["us-3"]);
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report, {
    storyCount: { before: 10 },
    carriers: [{ changeId: "chg-3", storyIds: ["us-3"] }],
  });

  assert.equal(result.grade, "B");
  assert.equal(result.requiresChange, false);
  assert.deepEqual(result.reasons, ["changed:0.10<0.30"]);
  assert.deepEqual(result.dispositions, [{ changeId: "chg-3", action: "recheck", storyIds: ["us-3"], decided: true }]);
  assert.equal(result.pending, 0);
});

test("blueprintTriage：没有 storyCount 时算不出比例 ≠ 判 A——落 B 并把缺口写进 notes", () => {
  const { before, after } = revised(["us-3"]);
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report, { carriers: [{ changeId: "chg-3", storyIds: ["us-3"] }] });

  assert.equal(result.grade, "B");
  assert.equal(result.totals.churn, null);
  assert.deepEqual(result.reasons, ["changed:churn-unknown"]);
  assert.ok(result.notes.some((line) => line.includes("未提供 storyCount")));
});

test("blueprintTriage：改 2/10 = 20% 仍是 B（比例门槛不能乱开）", () => {
  const { before, after } = revised(["us-2", "us-7"]);
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });
  const result = blueprintTriage(report, { storyCount: { before: 10 } });
  assert.equal(result.grade, "B");
  close(result.totals.churn, 0.2);
});

test("blueprintTriage：改 3/10 = 恰好 30% 触发 C（阈值取 ≥，边界的正例）", () => {
  const { before, after } = revised(["us-2", "us-7", "us-9"]);
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });
  const result = blueprintTriage(report, { storyCount: { before: 10 } });
  assert.equal(result.grade, "C");
  assert.equal(result.requiresChange, true);
  assert.deepEqual(result.reasons, ["churn:0.30>=0.30"]);
});

test("blueprintTriage：只给 after 不算基线——churn 保持 null，按 B 档不误判 C（D2）", () => {
  const { before, after } = revised(["us-2", "us-7", "us-9"]);
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  // 3/10 恰好 30%：若把 to 侧的 10 当基线会误判 C；FROM 侧未知只能落 B（churn-unknown）。
  const result = blueprintTriage(report, { storyCount: { after: 10 } });

  assert.equal(result.totals.baseline, null);
  assert.equal(result.totals.churn, null);
  assert.equal(result.grade, "B");
  assert.deepEqual(result.reasons, ["changed:churn-unknown"]);
});

test("blueprintTriage：分母只取 FROM 侧——新增 10 条不稀释 3/10 的改写信号", () => {
  const { before, after: revisedAfter } = revised(["us-2", "us-7", "us-9"]);
  const additions = Array.from({ length: 10 }, (_, index) => story(`us-add-${index}`));
  const report = impactReport({
    from: [{ product: "career", doc: doc(before) }],
    to: [{ product: "career", doc: doc([...revisedAfter, ...additions]) }],
  });

  // 用 after=20 做分母会算出 3/20=15% 落 B；D2 的基线是 before=10，3/10=30% 仍是 C。
  const result = blueprintTriage(report, { storyCount: { before: 10, after: 20 } });

  assert.equal(result.totals.added, 10);
  assert.equal(result.totals.baseline, 10);
  close(result.totals.churn, 0.3);
  assert.equal(result.grade, "C");
  assert.deepEqual(result.reasons, ["churn:0.30>=0.30"]);
});

// ── C 档：重写硬门 ─────────────────────────────────────────────────────────

test("blueprintTriage：career v1→v4 形态（6 条删、3 条全新）= C，双载体各自三选一待裁决", () => {
  const before = Array.from({ length: 6 }, (_, index) => story(`us-h-${index}`));
  const after = Array.from({ length: 3 }, (_, index) => story(`tnt-${index}`));
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report, {
    storyCount: { before: 6 },
    carriers: [
      { changeId: "chg-choice", storyIds: ["us-h-0", "us-h-1"] },
      { changeId: "chg-retire", storyIds: ["us-h-5"] },
    ],
  });

  assert.equal(result.grade, "C");
  assert.equal(result.requiresChange, true);
  assert.deepEqual(result.reasons, ["removed:us-h-0,us-h-1,us-h-2,us-h-3,us-h-4,us-h-5"]);
  assert.deepEqual(result.dispositions, [
    { changeId: "chg-choice", storyIds: ["us-h-0", "us-h-1"], action: "reattach", decided: false, candidates: [...REWRITE_ACTIONS] },
    { changeId: "chg-retire", storyIds: ["us-h-5"], action: "reattach", decided: false, candidates: [...REWRITE_ACTIONS] },
  ]);
  // 未裁决 = 不得当作通过：pending 数与 exit 2 是同一件事。
  assert.equal(result.pending, 2);
});

test("blueprintTriage(report)：只传报告也能定档 C 且 requiresChange（验收判据的调用形状）", () => {
  const before = Array.from({ length: 6 }, (_, index) => story(`us-h-${index}`));
  const after = Array.from({ length: 3 }, (_, index) => story(`tnt-${index}`));
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report);

  assert.equal(result.grade, "C");
  assert.equal(result.requiresChange, true);
  assert.ok(Array.isArray(result.dispositions));
  assert.equal(result.totals.baseline, null);
  assert.equal(result.totals.removed, 6);
});

test("blueprintTriage：C 档显式裁决后 decided=true，其余仍 pending（不可默认通过）", () => {
  const before = Array.from({ length: 6 }, (_, index) => story(`us-h-${index}`));
  const after = Array.from({ length: 3 }, (_, index) => story(`tnt-${index}`));
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report, {
    carriers: [
      { changeId: "chg-choice", storyIds: ["us-h-0"] },
      { changeId: "chg-retire", storyIds: ["us-h-5"] },
    ],
    choices: { "chg-retire": "retire" },
  });

  assert.deepEqual(result.dispositions, [
    { changeId: "chg-choice", storyIds: ["us-h-0"], action: "reattach", decided: false, candidates: [...REWRITE_ACTIONS] },
    { changeId: "chg-retire", storyIds: ["us-h-5"], action: "retire", decided: true },
  ]);
  assert.equal(result.pending, 1);
});

test("blueprintTriage：C 档乱填裁决动作直接抛（默认通过是这条协议唯一不能犯的错）", () => {
  const before = Array.from({ length: 6 }, (_, index) => story(`us-h-${index}`));
  const after = Array.from({ length: 3 }, (_, index) => story(`tnt-${index}`));
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const options = { carriers: [{ changeId: "chg-a", storyIds: ["us-h-0"] }], choices: { "chg-a": "recheck" } };
  assert.throws(() => blueprintTriage(report, options), /must be adjudicated explicitly/);
  assert.throws(() => blueprintTriage(report, { choices: { "chg-a": "retired" } }), /is not one of reattach\|exempt\|retire/);
});

// ── 负例：rename 候选不得被算成 removed ────────────────────────────────────

test("blueprintTriage：rename 候选覆盖的删除不算删——1 改 4 仍是 B，不是 C（proposal「不做」+ D1）", () => {
  const before = [story("us-a"), story("us-b", { acceptance: [acc("acc-b")] }), story("us-c"), story("us-d")];
  const after = [story("us-a"), story("us-b2", { acceptance: [acc("acc-b")] }), story("us-c"), story("us-d")];
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  // 生产者确实报了「一删一增 + 一对候选」——负例的前提成立才叫负例。
  assert.deepEqual(report.stories.removed, ["us-b"]);
  assert.deepEqual(report.stories.added, ["us-b2"]);
  assert.deepEqual(report.stories.renamedCandidates, [{ product: "career", from: "us-b", to: "us-b2", basis: "acceptance-id:acc-b" }]);

  const result = blueprintTriage(report, {
    storyCount: { before: 4 },
    carriers: [{ changeId: "chg-rename", storyIds: ["us-b"] }],
  });

  assert.equal(result.grade, "B");
  assert.equal(result.totals.removed, 1);
  assert.equal(result.totals.renameCovered, 1);
  assert.equal(result.totals.effectiveRemoved, 0);
  assert.equal(result.totals.effectiveChanged, 1);
  close(result.totals.churn, 0.25);
  assert.deepEqual(result.dispositions, [{ changeId: "chg-rename", action: "recheck", storyIds: ["us-b"], decided: true }]);
});

test("blueprintTriage：载体已改指 rename 的 to 侧也收到 recheck（新旧 id 都在 touched 里）", () => {
  const before = [story("us-a"), story("us-b", { acceptance: [acc("acc-b")] }), story("us-c"), story("us-d")];
  const after = [story("us-a"), story("us-b2", { acceptance: [acc("acc-b")] }), story("us-c"), story("us-d")];
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report, {
    storyCount: { before: 4 },
    carriers: [{ changeId: "chg-moved", storyIds: ["us-b2"] }],
  });

  assert.equal(result.grade, "B");
  assert.deepEqual(result.dispositions, [{ changeId: "chg-moved", action: "recheck", storyIds: ["us-b2"], decided: true }]);
});

// ── 负例（反向）：坏 rename 候选不得把真实删除吞成 B ─────────────────────────

test("blueprintTriage：rename 候选的 to 不在 added 时不得覆盖删除——仍是 C（防误判 B）", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc([story("us-a"), story("us-b"), story("us-c"), story("us-d")]) }],
    to: [{ product: "career", doc: doc([story("us-a"), story("us-c"), story("us-d")]) }],
  });
  // 生产者不会给出这种形状；但纯函数是独立契约面——一条指向「两侧都在」的故事的
  // 过期/伪造候选不能吞掉 us-b 这条真实删除。
  report.stories.renamedCandidates.push({ product: "career", from: "us-b", to: "us-a", basis: "title" });

  assert.deepEqual(report.stories.removed, ["us-b"]);
  assert.deepEqual(report.stories.added, []);
  const result = blueprintTriage(report, { storyCount: { before: 4 } });

  assert.equal(result.totals.renameCovered, 0);
  assert.equal(result.totals.effectiveRemoved, 1);
  assert.equal(result.grade, "C");
  assert.equal(result.requiresChange, true);
  assert.deepEqual(result.reasons, ["removed:us-b"]);
});

test("blueprintTriage：两条候选抢同一个 to 只覆盖一条删除（一一对应，防误判 B）", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc([story("us-a"), story("us-b"), story("us-c"), story("us-d")]) }],
    to: [{ product: "career", doc: doc([story("us-a"), story("us-x")]) }],
  });
  // us-x 只能接一个「改名后」的前身：先到的 us-b 被覆盖，us-c 仍是真实删除。
  report.stories.renamedCandidates.push(
    { product: "career", from: "us-b", to: "us-x", basis: "title" },
    { product: "career", from: "us-c", to: "us-x", basis: "title" },
  );

  const result = blueprintTriage(report, { storyCount: { before: 4 } });

  assert.equal(result.totals.removed, 3);
  assert.equal(result.totals.renameCovered, 1);
  assert.equal(result.totals.effectiveRemoved, 2);
  assert.equal(result.grade, "C");
  assert.deepEqual(result.reasons, ["removed:us-c,us-d"]);
});

test("blueprintTriage：jaccard<0.5 单独也能触发 C——没有 storyCount 时的第二判据（8 改名 / 10）", () => {
  const before = careerStories(10);
  const after = [
    ...Array.from({ length: 8 }, (_, index) => story(`tnt-${index}`, { acceptance: [acc(`acc-us-${index}`)] })),
    story("us-8"),
    story("us-9"),
  ];
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  assert.equal(report.stories.renamedCandidates.length, 8);
  const result = blueprintTriage(report, { carriers: [{ changeId: "chg-mass", storyIds: ["us-0"] }] });

  assert.equal(result.totals.churn, null);
  close(result.totals.similarity, 2 / 18);
  assert.equal(result.grade, "C");
  assert.deepEqual(result.reasons, ["jaccard:0.11<0.50"]);
});

// ── 载体映射：无遗漏、无重复、不越界 ───────────────────────────────────────

test("blueprintTriage：carriers 与 acceptanceDecls 指向同一个 change 时合成一行，storyIds 去重排序", () => {
  const { before, after } = revised(["us-2", "us-7"]);
  const report = impactReport({
    from: [{ product: "career", doc: doc(before) }],
    to: [{ product: "career", doc: doc(after) }],
    acceptanceDecls: [
      { changeId: "chg-x", scenarios: [{ id: "us-2.acc-us-2", story: "us-2", scenario: "acc-us-2" }] },
      { changeId: "chg-x", scenarios: [{ id: "us-2.acc-us-2", story: "us-2", scenario: "acc-us-2" }] },
    ],
  });

  const result = blueprintTriage(report, {
    storyCount: { before: 10 },
    carriers: [{ changeId: "chg-x", storyIds: ["us-7", "us-2"] }],
  });

  assert.deepEqual(result.dispositions, [{ changeId: "chg-x", action: "recheck", storyIds: ["us-2", "us-7"], decided: true }]);
});

test("blueprintTriage：没有故事移动的载体不进 dispositions；多载体按 changeId 排序（确定性）", () => {
  const { before, after } = revised(["us-3"]);
  const report = impactReport({ from: [{ product: "career", doc: doc(before) }], to: [{ product: "career", doc: doc(after) }] });

  const result = blueprintTriage(report, {
    storyCount: { before: 10 },
    carriers: [
      { changeId: "chg-z", storyIds: ["us-3"] },
      { changeId: "chg-still", storyIds: ["us-0"] },
      { changeId: "chg-a", storyIds: ["us-3", "us-4"] },
    ],
  });

  assert.deepEqual(result.dispositions.map((row) => row.changeId), ["chg-a", "chg-z"]);
  assert.deepEqual(result.dispositions[0].storyIds, ["us-3"]);
});

test("blueprintTriage：报告里的悬空关系也算载体（声明过那条边，只是不再解析）", () => {
  const before = Array.from({ length: 3 }, (_, index) => story(`us-${index}`));
  const report = impactReport({
    from: [{ product: "career", doc: doc(before) }],
    to: [{ product: "career", doc: doc([story("us-0")]) }],
    relations: {
      errors: [{ code: "RELATION_STORY_UNKNOWN", changeId: "chg-ghost", storyId: "us-2", message: "悬空" }],
      warnings: [],
    },
  });

  const result = blueprintTriage(report, { storyCount: { before: 3 } });

  assert.equal(result.grade, "C");
  assert.deepEqual(result.dispositions.map((row) => row.changeId), ["chg-ghost"]);
  assert.deepEqual(result.dispositions[0].storyIds, ["us-2"]);
});

// ── residual：既有红不冒充本档处置（D5） ──────────────────────────────────

test("blueprintTriage：A 档 + 既有悬空关系 → 处置仍为空，但 residual 计数不让它消失", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc(careerStories(3)) }],
    to: [{ product: "career", doc: doc([...careerStories(3), story("us-new")]) }],
    relations: {
      errors: [{ code: "RELATION_STORY_UNKNOWN", changeId: "chg-ghost", storyId: "us-ghost", message: "悬空" }],
      warnings: [],
    },
  });

  const result = blueprintTriage(report, { storyCount: 3 });

  assert.equal(result.grade, "A");
  assert.deepEqual(result.dispositions, []);
  assert.deepEqual(result.residual, { dangling: 1, orphans: 0, acceptanceErrors: 0, unreadableRepos: 0 });
  assert.ok(result.notes.some((line) => line.includes("changes --strict")));
});

// ── 空输入与纯函数 ─────────────────────────────────────────────────────────

test("blueprintTriage：两版蓝图一致（空 delta）→ A、零处置、不抛", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc(careerStories(4)) }],
    to: [{ product: "career", doc: doc(careerStories(4)) }],
  });

  const result = blueprintTriage(report, { storyCount: { before: 4, after: 4 } });

  assert.equal(result.grade, "A");
  assert.deepEqual(result.dispositions, []);
  assert.equal(result.totals.churn, 0);
  close(result.totals.similarity, 1);
  assert.equal(result.pending, 0);
});

test("blueprintTriage：没有报告也不炸（CLI 空 delta 的读面）", () => {
  const result = blueprintTriage();
  assert.equal(result.grade, "A");
  assert.deepEqual(result.dispositions, []);
  assert.deepEqual(result.totals, {
    added: 0,
    changed: 0,
    removed: 0,
    renameCovered: 0,
    effectiveChanged: 0,
    effectiveRemoved: 0,
    baseline: null,
    churn: null,
    similarity: null,
  });
});

test("blueprintTriage 纯函数：调用前后输入报告逐字节不变（处置是读面，不改 change）", () => {
  const before = Array.from({ length: 5 }, (_, index) => story(`us-h-${index}`));
  const after = [story("tnt-0"), story("tnt-1")];
  const report = impactReport({
    from: [{ product: "career", doc: doc(before) }],
    to: [{ product: "career", doc: doc(after) }],
    relations: { errors: [{ code: "RELATION_STORY_UNKNOWN", changeId: "chg-ghost", storyId: "us-h-4" }], warnings: [] },
  });
  const snapshot = JSON.stringify(report);

  blueprintTriage(report, {
    storyCount: { before: 5 },
    carriers: [{ changeId: "chg-ghost", storyIds: ["us-h-4"] }],
    choices: { "chg-ghost": "exempt" },
  });

  assert.equal(JSON.stringify(report), snapshot);
});
