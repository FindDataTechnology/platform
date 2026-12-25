import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanRepoGaps, GOAL_GAP_SCAN_SCHEMA } from "./goal-loop-scanner.js";

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goal-scan-"));
  write(root, "product-blueprints/alpha.yaml", `
schema: product-blueprint/v1
id: alpha
title: Alpha 产品
uses:
  domains: [demo]
user_stories:
  - id: s-ready
    title: 没有载体的就绪故事
    status: ready
    acceptance:
      - given: a
        when: b
        then: c
  - id: s-draft
    title: 草稿故事
    status: draft
  - id: s-verified
    title: 已验证故事
    status: verified
  - id: s-active
    title: 活跃 change 覆盖
    status: ready
    links:
      changes: [c-active]
  - id: s-archived
    title: 已归档 change 覆盖
    status: ready
    links:
      changes: [c-done]
  - id: s-orphan
    title: 孤立链接故事
    status: ready
    links:
      changes: [c-ghost]
`);
  write(root, "product-blueprints/beta.yaml", `
schema: product-blueprint/v1
id: beta
title: Beta 产品
uses:
  domains: [other]
user_stories:
  - id: b-ready
    title: 其它领域故事
    status: ready
`);
  write(root, "openspec/changes/c-active/tasks.md", `
# tasks
- [x] 1.1 已完成
- [ ] 1.2 做渲染探针
- [ ] 1.3 写运行手册
- [ ] 2.1 补测试
- [ ] 2.2 收尾
`);
  write(root, "openspec/changes/c-active/proposal.md", "---\nstories: [s-active]\n---\n");
  write(root, "openspec/changes/c-closed/tasks.md", "# tasks\n- [x] 1.1 done\n");
  write(root, "openspec/changes/archive/2026-12-01-c-done/proposal.md", "---\nstories: [s-archived]\n---\n");
  return root;
}

test("scanRepoGaps: active changes and story gaps are evidence-backed and deterministic", () => {
  const root = fixtureRepo();
  const scan = scanRepoGaps({ repoRoot: root, limit: 0 });
  assert.equal(scan.schema, GOAL_GAP_SCAN_SCHEMA);
  assert.equal(scan.stats.activeChangesScanned, 2);
  assert.equal(scan.stats.changeGaps, 2);
  assert.equal(scan.stats.storyGaps, 4); // alpha s-ready/s-draft/s-orphan + beta b-ready; verified/active/archived excluded
  assert.equal(scan.stats.blueprintsScanned, 2);
  const ids = scan.candidates.map((c) => c.id);
  assert.deepEqual(new Set(ids), new Set([
    "change:c-active",
    "change:c-closed",
    "story:alpha:s-ready",
    "story:alpha:s-draft",
    "story:alpha:s-orphan",
    "story:beta:b-ready",
  ]));
  // Highest-value candidate first: active change with unchecked tasks.
  assert.equal(ids[0], "change:c-active");
  const active = scan.candidates.find((c) => c.id === "change:c-active");
  assert.match(active.evidence[0], /4 个未勾选任务（1 项已勾）/);
  assert.ok(active.evidence.some((line) => line.includes("做渲染探针")));
  assert.equal(active.metadata.source, "active_change");
  const orphan = scan.candidates.find((c) => c.id === "story:alpha:s-orphan");
  assert.ok(orphan.evidence.some((line) => line.includes("c-ghost")));
  const draft = scan.candidates.find((c) => c.id === "story:alpha:s-draft");
  assert.ok(draft.evidence.some((line) => line.includes("status=draft")));
  // Deterministic across runs.
  const again = scanRepoGaps({ repoRoot: root, limit: 0 });
  assert.deepEqual(again.candidates.map((c) => c.id), ids);
});

test("scanRepoGaps: blueprint/domain filters, includeChanges, excludeIds and limit", () => {
  const root = fixtureRepo();
  const filtered = scanRepoGaps({ repoRoot: root, blueprint: "alpha", domain: "demo", limit: 0 });
  assert.equal(filtered.stats.blueprintsScanned, 1);
  assert.ok(filtered.candidates.every((c) => !c.id.includes(":beta:")));
  assert.ok(filtered.candidates.some((c) => c.id === "story:alpha:s-ready"));
  const otherDomain = scanRepoGaps({ repoRoot: root, domain: "other", scanChanges: false });
  assert.deepEqual(otherDomain.candidates.map((c) => c.id), ["story:beta:b-ready"]);
  const onlyChange = scanRepoGaps({ repoRoot: root, scanBlueprints: false, includeChanges: ["c-closed"] });
  assert.deepEqual(onlyChange.candidates.map((c) => c.id), ["change:c-closed"]);
  const excluded = scanRepoGaps({ repoRoot: root, excludeIds: ["change:c-active", "story:alpha:s-ready"], limit: 0 });
  assert.ok(excluded.stats.skippedExisting >= 2);
  assert.ok(!excluded.candidates.some((c) => c.id === "change:c-active" || c.id === "story:alpha:s-ready"));
  const limited = scanRepoGaps({ repoRoot: root, limit: 2 });
  assert.equal(limited.candidates.length, 2);
  assert.equal(limited.stats.returned, 2);
  assert.throws(() => scanRepoGaps({ repoRoot: path.join(root, "missing") }), /扫描根目录不存在/);
});