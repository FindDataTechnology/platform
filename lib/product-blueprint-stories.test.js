// lib/product-blueprint-stories.js 的单测（S-mobile-control-plane-read A1 的服务端一半）。
//
// 钉住四件最容易糊掉的事：
//   • 没写 status 的故事是 unknown，不会被默认成 ready；
//   • 读不懂的 YAML / 没有 id 的故事进 errors，不被静默丢弃；
//   • 目录不存在 = absent=true（不是 0 条故事）；空的故事数组 = absent=false 的真 0；
//   • 真实仓里的 mobile-clients 蓝图能被读成行，且条数与 yaml 一致。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_BLUEPRINTS_ROOT, PRODUCT_BLUEPRINTS_SCHEMA, listBlueprintStories, summarizeStoryRows } from "./product-blueprint-stories.js";

const GOOD = `schema: product-blueprint/v1
version: 7
updated: 2026-12-30
title: 样例蓝图
user_stories:
  - id: S-a
    as_a: 手机使用者
    i_want: 看到故事状态
    so_that: 不用回桌面
    status: ready
    roles: [R-field]
    domains: [yizuo-platform]
    acceptance:
      - id: A1
        given: g
        when: w
        then: t
      - id: A2
        given: g
        when: w
        then: t
  - id: S-b
    as_a: 手机使用者
    i_want: 没写状态也要能读
    so_that: 不会被默认成 ready
    acceptance:
      - id: A1
        given: g
        when: w
        then: t
  - id: S-c
    as_a: 手机使用者
    i_want: 已验收的故事
    so_that: 能数清楚
    status: verified
    verdict: pass
    acceptance:
      - id: A1
        given: g
        when: w
        then: t
`;

const OTHER_SCHEMA = `schema: something-else/v1
version: 1
user_stories:
  - id: S-x
    status: ready
`;

function fixtureDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "bp-stories-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return dir;
}

test("rows keep declared status, and a story with no status is unknown (never ready)", () => {
  const report = listBlueprintStories({ root: fixtureDir({ "sample.yaml": GOOD }), generatedAt: "2026-12-30T00:00:00.000Z" });
  assert.equal(report.schema, PRODUCT_BLUEPRINTS_SCHEMA);
  assert.equal(report.absent, false);
  assert.deepEqual(
    report.stories.map((s) => [s.id, s.status, s.statusDeclared, s.statusKnown, s.acceptanceCount, s.verdict]),
    [
      ["S-a", "ready", true, true, 2, null],
      ["S-b", "unknown", false, false, 1, null],
      ["S-c", "verified", true, true, 1, "pass"],
    ],
  );
  assert.deepEqual(
    [report.summary.stories, report.summary.ready, report.summary.verified, report.summary.unknown, report.summary.undeclared],
    [3, 1, 1, 1, 1],
  );
  assert.equal(report.blueprints[0].version, 7);
  // 裸日期被 YAML 读成 Date，也要落成 2026-12-30，而不是 null。
  assert.equal(report.blueprints[0].updated, "2026-12-30");
  assert.equal(report.blueprints[0].storyCount, 3);
  assert.equal(report.blueprints[0].done, 1);
});

test("unreadable YAML and wrong schema are reported, not silently dropped", () => {
  const dir = fixtureDir({ "broken.yaml": "schema: product-blueprint/v1\nuser_stories: [\n", "other.yaml": OTHER_SCHEMA });
  const report = listBlueprintStories({ root: dir });
  const codes = report.errors.map((e) => e.code).sort();
  assert.deepEqual(codes, ["BLUEPRINT_SCHEMA_UNEXPECTED", "BLUEPRINT_YAML_UNREADABLE"]);
  assert.equal(report.stories.length, 0);
  assert.equal(report.blueprints.length, 2);
  assert.ok(report.blueprints.every((b) => typeof b.error === "string" && b.error.length > 0));
});

test("a story without an id is reported, and does not become a nameless row", () => {
  const dir = fixtureDir({
    "sample.yaml": `schema: product-blueprint/v1\nversion: 1\nuser_stories:\n  - as_a: 手机使用者\n    status: ready\n`,
  });
  const report = listBlueprintStories({ root: dir });
  assert.equal(report.stories.length, 0);
  assert.deepEqual(report.errors.map((e) => e.code), ["STORY_ID_MISSING"]);
});

test("missing directory is absent=true with a null digest, not a zero story count", () => {
  const report = listBlueprintStories({ root: path.join(tmpdir(), "bp-does-not-exist-xyz") });
  assert.equal(report.absent, true);
  assert.deepEqual(report.stories, []);
  assert.deepEqual(report.errors.map((e) => e.code), ["BLUEPRINTS_ROOT_UNREADABLE"]);
  assert.equal(report.summary.stories, 0);
});

test("?blueprint= narrows the read to one file", () => {
  const dir = fixtureDir({ "a.yaml": GOOD, "b.yaml": GOOD.replace(/S-/g, "T-") });
  const all = listBlueprintStories({ root: dir });
  assert.deepEqual(all.blueprints.map((b) => b.id), ["a", "b"]);
  assert.equal(all.stories.length, 6);
  const one = listBlueprintStories({ root: dir, blueprint: "b" });
  assert.deepEqual(one.blueprints.map((b) => b.id), ["b"]);
  assert.deepEqual(one.stories.map((s) => s.id), ["T-a", "T-b", "T-c"]);
  assert.ok(one.stories.every((s) => s.blueprint === "b"));
});

test("summarizeStoryRows counts unknown separately from ready", () => {
  const digest = summarizeStoryRows([{ status: "ready" }, { status: "unknown" }, { status: "" }, { statusDeclared: false }], 2);
  assert.deepEqual(digest, { blueprints: 2, stories: 4, byStatus: { ready: 1, unknown: 3 }, verified: 0, ready: 1, unknown: 3, undeclared: 1 });
});

test("the repo's own mobile-clients blueprint reads end to end", () => {
  const report = listBlueprintStories({ root: DEFAULT_BLUEPRINTS_ROOT, blueprint: "mobile-clients" });
  assert.equal(report.absent, false);
  assert.equal(report.blueprints.length, 1);
  assert.deepEqual(report.errors, []);
  const doc = report.blueprints[0];
  assert.ok(doc.version >= 5, "mobile-clients 蓝图版本应 >= 5");
  assert.ok(doc.storyCount >= 13, `mobile-clients 故事应 >= 13，实得 ${doc.storyCount}`);
  assert.equal(report.stories.length, doc.storyCount);
  // Older stories use the S-* convention; the domain-orchestration stories added later
  // (us-mobile-clients-*) are referenced by verification bindings under their own ids,
  // so the invariant is "every story has a unique id and at least one acceptance".
  assert.ok(report.stories.every((s) => typeof s.id === "string" && s.id.trim().length > 0 && s.acceptanceIds.length > 0));
  assert.equal(new Set(report.stories.map((s) => s.id)).size, report.stories.length, "story ids are unique");
  assert.equal(report.summary.undeclared, 0, "蓝图里的故事都必须显式写 status");
});
