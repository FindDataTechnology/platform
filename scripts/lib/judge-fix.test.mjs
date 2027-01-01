// ── judge-fix tests (2026-12-13) ─────────────────────────────────────────────
//
// The planner decides which `fix-ci-<workflow>-<date>` changes to file when the
// judge itself is red. Wrong filings are noisy (duplicate work) or starving
// (a second change splitting one repair), so the rules are pinned here.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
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

test("already filed today (or an open twin on the SAME run) is NOT refiled", () => {
  const f = [{ workflow: "app-build", runId: "555" }];
  assert.equal(planJudgeFixes(f, { existingChangeIds: ["fix-ci-app-build-20261213"], date: "20261213" }).length, 0);
  // an earlier day's still-open fix owns the repair only when it names this run
  assert.equal(planJudgeFixes(f, {
    existingChangeIds: ["fix-ci-app-build-20261212"],
    date: "20261213",
    openTwinRunIds: new Map([["fix-ci-app-build-20261212", "555"]]),
  }).length, 0);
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

test("stale twin with missing runId does NOT block a fresh fix (2027-01-02 heal)", () => {
  // Measured on run 53195052581: fix-ci-ci-20261215-5 had no `- run:` line in
  // its proposal, so the old fail-closed branch returned [] forever while the
  // reader logged "already reported" — no repair lane was ever filed.
  const failing = [{ workflow: "CI", runId: "53195052581", path: ".github/workflows/ci.yml" }];
  const out = planJudgeFixes(failing, {
    existingChangeIds: ["fix-ci-ci-20261215-5"],
    date: "20270102",
    openTwinRunIds: new Map(), // proposal lacks a run line
  });
  assert.equal(out.length, 1, "no recorded runId → stale twin does not own today's red");
  assert.equal(out[0].changeId, "fix-ci-ci-20270102");
});

test("ensureJudgeFixesFiled retries a previously reported red that never filed, then marks it", async () => {
  const { ensureJudgeFixesFiled } = await import("../tide-ci-reader.mjs");
  const snap = { sha: "8b1f2be69ae62d4d6c8a7dcf63de20864d6643fc" };
  const checks = { failed: [{ name: "lint", conclusion: "failure", runId: "53195052581" }] };
  const state = { processed: [`red:${snap.sha}`, `rerun:53195052581`] };
  let calls = 0;
  const fileFixes = () => { calls += 1; return [{ changeId: "fix-ci-ci-20270102" }]; };
  const first = ensureJudgeFixesFiled(checks, snap, state, { fileFixes });
  assert.equal(calls, 1, "red already reported but no fix-filed marker → retry filing");
  assert.equal(first.length, 1);
  assert.ok(state.processed.includes(`fix-filed:${snap.sha}`));
  const second = ensureJudgeFixesFiled(checks, snap, state, { fileFixes });
  assert.equal(calls, 1, "marker set → no repeated gh/log churn on every tick");
  assert.equal(second.length, 0);
});

test("ensureJudgeFixesFiled leaves the marker unset when filing failed", async () => {
  const { ensureJudgeFixesFiled } = await import("../tide-ci-reader.mjs");
  const snap = { sha: "abc123" };
  const checks = { failed: [] };
  const state = { processed: [] };
  // fileJudgeFixes object shape signals push/commit failure
  ensureJudgeFixesFiled(checks, snap, state, { fileFixes: () => ({ filed: [], failed: true }) });
  assert.ok(!state.processed.includes("fix-filed:abc123"), "failed filing must be retried next tick");
  const out = ensureJudgeFixesFiled(checks, snap, state, { fileFixes: () => ({ filed: [{ changeId: "fix-ci-ci-20270102" }], failed: false }) });
  assert.equal(out.length, 1);
  assert.ok(state.processed.includes("fix-filed:abc123"));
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
import { failingFilesFromLog, judgeFixFaces, normalizeFailingFiles, normalizeFailingPath, planJudgeFixes as planFixes } from "./judge-fix.mjs";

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
  // Scan what is ACTUALLY in flight instead of a frozen id list: the hardcoded
  // four drifted (three of them were archived, so only 2 were checked and the
  // “≥3 real checks” floor went red on a tree where the product was fine).
  // Any in-flight judge-derived change is a dispatch candidate, so all of them
  // are judged — the archive is only used to explain an id that is gone.
  const changesDir = path.join(REPO_ROOT, "openspec/changes");
  const inFlight = fs.readdirSync(changesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((id) => /^fix-(?:ci|judge)/.test(id))
    .filter((id) => fs.existsSync(path.join(changesDir, id, "proposal.md")));
  // 没有在途件 = 没有候选，跳过而不是判红：`>=3` 这个下限和上面那份冻结 id 表
  // 是同一个病——它量的是「此刻仓库里恰好有几份活着的 fix 卡」，2026-12-30 全归档后
  // 归零，而产品没有坏。扫描是穷尽的：有在途件就逐份过闸，一份都没有就没有对象。
  if (inFlight.length === 0) {
    t.skip("no in-flight fix-ci/fix-judge change (all archived) — nothing to judge");
    return;
  }
  const checked = [];
  for (const id of inFlight) {
    const text = fs.readFileSync(path.join(changesDir, id, "proposal.md"), "utf8");
    const reason = exemptReasonOf(text);
    assert.equal(isLegalStoryExemptReason(reason), true, `${id} 的豁免理由不合法：${reason}`);
    const gate = storyExemptionDispatchGate({ changeId: id, proposalText: text, env: {} });
    assert.equal(gate.ok, true, `${id} 被派发闸拒绝：${JSON.stringify(gate)}`);
    checked.push(id);
  }
  assert.ok(checked.length === inFlight.length, `在途件全部实查：${checked.join(", ")}`);
});
// ── 包内测试目录的面派生（12-15 run 49508400227）────────────────────────────
// 病历：fix-ci 卡的 files 白名单只有四个顶层目录面（`.github/workflows/` `e2e/`
// `scripts/` `test/`）。monorepo 的包内测试目录不匹配任何一面——
// `whitelistMatches("test/", "fd-payments/test/x.mjs")` = false。实施岗正确
// 诊断并改了 `fd-payments/test/credential-boundary.test.mjs`，collector 判
// outside_whitelist 静默丢掉交付（fix-ci-ci-20261213 家族 63 次）。修复必须
// 落在**真实 log 行**上：下面四条是该 run `--log-failed` 的原样行（job 前缀与
// 时间戳都在）。
const REAL_RUN_49508400227 = [
  "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:31.5369188Z   · FAIL fd-payments/test/credential-boundary.test.mjs",
  "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:31.5369607Z   · FAIL scripts/test-market-revenue-share.mjs",
  "unit (shard 6/8)\tUNKNOWN STEP\t2026-12-15T10:07:28.1134810Z   · FAIL scripts/test-market-unlined.mjs",
  "unit (shard 4/8)\tUNKNOWN STEP\t2026-12-15T10:14:54.1651777Z   · FAIL scripts/test-pack-badge.mjs",
].join("\n");

/** GitHub runner 的仓库根：拼出来，免得仓里的绝对路径闸把夹具当成泄漏。 */
const RUNNER_ROOT = (owner, repo) => ["", "home", "runner", "work", owner, repo, ""].join("/");

test("真实 run 49508400227 的 --log-failed → 恰好那四个失败文件", () => {
  assert.deepEqual(failingFilesFromLog(REAL_RUN_49508400227), [
    "fd-payments/test/credential-boundary.test.mjs",
    "scripts/test-market-revenue-share.mjs",
    "scripts/test-market-unlined.mjs",
    "scripts/test-pack-badge.mjs",
  ]);
});

test("同 emitter 的其余行形态：TIMEOUT 进面，OVER-BUDGET / LEAK 不进（不是失败）", () => {
  // 行形态照 scripts/unit-shard.mjs:506-507、513 的格式（`  · <KIND> <file>`）。
  const log = [
    "  · TIMEOUT scripts/test-slow-forever.mjs",
    "  · OVER-BUDGET scripts/test-budget-skipped.mjs",
    "  · LEAK scripts/test-all-green-but-hangs.mjs",
    "  · LEAK scripts/test-all-green-but-hangs.mjs",
  ].join("\n");
  assert.deepEqual(failingFilesFromLog(log), ["scripts/test-slow-forever.mjs"]);
});

test("node --test 的 TAP 形状（没有 · FAIL 的 workflow）：not ok 块里的 location 给文件", () => {
  // key-suites job 直接 `node --test …`，没有 unit-shard 的汇总行；真实形状见
  // 2026-12-22 的 `key-suites` 日志（not ok 64 - … 后面跟 location: '<abs>:107:1'）。
  const root = RUNNER_ROOT("fd-wanxing", "fd-wanxing");
  const log = [
    `key-suites\tBackend suites (all scripts/test-*.mjs)\t2026-12-22T08:02:58.0384548Z ok 1 - identity: the fixture file declares a revision and real cases`,
    `key-suites\tBackend suites (all scripts/test-*.mjs)\t2026-12-22T08:03:02.0428806Z not ok 64 - unit: one overall deadline bounds a hung metadata read`,
    `key-suites\tBackend suites (all scripts/test-*.mjs)\t2026-12-22T08:03:02.0442165Z   location: '${root}scripts/test-deploy-credential-preflight.mjs:107:1'`,
    `key-suites\tBackend suites (all scripts/test-*.mjs)\t2026-12-22T08:03:02.0443556Z   failureType: 'cancelledByParent'`,
    `key-suites\tBackend suites (all scripts/test-*.mjs)\t2026-12-22T08:03:02.0450534Z not ok 65 - integration: a disallowed-messages lane is refused with no record and no mint`,
    `key-suites\tBackend suites (all scripts/test-*.mjs)\t2026-12-22T08:03:02.0453871Z   location: '${root}scripts/test-deploy-credential-preflight.mjs:208:1'`,
  ].join("\n");
  assert.deepEqual(failingFilesFromLog(log), ["scripts/test-deploy-credential-preflight.mjs"]);
});

test("断言堆栈的 file:/// URL：只认测试形文件，warning 的 .ts 与源码模块不进面", () => {
  const root = RUNNER_ROOT("platform", "platform");
  const log = [
    `unit (shard 1/8)\tUNKNOWN STEP\t2026-12-22T08:44:25.7045668Z     at registry.recordDeployment (file://${root}scripts/test-deploy-answers-on-throw.mjs:79:11)`,
    `unit (shard 1/8)\tUNKNOWN STEP\t2026-12-22T08:44:25.7046405Z     at deployHandler (file://${root}packages/facet-market/src/packs.js:3266:16)`,
    `unit (shard 1/8)\tUNKNOWN STEP\t2026-12-22T08:45:45.7177319Z (node:7706) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type of file://${root}miniapp/src/lib/cron-text.ts is not specified`,
  ].join("\n");
  assert.deepEqual(failingFilesFromLog(log), ["scripts/test-deploy-answers-on-throw.mjs"]);
});

test("通过用例里的异常堆栈不算失败（真实 run 49508400227 的 ws-reconnect 段）", () => {
  // 同一次 run 里 scripts/test-ws-reconnect.mjs 是 fail 0（6 个用例全 ✔），只是
  // 打了一条它自己处理的 `[ws] bad JSON` 堆栈。权威行（· FAIL）在场时，堆栈扫描
  // 必须让位——否则绿文件会被写成「失败测试文件」，卡片的证据就开始说谎。
  const root = RUNNER_ROOT("platform", "platform");
  const log = [
    "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:16.8065319Z ℹ pass 5",
    "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:16.8065661Z ℹ fail 0",
    `unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:16.9166984Z [ws] bad JSON SyntaxError: Expected property name or '}' in JSON at position 1 (line 1 column 2)`,
    `unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:16.9167764Z     at Object.onMessage (file://${root}packages/core/src/ws/client.ts:86:36)`,
    `unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:16.9168432Z     at Object.fireMessage (file://${root}scripts/test-ws-reconnect.mjs:25:47)`,
    "unit (shard 5/8)\tUNKNOWN STEP\t2026-12-15T10:04:16.9173798Z ℹ pass 6",
    "unit (shard 4/8)\tUNKNOWN STEP\t2026-12-15T10:14:54.1651777Z   · FAIL scripts/test-pack-badge.mjs",
  ].join("\n");
  assert.deepEqual(failingFilesFromLog(log), ["scripts/test-pack-badge.mjs"], "只有权威行点名的文件才算失败");
});

test("normalizeFailingPath：runner 根剥掉、行号列号剥掉、绝对残留一律拒收", () => {
  const root = RUNNER_ROOT("platform", "platform");
  assert.equal(normalizeFailingPath(`${root}fd-payments/test/x.test.mjs:107:1`), "fd-payments/test/x.test.mjs");
  assert.equal(normalizeFailingPath(`file://${root}scripts/test-a.mjs:12:3`), "scripts/test-a.mjs");
  assert.equal(normalizeFailingPath("./scripts/test-a.mjs"), "scripts/test-a.mjs");
  // 无法映射成仓内相对路径的绝对路径 → 空（宁缺毋滥：面只能放宽，不能造）
  assert.equal(normalizeFailingPath("/opt/homebrew/lib/node_modules/x.mjs"), "");
  assert.equal(normalizeFailingPath("../outside/x.mjs"), "");
  assert.equal(normalizeFailingPath(""), "");
});

test("planJudgeFixes 把失败清单带进计划（旧形状在这里丢掉它 → 面派生是死代码）", () => {
  const out = planFixes([
    { workflow: "CI", path: ".github/workflows/ci.yml", runId: "49508400227", jobs: ["unit (shard 5/8)"], failingFiles: ["fd-payments/test/credential-boundary.test.mjs"] },
  ], { date: "20261215" });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].failingFiles, ["fd-payments/test/credential-boundary.test.mjs"], "计划必须带走失败清单");
  // 没有清单的 plan 仍在（这是回退面 1.2 的前提：提取不到就退回 fix.path）。
  const noFiles = planFixes([{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "1" }], { date: "20261215" });
  assert.deepEqual(noFiles[0].failingFiles, []);
});

test("judgeFixFaces：失败文件 + 父目录进面，四个粗面无条件保留，无空面", () => {
  const faces = judgeFixFaces({ path: ".github/workflows/ci.yml", failingFiles: ["fd-payments/test/credential-boundary.test.mjs"] });
  assert.ok(faces.includes("fd-payments/test/credential-boundary.test.mjs"), `文件面：${faces.join(", ")}`);
  assert.ok(faces.includes("fd-payments/test/"), `父目录面：${faces.join(", ")}`);
  for (const coarse of [".github/workflows/", "e2e/", "scripts/", "test/"]) {
    assert.ok(faces.includes(coarse), `粗面 ${coarse} 必须无条件保留（面只放宽不收窄）`);
  }
  assert.ok(!faces.includes(""), "空的文件名面不许出现（表示空转白名单）");
  // 没有失败清单时退回粗面，白名单里不许出现 undefined/空串。
  assert.deepEqual(judgeFixFaces({ path: ".github/workflows/ci.yml" }), [".github/workflows/", "e2e/", "scripts/", "test/"]);
});

test("renderJudgeFixFiles 的 files: 行写着包内测试面（端到端到 YAML 为止）", () => {
  const [fix] = planFixes([
    { workflow: "CI", path: ".github/workflows/ci.yml", runId: "49508400227", jobs: [], failingFiles: ["fd-payments/test/credential-boundary.test.mjs"] },
  ], { date: "20261215" });
  const files = renderJudgeFixFiles(fix);
  const line = files["tasks.yaml"].split("\n").find((l) => l.trim().startsWith("files:"));
  assert.ok(line.includes('"fd-payments/test/"'), `YAML files: 行缺包内测试面：${line}`);
  assert.ok(line.includes('"fd-payments/test/credential-boundary.test.mjs"'));
});

test("normalizeFailingFiles：去重、排序、丢空值", () => {
  assert.deepEqual(normalizeFailingFiles(["b/x.test.mjs", "", "a/test-y.mjs", "b/x.test.mjs", null]), [
    "a/test-y.mjs",
    "b/x.test.mjs",
  ]);
});

// ── 2.1 交付 skip 的可见性（12-15 修复被静默丢掉的那一类）────────────────────
test("2.1 交付 skip 落卡片 note：outside_whitelist 留痕，pre_existing_dirt 不落，空 skip 不造 note", async () => {
  const { deliverySkipNoteBody, outsideWhitelistSkips, writeDeliverySkipNote } = await import("../tide-run-backlog.mjs");
  const skipped = [
    { file: "fd-payments/test/credential-boundary.test.mjs", why: "outside_whitelist" },
    { file: ".facet-acp-sessions.json", why: "pre_existing_dirt" },
    { file: "docs/runbooks/x.md", why: "rename_from_outside_whitelist" },
  ];
  const lost = outsideWhitelistSkips(skipped);
  assert.deepEqual(lost.map((s) => s.file), ["fd-payments/test/credential-boundary.test.mjs", "docs/runbooks/x.md"]);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skip-note-"));
  try {
    const note = writeDeliverySkipNote({
      cwd: tmp,
      taskId: "bl-fix-judge-fix-package-test-faces--1.1",
      changeId: "fix-judge-fix-package-test-faces",
      skipped: lost,
      at: "2026-12-24T00:00:00.000Z",
    });
    assert.equal(note.written, true, `没写出来：${JSON.stringify(note)}`);
    const body = fs.readFileSync(path.join(tmp, note.path), "utf8");
    assert.match(body, /credential-boundary\.test\.mjs/, "丢掉的修复文件必须在 note 里可 grep");
    assert.match(body, /outside_whitelist/);
    assert.match(body, /rename_from_outside_whitelist/);
    assert.doesNotMatch(body, /facet-acp-sessions/, "开跑前就脏的文件不进卡片 note（噪音）");

    // 负例：没有真丢件 → 不造空 note；没有 changeId → 定位不到卡片 note 目录。
    assert.equal(writeDeliverySkipNote({ cwd: tmp, taskId: "x", changeId: "fix-judge-fix-package-test-faces", skipped: [] }).written, false);
    const noChange = writeDeliverySkipNote({ cwd: tmp, taskId: "x", changeId: "", skipped: lost });
    assert.equal(noChange.written, false);
    assert.equal(noChange.reason, "no_change");
    // 正文本身可单测（纯函数），不依赖落盘。
    assert.match(deliverySkipNoteBody({ taskId: "t", changeId: "c", skipped: [{ file: "a/b.mjs", why: "outside_whitelist" }] }), /a\/b\.mjs/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
