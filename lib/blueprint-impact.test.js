// lib/blueprint-impact.test.js — the pure impact face
// (openspec: tide-blueprint-change-impact 2.2; design D1/D2/D4/D5).
// Run: node --test lib/blueprint-impact.test.js
//
// These tests are plain data on purpose: the impact logic must be provable on
// the 8GB lane without a git repo. The CLI edge (git reads, exit codes) is
// pinned separately in scripts/tide-blueprint.test.mjs.

import test from "node:test";
import assert from "node:assert/strict";

import {
  acceptanceIds,
  diffStories,
  impactReport,
  jaccard,
  renameCandidates,
  storyFingerprint,
} from "./blueprint-impact.js";

// ── fixtures ───────────────────────────────────────────────────────────────

const story = (id, { title = `title-${id}`, acceptance = [], ...rest } = {}) => ({
  id,
  title,
  as_a: "求职者",
  i_want: `i-${id}`,
  so_that: `so-${id}`,
  status: "ready",
  acceptance,
  ...rest,
});

// biome-ignore lint/suspicious/noThenProperty: Gherkin vocabulary (given/when/then), not a thenable
const acc = (id) => ({ id, given: "g", when: "w", then: `then-${id}` });
const doc = (stories, extra = {}) => ({ schema: "product-blueprint/v1", version: 1, user_stories: stories, ...extra });

/** The career v6 → v7 shape: three ids renamed, every acceptance id kept. */
function careerPair() {
  const before = doc([
    story("us-h-seeker-choose-path", { acceptance: [acc("acc-h-path-1"), acc("acc-h-path-2")] }),
    story("us-a-seeker-search", { acceptance: [acc("acc-a-search-1")] }),
    story("us-a-fetch-truth", { acceptance: [acc("acc-a-fetch-1")] }),
    story("us-stays-put", { acceptance: [acc("acc-stay-1")] }),
  ]);
  const after = doc([
    story("tnt-0", { acceptance: [acc("acc-h-path-1"), acc("acc-h-path-2")] }),
    story("tnt-1", { acceptance: [acc("acc-a-search-1")] }),
    story("tnt-2", { acceptance: [acc("acc-a-fetch-1")] }),
    story("us-stays-put", { acceptance: [acc("acc-stay-1")] }),
  ]);
  return { before, after };
}

// ── diffStories ────────────────────────────────────────────────────────────

test("diffStories：删/增/改三分，未变的故事不进任何一栏", () => {
  const before = doc([story("keep"), story("old"), story("edit")]);
  const after = doc([story("keep"), story("edit", { i_want: "changed" }), story("new")]);
  assert.deepEqual(diffStories(before, after), { added: ["new"], removed: ["old"], changed: ["edit"] });
});

test("diffStories：无修订时三栏皆空", () => {
  const before = doc([story("a"), story("b")]);
  const after = doc([story("a"), story("b")]);
  assert.deepEqual(diffStories(before, after), { added: [], removed: [], changed: [] });
});

test("storyFingerprint 与键序无关：同一故事换键序仍是同一个指纹", () => {
  // biome-ignore lint/suspicious/noThenProperty: Gherkin vocabulary, not a thenable
  const a = { id: "x", title: "t", acceptance: [{ id: "a1", given: "g", when: "w", then: "z" }] };
  // biome-ignore lint/suspicious/noThenProperty: Gherkin vocabulary, not a thenable
  const b = { acceptance: [{ then: "z", id: "a1", when: "w", given: "g" }], title: "t", id: "x" };
  assert.equal(storyFingerprint(a), storyFingerprint(b));
});

// ── jaccard（复用 storyIdSet / storyIdJaccard，D3） ────────────────────────

test("jaccard：同一集会=1，全换=0，交集/并集按 id 算", () => {
  const a = doc([story("a"), story("b")]);
  const b = doc([story("a"), story("b")]);
  const c = doc([story("x"), story("y")]);
  const half = doc([story("a"), story("c"), story("d")]);
  assert.equal(jaccard(a, b), 1);
  assert.equal(jaccard(a, c), 0);
  // 交集 {a} / 并集 {a,b,c,d} = 1/4
  assert.equal(jaccard(a, half), 0.25);
});

