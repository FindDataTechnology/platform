// ── judge-fix tests (2026-12-13) ─────────────────────────────────────────────
//
// The planner decides which `fix-ci-<workflow>-<date>` changes to file when the
// judge itself is red. Wrong filings are noisy (duplicate work) or starving
// (a second change splitting one repair), so the rules are pinned here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planJudgeFixes, renderJudgeFixFiles, workflowSlug } from "./judge-fix.mjs";

test("slugify: job-level names collapse to a stable fragment", () => {
  assert.equal(workflowSlug("app-build"), "app-build");
  assert.equal(workflowSlug("iOS simulator app (unsigned)"), "ios-simulator-app-unsigned");
  assert.equal(workflowSlug(""), "unknown");
});

test("one failing workflow files one dated change", () => {
  const out = planJudgeFixes(
    [{ workflow: "app-build", runId: "123", jobs: ["iOS simulator app (unsigned)"] }],
    { existingChangeIds: [], date: "20261213" },
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].changeId, "fix-ci-app-build-20261213");
});

test("already filed today (or any open twin) is NOT refiled", () => {
  const f = [{ workflow: "app-build" }];
  assert.equal(planJudgeFixes(f, { existingChangeIds: ["fix-ci-app-build-20261213"], date: "20261213" }).length, 0);
  // an earlier day's still-open fix owns the repair
  assert.equal(planJudgeFixes(f, { existingChangeIds: ["fix-ci-app-build-20261212"], date: "20261213" }).length, 0);
});

test("archived earlier fix does not block refiling (workflow broke again)", () => {
  const out = planJudgeFixes([{ workflow: "app-build" }], {
    existingChangeIds: [],
    archivedChangeIds: ["2026-12-11-fix-ci-app-build-20261211"],
    date: "20261213",
  });
  assert.equal(out.length, 1, "a new dated id is legal even when an old fix is archived");
});

test("job-level duplicates of ONE workflow produce ONE change", () => {
  const out = planJudgeFixes(
    [{ workflow: "app-build", runId: "1" }, { workflow: "app-build", runId: "1" }],
    { date: "20261213" },
  );
  assert.equal(out.length, 1);
});

test("verify acceptance names the workflow and demands green", () => {
  const [fix] = planJudgeFixes([{ workflow: "app-build", path: "app-build.yml", runId: "77" }], { date: "20261213" });
  const files = renderJudgeFixFiles(fix, { snapshotSha: "abc123" });
  assert.match(files["tasks.yaml"], /kind: verify/);
  assert.match(files["tasks.yaml"], /--workflow app-build\.yml/);
  assert.match(files["tasks.yaml"], /grep -qx success/);
  assert.match(files["proposal.md"], /run: 77/);
  assert.equal(files[".openspec.yaml"], "schema: spec-driven\nskip_specs: true\n");
});

test("open twin about an OLD run does not block a new-dated fix for today's red", () => {
  // Measured 2026-12-14: fix-ci-ci-20261213 froze on a 12-13 runId (its
  // acceptance could never fire against today's resources-page red), and its
  // implementer kept opening empty turns. A different runId must file anew.
  const failing = [{ workflow: "CI", runId: "999", path: "ci.yml", jobs: [] }];
  const existing = ["fix-ci-ci-20261213"];
  const oldOnly = planJudgeFixes(failing, {
    existingChangeIds: existing,
    date: "20261214",
    openTwinRunIds: new Map([["fix-ci-ci-20261213", "111"]]),
  });
  assert.equal(oldOnly.length, 1, "different runId → new dated change");
  assert.equal(oldOnly[0].changeId, "fix-ci-ci-20261214");

  const sameRun = planJudgeFixes(failing, {
    existingChangeIds: existing,
    date: "20261214",
    openTwinRunIds: new Map([["fix-ci-ci-20261213", "999"]]),
  });
  assert.equal(sameRun.length, 0, "same runId → twin owns it");
});

