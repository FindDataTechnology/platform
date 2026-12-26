import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAlignReport,
  contractHashForStories,
  evaluateChangeAlignment,
  isBlockingDisposition,
  planDirection,
  storyExemptionFromProposalText,
  storyIdsOfChange,
  storyMapOfBlueprints,
  storiesFromProposalText,
} from "./direction-evolution.js";
import { storyContractHash } from "./blueprint-rules.js";

// biome-ignore-all lint/suspicious/noThenProperty: Gherkin fixtures, not thenables

function story(id, overrides = {}) {
  return {
    id,
    as_a: "产品拥有者",
    i_want: `能力 ${id}`,
    so_that: "可以稳定验收",
    status: "ready",
    // biome-ignore lint/suspicious/noThenProperty: Gherkin scenario segment
    acceptance: [{ id: "A1", given: "给定输入", when: "执行命令", then: "返回成功" }],
    ...overrides,
  };
}

function change(id, overrides = {}) {
  return {
    change_id: id,
    phase: "planned",
    blueprint_id: null,
    intent: "---\nstories: [\"s-active\"]\n---\n# p",
    acceptance: {},
    disposition: null,
    target_story_hash: null,
    ...overrides,
  };
}

test("storiesFromProposalText parses inline and block frontmatter", () => {
  assert.deepEqual(storiesFromProposalText('---\nstories: ["a", "b"]\n---\n'), ["a", "b"]);
  assert.deepEqual(storiesFromProposalText("---\nstories:\n  - a\n  - 'b'\nother: x\n---\n"), ["a", "b"]);
  assert.deepEqual(storiesFromProposalText("no frontmatter"), []);
});

test("storyIdsOfChange prefers explicit stories, then intent frontmatter, then blueprint_id", () => {
  assert.deepEqual(storyIdsOfChange({ stories: ["x"], intent: "---\nstories: [y]\n---", blueprint_id: "z" }), ["x"]);
  assert.deepEqual(storyIdsOfChange({ intent: "---\nstories: [y]\n---", blueprint_id: "z" }), ["y"]);
  assert.deepEqual(storyIdsOfChange({ blueprint_id: "z" }), ["z"]);
  assert.deepEqual(storyIdsOfChange({}), []);
});

test("storyMapOfBlueprints flattens multiple docs/rows", () => {
  const map = storyMapOfBlueprints([{ doc: { user_stories: [story("a")] } }, { user_stories: [story("b")] }]);
  assert.deepEqual([...map.keys()], ["a", "b"]);
});

test("contract hash is order-independent across story ids and changes with acceptance", () => {
  const stories = new Map([["a", story("a")], ["b", story("b")]]);
  const h1 = contractHashForStories(["a", "b"], stories);
  assert.equal(h1, contractHashForStories(["b", "a"], stories));
  assert.notEqual(h1, contractHashForStories(["a"], stories));
  // biome-ignore lint/suspicious/noThenProperty: Gherkin scenario segment
  const changedScenario = { id: "A1", given: "x", when: "y", then: "z" };
  const changed = new Map([["a", story("a", { acceptance: [changedScenario] })], ["b", story("b")]]);
  assert.notEqual(h1, contractHashForStories(["a", "b"], changed));
  assert.equal(h1.includes(storyContractHash(stories.get("a"))), false);
});

test("evaluateChangeAlignment: active + unpinned warns, active + pinned ok", () => {
  const stories = new Map([["s-active", story("s-active")]]);
  const unpinned = evaluateChangeAlignment({ change: change("c1"), storiesById: stories });
  assert.equal(unpinned.status, "ok");
  assert.deepEqual(unpinned.errors, []);
  assert.deepEqual(unpinned.warnings.map((w) => w.code), ["STORY_HASH_UNPINNED"]);
  assert.equal(unpinned.recommended, "keep");

  const pinned = evaluateChangeAlignment({
    change: change("c2", { target_story_hash: contractHashForStories(["s-active"], stories) }),
    storiesById: stories,
  });
  assert.equal(pinned.status, "ok");
  assert.deepEqual(pinned.warnings, []);
  assert.equal(pinned.recommended, "keep");
});

test("evaluateChangeAlignment: retired / superseded / missing story are stale", () => {
  const stories = new Map([
    ["s-retired", story("s-retired", { lifecycle: "retired" })],
    ["s-old", story("s-old", { lifecycle: "superseded", superseded_by: "s-new" })],
    ["s-new", story("s-new")],
  ]);
  const retired = evaluateChangeAlignment({ change: change("c", { blueprint_id: "s-retired", intent: "---\nstories: []\n---" }), storiesById: stories });
  assert.equal(retired.status, "stale");
  assert.equal(retired.errors[0].code, "STORY_RETIRED");
  assert.equal(retired.recommended, "cancelled");

  const superseded = evaluateChangeAlignment({ change: change("c", { blueprint_id: "s-old", intent: "---\nstories: []\n---" }), storiesById: stories });
  assert.equal(superseded.errors[0].code, "STORY_SUPERSEDED");
  assert.equal(superseded.recommended, "cancelled");

  const missing = evaluateChangeAlignment({ change: change("c", { blueprint_id: "ghost", intent: "---\nstories: []\n---" }), storiesById: stories });
  assert.equal(missing.errors[0].code, "STORY_MISSING");
  assert.equal(missing.recommended, "quarantine");

  const unlinked = evaluateChangeAlignment({ change: change("c", { intent: "" }), storiesById: stories });
  assert.equal(unlinked.errors[0].code, "STORY_UNLINKED");
  assert.equal(unlinked.recommended, "quarantine");
});