test("acceptanceIds：有作者 id 用 id，没有则按位置退 #N", () => {
  // biome-ignore lint/suspicious/noThenProperty: Gherkin vocabulary, not a thenable
  const s = story("x", { acceptance: [{ id: "acc-1", given: "g", when: "w", then: "z" }, { given: "g", when: "w", then: "z" }] });
  assert.deepEqual(acceptanceIds(s), ["acc-1", "#2"]);
});

// ── renameCandidates（只报候选，不猜，D2） ─────────────────────────────────

test("renameCandidates：共享验收 id 命中，basis 精确到 id 列表（排序）", () => {
  const before = doc([story("us-old", { acceptance: [acc("acc-h-path-2"), acc("acc-h-path-1")] })]);
  const after = doc([story("us-new", { acceptance: [acc("acc-h-path-1"), acc("acc-h-path-2"), acc("acc-extra")] })]);
  assert.deepEqual(renameCandidates(before, after), [
    { from: "us-old", to: "us-new", basis: "acceptance-id:acc-h-path-1,acc-h-path-2" },
  ]);
});

test("renameCandidates：只有标题相同也命中，basis == title", () => {
  const before = doc([story("us-old", { title: "求职者选路", acceptance: [acc("acc-old-1")] })]);
  const after = doc([story("us-new", { title: "求职者选路", acceptance: [acc("acc-new-1")] })]);
  assert.deepEqual(renameCandidates(before, after), [{ from: "us-old", to: "us-new", basis: "title" }]);
});

test("renameCandidates：验收 id 与 title 都不同就不配对（防把无关故事配成一对）", () => {
  const before = doc([story("us-old", { title: "旧标题", acceptance: [acc("acc-old-1")] })]);
  const after = doc([story("us-new", { title: "新标题", acceptance: [acc("acc-new-1")] })]);
  assert.deepEqual(renameCandidates(before, after), []);
});

test("renameCandidates：一对一，不重复使用同一条新增故事", () => {
  const before = doc([
    story("us-old-a", { acceptance: [acc("acc-shared")] }),
    story("us-old-b", { acceptance: [acc("acc-shared")] }),
  ]);
  const after = doc([story("us-new", { acceptance: [acc("acc-shared")] })]);
  const pairs = renameCandidates(before, after);
  assert.equal(pairs.length, 1);
  assert.deepEqual(pairs[0], { from: "us-old-a", to: "us-new", basis: "acceptance-id:acc-shared" });
});

// ── impactReport：故事集差分 ───────────────────────────────────────────────

test("impactReport：三条故事改名 → removed/added 恰为三对旧/新 id，renamedCandidates 三对 acceptance 基", () => {
  const { before, after } = careerPair();
  const report = impactReport({
    from: [{ product: "career", doc: before, rev: "HEAD" }],
    to: [{ product: "career", doc: after, rev: "worktree" }],
  });
  assert.equal(report.verdict, "actionable");
  assert.deepEqual(report.stories.removed, ["us-h-seeker-choose-path", "us-a-seeker-search", "us-a-fetch-truth"]);
  assert.deepEqual(report.stories.added, ["tnt-0", "tnt-1", "tnt-2"]);
  assert.equal(report.stories.renamedCandidates.length, 3);
  for (const pair of report.stories.renamedCandidates) {
    assert.equal(pair.product, "career");
    assert.match(pair.basis, /^acceptance-id:/);
  }
  // 候选不是结论——报告必须自己说出来。
  assert.ok(report.notes.some((n) => n.includes("候选不是结论")));
});

test("impactReport：--from 与 --to 同一修订 → 三栏空、verdict clean（优先于任何其它判据）", () => {
  const { after } = careerPair();
  const report = impactReport({
    from: [{ product: "career", doc: after, rev: "HEAD" }],
    to: [{ product: "career", doc: after, rev: "worktree" }],
  });
  assert.deepEqual(report.stories.added, []);
  assert.deepEqual(report.stories.removed, []);
  assert.deepEqual(report.stories.changed, []);
  assert.deepEqual(report.changes.dangling, []);
  assert.equal(report.verdict, "clean");
});

