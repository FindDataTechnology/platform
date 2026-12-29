import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

function partnerRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  write(dir, "openspec/changes/archive/2026-12-26-c-cross/proposal.md", "---\nstories: [s-cross-archived]\n---\n");
  write(dir, "openspec/changes/c-open-elsewhere/proposal.md", "---\nstories: [s-cross-active]\n---\n");
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "-c", "user.email=test@example.invalid", "-c", "user.name=test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]);
  execFileSync("git", ["-C", dir, "update-ref", "refs/remotes/origin/main", "HEAD"]);
  return dir;
}

function crossRepoFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goal-scan-cross-"));
  write(root, "product-blueprints/gamma.yaml", `
schema: product-blueprint/v1
id: gamma
title: Gamma 产品
uses:
  domains: [demo]
user_stories:
  - id: s-cross-archived
    title: 跨仓已归档故事
    status: ready
    links:
      changes: [c-cross]
      repos: [partner]
  - id: s-cross-active
    title: 跨仓进行中故事
    status: ready
    links:
      changes: [c-open-elsewhere]
      repos: [partner]
  - id: s-cross-unreadable
    title: 跨仓读不到故事
    status: ready
    links:
      changes: [c-elsewhere]
      repos: [ghostrepo]
`);
  return root;
}

test("scanRepoGaps: links.repos declared repo change resolved at origin/main is not an orphan gap", () => {
  const root = crossRepoFixture();
  const partner = partnerRepo(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "goal-partner-")), "partner"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "goal-home-"));
  const scan = scanRepoGaps({ repoRoot: root, repoTargets: new Map([["partner", partner]]), home, limit: 0 });
  const ids = scan.candidates.map((c) => c.id);
  assert.ok(!ids.includes("story:gamma:s-cross-archived"), "archived sibling-repo change must count as landed");
  assert.ok(!ids.includes("story:gamma:s-cross-active"), "active sibling-repo change must count as carrier");
  assert.ok(ids.includes("story:gamma:s-cross-unreadable"));
  const unreadable = scan.candidates.find((c) => c.id === "story:gamma:s-cross-unreadable");
  assert.ok(unreadable.evidence.some((line) => line.includes("c-elsewhere")));
  assert.ok(unreadable.evidence.some((line) => line.includes("读不到") && line.includes("ghostrepo")));
  assert.equal(scan.stats.storyGaps, 1);
});

test("scanRepoGaps: links.repos declared repo also resolves through ~/finddata convention", () => {
  const root = crossRepoFixture();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "goal-home-"));
  partnerRepo(path.join(home, "finddata", "partner"));
  const scan = scanRepoGaps({ repoRoot: root, home, limit: 0 });
  const ids = scan.candidates.map((c) => c.id);
  assert.deepEqual(ids, ["story:gamma:s-cross-unreadable"]);
});
test("scanRepoGaps: links.repos declared repo resolves through suffixed sibling worktree", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "goal-scan-sibling-"));
  const root = path.join(parent, "self-repo");
  fs.renameSync(crossRepoFixture(), root);
  // 稳定目录名 partner 不存在；同级只有带后缀的 worktree，且先遇到一个同前缀非 git 目录须跳过。
  fs.mkdirSync(path.join(parent, "partner-aaa-not-git"), { recursive: true });
  partnerRepo(path.join(parent, "partner-wt-20261229"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "goal-home-"));
  const scan = scanRepoGaps({ repoRoot: root, home, limit: 0 });
  assert.deepEqual(scan.candidates.map((c) => c.id), ["story:gamma:s-cross-unreadable"]);
});

test("scanRepoGaps: links.repos declared repo resolves through suffixed worktree under ~/finddata", () => {
  const root = crossRepoFixture();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "goal-home-"));
  fs.mkdirSync(path.join(home, "finddata", "partner-aaa-not-git"), { recursive: true });
  partnerRepo(path.join(home, "finddata", "partner-obs-p0-wt"));
  const scan = scanRepoGaps({ repoRoot: root, home, limit: 0 });
  assert.deepEqual(scan.candidates.map((c) => c.id), ["story:gamma:s-cross-unreadable"]);
});
