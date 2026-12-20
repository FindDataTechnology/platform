// ── judge-fix tests (2026-12-13) ─────────────────────────────────────────────
//
// The planner decides which `fix-ci-<workflow>-<date>` changes to file when the
// judge itself is red. Wrong filings are noisy (duplicate work) or starving
// (a second change splitting one repair), so the rules are pinned here.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planJudgeFixes, renderJudgeFixFiles, workflowSlug } from "./judge-fix.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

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

// ── story 豁免理由必须过派发面豁免闸（2026-12-20 巡检 #23）─────────────────────
// 病历：模板写死自由文本「CI 判官修复——机制面，skip_specs」，不是约束枚举前缀，
// 派发闸 storyExemptionDispatchGate 对新立案直接 refuse[story_exemption_invalid]
// —— 三个 12-19 自动立案的 fix-ci change 每 1.5 分钟被 launch 一次、秒级被拒，
// 8 小时 330 次空转，CI 红无人拥有。断言引真函数（../tide-run-backlog.mjs），
// 不抄前缀正则：前缀表改一份地方时这里跟着变，抄了就漂移。

/** 取 proposal 文本里 story_exempt_reason 的值（引号内是 JSON 字符串字面量）。 */
function exemptReasonOf(proposalText) {
  const line = String(proposalText ?? "").split("\n").find((l) => l.startsWith("story_exempt_reason:"));
  assert.ok(line, "proposal 必须有 story_exempt_reason 行");
  return JSON.parse(line.slice(line.indexOf(":") + 1).trim());
}

test("renderJudgeFixFiles：产出的 story_exempt_reason 过 isLegalStoryExemptReason + 派发闸放行", async () => {
  const { isLegalStoryExemptReason, storyExemptionDispatchGate } = await import("../tide-run-backlog.mjs");
  const [fix] = planJudgeFixes(
    [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "49508400227", jobs: ["unit"] }],
    { date: "20261220" },
  );
  const files = renderJudgeFixFiles(fix, { snapshotSha: "abc123" });

  // A1：理由过真函数
  const reason = exemptReasonOf(files["proposal.md"]);
  assert.equal(isLegalStoryExemptReason(reason), true, `render 出的豁免理由不合法：${reason}`);
  assert.match(files["proposal.md"], /story: none/, "仍是无故事件，闸才有判的对象");

  // A3：整份 proposal 喂派发闸 → 放行（改前同一条闸会 refuse[story_exemption_invalid]）
  const gate = storyExemptionDispatchGate({ changeId: fix.changeId, proposalText: files["proposal.md"], env: {} });
  assert.equal(gate.ok, true, `派发闸拒绝：${JSON.stringify(gate)}`);
  assert.equal(gate.refused, false);

  // 负例（红必须在真实形状上能出现，否则上面两条是恒绿）：旧模板的自由文本
  // 被同一条闸拒。字符串拆写，避免本仓 grep「机制面」的探针把夹具当成违规源。
  const legacyReason = "CI 判官修复——" + "机制" + "面，skip_specs";
  const legacyProposal = `---\nstory: none\nstory_exempt_reason: "${legacyReason}"\n---\n\n# Proposal: fix-ci-ci-20261219\n`;
  assert.equal(isLegalStoryExemptReason(legacyReason), false, "旧自由文本必须判非法");
  const legacyGate = storyExemptionDispatchGate({ changeId: "fix-ci-ci-20261219", proposalText: legacyProposal, env: {} });
  assert.equal(legacyGate.refused, true, "旧自由文本必须被拒");
  assert.equal(legacyGate.code, "story_exemption_invalid");
});

test("A2：现存判官派生 change 的 proposal 豁免理由都过派发闸（在途件；已归档只查存在）", async (t) => {
  // workspace-only: needs openspec/changes/ —— make-public-snapshot 整树剪掉
  // openspec/changes/（携带 live-ops 证据：IP、构建号），公开仓 CI 里这条验收
  // 结构性不可满足；无该目录 = 不在工作区，跳过而不是判红。
  if (!fs.existsSync(path.join(REPO_ROOT, "openspec/changes"))) {
    t.skip("no openspec/changes/ (public snapshot) — workspace-only acceptance");
    return;
  }
  const { isLegalStoryExemptReason, storyExemptionDispatchGate } = await import("../tide-run-backlog.mjs");
  const ids = [
    "fix-ci-ci-20261219",
    "fix-ci-image-20261219",
    "fix-ci-image-build-check-20261219",
    "fix-judge-fix-package-test-faces",
  ];
  const archived = fs.existsSync(path.join(REPO_ROOT, "openspec/changes/archive"))
    ? fs.readdirSync(path.join(REPO_ROOT, "openspec/changes/archive"))
    : [];
  const checked = [];
  for (const id of ids) {
    const proposalPath = path.join(REPO_ROOT, "openspec/changes", id, "proposal.md");
    if (!fs.existsSync(proposalPath)) {
      // 已归档件不再派发，闸不管它；既无在途件也无归档目录才是真缺口。
      assert.ok(
        archived.some((name) => name === id || name.endsWith(`-${id}`)),
        `${id}: 既无在途 proposal.md 也无归档目录`,
      );
      continue;
    }
    const text = fs.readFileSync(proposalPath, "utf8");
    const reason = exemptReasonOf(text);
    assert.equal(isLegalStoryExemptReason(reason), true, `${id} 的豁免理由不合法：${reason}`);
    const gate = storyExemptionDispatchGate({ changeId: id, proposalText: text, env: {} });
    assert.equal(gate.ok, true, `${id} 被派发闸拒绝：${JSON.stringify(gate)}`);
    checked.push(id);
  }
  assert.ok(checked.length >= 3, `在途件至少三份要实查，实际只查了 ${checked.join(", ")}`);
});