test("implement whitelist names real repair faces, not a bare basename", () => {
  // 病历（2026-12-14）：reader 把 workflow path 剥成 "ci.yml"，implement 卡的
  // files 白名单只有它——交付永远 outside_whitelist（fix-ci-ci-20261214 实测）。
  const [fix] = planJudgeFixes([{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "99" }], { date: "20261214" });
  const files = renderJudgeFixFiles(fix);
  const line = files["tasks.yaml"].split("\n").find((l) => l.trim().startsWith("files:"));
  assert.ok(line.includes('".github/workflows/"'), "workflow 目录面在");
  assert.ok(line.includes('"e2e/"'), "e2e 修复面在");
  assert.ok(line.includes('"scripts/"') && line.includes('"test/"'), "单测修复面在");
});

test("archived 同名日 slug 不挡新立案：加序号后缀（2026-12-14 复活缺陷）", async () => {
  const { planJudgeFixes } = await import("./judge-fix.mjs");
  const out = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "999", jobs: [] }],
    { existingChangeIds: [], archivedChangeIds: ["fix-ci-ci-20261214"], date: "20261214" },
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].changeId, "fix-ci-ci-20261214-2");
});

test("active 同名已存在时仍跳过（同 red 由 open twin 语义管，不重复立案）", async () => {
  const { planJudgeFixes } = await import("./judge-fix.mjs");
  const out = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "999", jobs: [] }],
    { existingChangeIds: ["fix-ci-ci-20261214"], archivedChangeIds: [], date: "20261214" },
  );
  assert.equal(out.length, 0);
});

test("归档 id 带日期前缀（reader 实传形状）同样触发序号后缀——形状归一化回归", async () => {
  const { planJudgeFixes } = await import("./judge-fix.mjs");
  const out = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "123", jobs: [] }],
    { existingChangeIds: [], archivedChangeIds: ["2026-12-14-fix-ci-ci-20261214"], date: "20261214" },
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].changeId, "fix-ci-ci-20261214-2");
});

// ── failingFilesFromLog：把失败的测试文件从 job 日志提出来（12-16 用户问
// 「CI 红是怎么处理的、有优化空间吗」——修复卡此前只见 workflow 名不见真凶）──
import { failingFilesFromLog } from "./judge-fix.mjs";

test("failingFilesFromLog：提取 · FAIL 与 ✖ 两种行、去重排序、忽略无路径行", () => {
  const log = [
    "2026-12-16T04:49:40.572Z ✖ scripts/tide-blueprint-triage.test.mjs (53.21755ms)",
    "2026-12-16T04:48:53.601Z   · FAIL facet/mcp-catalog-local.test.mjs",
    "2026-12-16T04:54:11.386Z   · FAIL scripts/test-tide-verdict-page-prompt.mjs",
    "2026-12-16T04:54:11.386Z   · FAIL facet/mcp-catalog-local.test.mjs",
    "× Do not shadow the global \"escape\" property.",
    "✖ failing tests:",
    "nothing here",
  ].join("\n");
  assert.deepEqual(failingFilesFromLog(log), [
    "facet/mcp-catalog-local.test.mjs",
    "scripts/test-tide-verdict-page-prompt.mjs",
    "scripts/tide-blueprint-triage.test.mjs",
  ]);
});

test("failingFilesFromLog：负例——空/垃圾输入不给假阳性", () => {
  assert.deepEqual(failingFilesFromLog(""), []);
  assert.deepEqual(failingFilesFromLog(null), []);
  assert.deepEqual(failingFilesFromLog("· FAIL (no path)"), []);
});

test("renderJudgeFixFiles：有过失败清单时白名单锚具体文件+所在目录；没有时退回粗面", () => {
  const fix = { changeId: "fix-ci-ci-20261216", workflow: "CI", path: ".github/workflows/ci.yml", runId: "1", jobs: [], failingFiles: ["lib/flow-weight.test.mjs"] };
  const withFiles = renderJudgeFixFiles(fix);
  assert.match(withFiles["tasks.yaml"], /"lib\/flow-weight\.test\.mjs"/);
  assert.match(withFiles["tasks.yaml"], /"lib\/"/);
  assert.match(withFiles["proposal.md"], /failing test files/);
  const noFiles = renderJudgeFixFiles({ ...fix, failingFiles: [] });
  assert.match(noFiles["tasks.yaml"], /"scripts\/"/, "无失败清单时粗面兜底仍在");
});