test("impactReport：只新增故事不算影响 → removed 空、dangling 空、verdict clean", () => {
  const before = doc([story("us-stays-put")]);
  const after = doc([story("us-stays-put"), story("us-brand-new")]);
  const report = impactReport({
    from: [{ product: "career", doc: before }],
    to: [{ product: "career", doc: after }],
  });
  assert.deepEqual(report.stories.removed, []);
  assert.deepEqual(report.stories.added, ["us-brand-new"]);
  assert.deepEqual(report.changes.dangling, []);
  assert.equal(report.verdict, "clean");
});

test("impactReport：既有故事内容改动进 changed，并判 actionable", () => {
  const before = doc([story("us-x", { acceptance: [acc("acc-1")] })]);
  // biome-ignore lint/suspicious/noThenProperty: Gherkin vocabulary, not a thenable
  const after = doc([story("us-x", { acceptance: [{ ...acc("acc-1"), then: "改严后的判据" }] })]);
  const report = impactReport({ from: [{ product: "p", doc: before }], to: [{ product: "p", doc: after }] });
  assert.deepEqual(report.stories.changed, ["us-x"]);
  assert.equal(report.verdict, "actionable");
});

test("impactReport：版本账差分带 from/to 版本与当前版本 history 声明（信息面，不单独判红）", () => {
  const { before, after } = careerPair();
  const bumped = { ...after, version: 7, history: [{ version: 7, date: "2026-12-12", note: "整段重写：id 全部换成 tnt-*" }] };
  const report = impactReport({ from: [{ product: "career", doc: before }], to: [{ product: "career", doc: bumped }] });
  assert.equal(report.versions[0].bumped, true);
  assert.equal(report.versions[0].historyEntry.declaredRewrite, true);
  // 4 条里 3 条改名、1 条保留：交集 1 / 并集 7。
  assert.equal(report.versions[0].jaccard, 1 / 7);
});

// ── impactReport：悬空关系与两条出口（D4/D5） ─────────────────────────────

test("impactReport：本仓 RELATION_STORY_UNKNOWN 与外仓 FOREIGN warning 都进 dangling，legalExits 点名两条出口", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc([story("us-gone")]) }],
    to: [{ product: "career", doc: doc([]) }],
    relations: {
      errors: [{ code: "RELATION_STORY_UNKNOWN", changeId: "c-local", storyId: "us-gone", message: "两条合法出口：rehang / waive" }],
      warnings: [{ code: "RELATION_STORY_UNKNOWN_FOREIGN", changeId: "c-foreign", storyId: "us-gone", repo: "fd-recruitment-mcp", message: "外仓" }],
    },
  });
  assert.equal(report.changes.dangling.length, 2);
  assert.equal(report.changes.dangling[0].repo, null);
  assert.equal(report.changes.dangling[1].repo, "fd-recruitment-mcp");
  assert.deepEqual(report.changes.legalExits, ["rehang", "waive"]);
  assert.equal(report.verdict, "actionable");
});

test("impactReport：豁免后（relations 无行）→ dangling 空、verdict clean", () => {
  const report = impactReport({
    from: [{ product: "career", doc: doc([story("us-x")]) }],
    to: [{ product: "career", doc: doc([story("us-x")]) }],
    relations: { errors: [], warnings: [] },
  });
  assert.deepEqual(report.changes.dangling, []);
  assert.equal(report.verdict, "clean");
});

test("impactReport：正常关系不误报——其它 code 的 relation 行不进 dangling", () => {
  const report = impactReport({
    from: [{ product: "p", doc: doc([story("us-x")]) }],
    to: [{ product: "p", doc: doc([story("us-x")]) }],
    relations: {
      errors: [{ code: "RELATION_ONE_SIDED", changeId: "c1", storyId: "us-x", message: "单侧" }],
      warnings: [],
    },
  });
  assert.deepEqual(report.changes.dangling, []);
  assert.equal(report.verdict, "clean");
});

// ── impactReport：孤儿验收声明 ─────────────────────────────────────────────