test("story: none 豁免（story-change-relation 合法形态）不判 STORY_UNLINKED，可 keep", () => {
  const stories = new Map([["s-active", story("s-active")]]);
  const exemptIntent = "---\nstory: none\nstory_exempt_reason: \"纯基础设施：机制面\"\n---\n# Proposal";
  assert.deepEqual(storyExemptionFromProposalText(exemptIntent), { reason: "纯基础设施：机制面" });
  assert.equal(storyExemptionFromProposalText("---\nstory: none\n---\n"), null);
  assert.equal(storyExemptionFromProposalText("no frontmatter"), null);

  const res = evaluateChangeAlignment({ change: change("c", { intent: exemptIntent }), storiesById: stories });
  assert.equal(res.status, "ok");
  assert.equal(res.errors.length, 0);
  assert.ok(res.warnings.some((w) => w.code === "STORY_EXEMPT"));
  assert.equal(res.recommended, "keep");

  // 无理由的 story: none 不算豁免，仍按未挂 story 处理
  const noReason = evaluateChangeAlignment({ change: change("c", { intent: "---\nstory: none\n---\n" }), storiesById: stories });
  assert.equal(noReason.errors[0].code, "STORY_UNLINKED");
});

test("execution-plan/1 change 由 goal 契约驱动，不因 blueprint_id 不是 story 被方向门拦下", () => {
  const stories = new Map([["s-active", story("s-active")]]);
  const planRow = change("plan-run-command-plan", {
    blueprint_id: "plan-run-command",
    intent: "[AI 执行计划 plan-run-command-plan] 给 facet plan 增加 run 子命令",
    acceptance: {
      tasks: [{ taskId: "c1", role: "implement" }],
      meta: { source: "execution-plan/1", planId: "plan-run-command-plan", goalId: "plan-run-command" },
    },
  });
  const res = evaluateChangeAlignment({ change: planRow, storiesById: stories });
  assert.equal(res.status, "ok");
  assert.equal(res.errors.length, 0);
  assert.ok(res.warnings.some((w) => w.code === "STORY_EXEMPT"));
  assert.equal(res.recommended, "keep");
});

test("evaluateChangeAlignment: changed contract hash quarantines", () => {
  const stories = new Map([["s", story("s")]]);
  const oldHash = contractHashForStories(["s"], stories);
  // biome-ignore lint/suspicious/noThenProperty: Gherkin scenario segment
  const newScenario = { id: "A1", given: "新", when: "新", then: "新" };
  stories.set("s", story("s", { acceptance: [newScenario] }));
  const res = evaluateChangeAlignment({
    change: change("c", { blueprint_id: "s", intent: "---\nstories: [s]\n---", target_story_hash: oldHash }),
    storiesById: stories,
  });
  assert.equal(res.status, "stale");
  assert.ok(res.errors.some((e) => e.code === "STORY_CONTRACT_CHANGED"));
  assert.equal(res.recommended, "quarantine");
});

test("evaluateChangeAlignment: disposition gates + terminal rows", () => {
  const stories = new Map([["s-active", story("s-active")]]);
  const h = contractHashForStories(["s-active"], stories);
  const q = evaluateChangeAlignment({ change: change("c", { disposition: "quarantine", target_story_hash: h }), storiesById: stories });
  assert.equal(q.status, "quarantined");
  assert.equal(q.errors[0].code, "CHANGE_QUARANTINED");
  assert.equal(isBlockingDisposition(q.disposition), true);

  const mismatch = evaluateChangeAlignment({ change: change("c", { disposition: "cancelled", target_story_hash: h }), storiesById: stories });
  assert.ok(mismatch.errors.some((e) => e.code === "DISPOSITION_PHASE_MISMATCH"));

  const cancelled = evaluateChangeAlignment({ change: change("c", { phase: "cancelled", disposition: "cancelled" }), storiesById: stories });
  assert.equal(cancelled.status, "terminal");
  assert.equal(cancelled.recommended, null);

  const bad = evaluateChangeAlignment({ change: change("c", { disposition: "bogus" }), storiesById: stories });
  assert.ok(bad.errors.some((e) => e.code === "DISPOSITION_INVALID"));
});

test("buildAlignReport + planDirection produce counts and directory orphans", () => {
  const stories = new Map([
    ["s-active", story("s-active")],
    ["s-retired", story("s-retired", { lifecycle: "retired" })],
  ]);
  const changes = [
    change("c-ok", { blueprint_id: "s-active" }),
    change("c-retired", { blueprint_id: "s-retired", intent: "---\nstories: []\n---" }),
    change("c-done", { phase: "archived", blueprint_id: "s-active" }),
  ];
  const report = buildAlignReport({ changes, storiesById: stories, now: 100 });
  assert.equal(report.counts.checked, 2);
  assert.equal(report.counts.ok, 1);
  assert.equal(report.counts.stale, 1);
  assert.equal(report.ok, false);
  assert.equal(report.strictOk, false);

  const plan = planDirection({ changes, storiesById: stories, activeDirs: ["c-ok", "orphan-dir"], now: 100 });
  assert.equal(plan.schema, "tide-direction-plan/v1");
  assert.equal(plan.counts.keep, 1);
  assert.equal(plan.counts.cancelled, 1);
  assert.deepEqual(plan.dirsWithoutPgRow, ["orphan-dir"]);
  const keep = plan.rows.find((r) => r.changeId === "c-ok");
  assert.ok(keep.targetStoryHash);
  assert.equal(keep.dirExists, true);
});