test("impactReport：acceptance.yaml 指向已删故事/场景 → orphans 点名，并判 actionable", () => {
  const toDoc = doc([story("us-alive", { acceptance: [acc("acc-1")] })]);
  const report = impactReport({
    from: [{ product: "p", doc: toDoc }],
    to: [{ product: "p", doc: toDoc }],
    acceptanceDecls: [
      {
        changeId: "c1",
        scenarios: [
          { id: "us-gone.acc-1", story: "us-gone", scenario: "acc-1" },
          { id: "us-alive.acc-999", story: "us-alive", scenario: "acc-999" },
          { id: "us-alive.acc-1", story: "us-alive", scenario: "acc-1" },
        ],
      },
    ],
  });
  assert.deepEqual(report.changes.orphans.map((o) => [o.id, o.reason]), [
    ["us-gone.acc-1", "story-missing"],
    ["us-alive.acc-999", "scenario-missing"],
  ]);
  assert.equal(report.verdict, "actionable");
});

test("impactReport：读不到的 acceptance.yaml 与读不到的外仓都进报告，不冒充 clean", () => {
  const report = impactReport({
    from: [{ product: "p", doc: doc([]) }],
    to: [{ product: "p", doc: doc([]) }],
    acceptanceErrors: [{ changeId: "c1", code: "ACCEPTANCE_YAML_INVALID", message: "YAML 解析失败" }],
    unreadableRepos: [{ repo: "fd-x", path: "/nope", error: "not a git repo" }],
  });
  assert.equal(report.changes.acceptanceErrors.length, 1);
  assert.equal(report.changes.unreadableRepos.length, 1);
  assert.equal(report.verdict, "actionable");
});

// ── 纯读：不吃输入、不落盘 ────────────────────────────────────────────────

test("impactReport 纯函数：调用前后输入文档逐字节不变（影响面是读面，D1）", () => {
  const { before, after } = careerPair();
  const fromSnapshot = JSON.stringify(before);
  const toSnapshot = JSON.stringify(after);
  impactReport({
    from: [{ product: "career", doc: before }],
    to: [{ product: "career", doc: after }],
    relations: { errors: [{ code: "RELATION_STORY_UNKNOWN", changeId: "c", storyId: "us-x" }], warnings: [] },
    acceptanceDecls: [{ changeId: "c", scenarios: [{ id: "us-gone.acc-1", story: "us-gone", scenario: "acc-1" }] }],
  });
  assert.equal(JSON.stringify(before), fromSnapshot);
  assert.equal(JSON.stringify(after), toSnapshot);
});

test("impactReport：多产品聚合按 product 归组，stories 三栏不串味", () => {
  const report = impactReport({
    from: [
      { product: "career", doc: doc([story("us-old")]) },
      { product: "tide", doc: doc([story("us-keep")]) },
    ],
    to: [
      { product: "career", doc: doc([story("us-new")]) },
      { product: "tide", doc: doc([story("us-keep"), story("us-added")]) },
    ],
  });
  assert.deepEqual(report.stories.removed, ["us-old"]);
  assert.deepEqual(report.stories.added, ["us-new", "us-added"]);
  assert.equal(report.versions.length, 2);
  assert.deepEqual(report.versions.map((v) => v.product), ["career", "tide"]);
});

test("impactReport：scope 只收窄故事/版本差分，孤儿判定仍看全量 to 语料", () => {
  const other = doc([story("us-other", { acceptance: [acc("acc-other-1")] })]);
  const report = impactReport({
    from: [
      { product: "career", doc: doc([story("us-old")]) },
      { product: "other", doc: other },
    ],
    to: [
      { product: "career", doc: doc([story("us-new")]) },
      { product: "other", doc: other },
    ],
    scope: ["career"],
    acceptanceDecls: [{ changeId: "c1", scenarios: [{ id: "us-other.acc-other-1", story: "us-other", scenario: "acc-other-1" }] }],
  });
  assert.deepEqual(report.stories.removed, ["us-old"]);
  assert.deepEqual(report.versions.map((v) => v.product), ["career"]);
  // 另一产品的活故事不是孤儿——`--product career` 不能把它判死。
  assert.deepEqual(report.changes.orphans, []);
});
