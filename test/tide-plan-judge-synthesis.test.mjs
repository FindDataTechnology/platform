// tide-plan-judge-synthesis 1.1 — 声明了 implement 但缺 review/verify 的计划必须合成判官卡
// Run: node --test test/tide-plan-judge-synthesis.test.mjs
//
// Why this exists (measured 2026-12-14 03:40): 5 in-flight changes carry a plan
// with implement cards and NO judge rows, so `tide admit` demands review/verify
// evidence that no card can ever file — four merge cards died with the verbatim
// same `acceptance fail: [{id:admit,...}]`. The old auto-combine only folded
// EXISTING judge rows and only for docs-only plans (add-judge-batching); this
// change generalizes WHEN the combined card appears, reusing the same template.
import test from "node:test";
import assert from "node:assert/strict";

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

import {
  loadTaskPlan,
  loadTaskPlanFile,
  planCardSpecs,
  combinedPlanInfoOf,
  judgeSynthesisNeededOf,
  AUTO_SYNTHESIZED_JUDGE,
  COMBINED_JUDGE_TASK_ID,
  COMBINED_REVIEW_VERIFY,
  DOCS_ONLY_AUTO_COMBINED,
} from "../server/tide-task-plan.js";
import { admitHintLines } from "../scripts/tide.mjs";

const REPO = path.resolve(import.meta.dirname, "..");

const rowText = (r) => [
  `  - id: "${r.id}"`,
  `    kind: ${r.kind}`,
  r.files ? `    files:\n${r.files.map((f) => `      - ${f}`).join("\n")}` : null,
  `    acceptance:\n      - id: ${r.acceptId ?? "check"}\n        kind: command-succeeds\n        command: ${JSON.stringify(r.acceptCommand ?? "node --test x.test.mjs")}`,
].filter(Boolean).join("\n");

const planText = (rows, planLevel = "") => `tasks:\n${rows.map(rowText).join("\n")}\n${planLevel}`;

const judgeOf = (specs) => specs.filter((s) => s.taskId?.endsWith(`--${COMBINED_JUDGE_TASK_ID}`));

// 冻结的真实计划（openspec/changes/add-wave-close-liveness/tasks.yaml，2026-12-14
// 原文抓取）。这个 change 正是本机制要救的 merge 卡之一；它合并归档后活文件就不在了，
// 「真实数据上能触发」的判据不能跟着归档变红——冻结一份真实形状，活探针在场时仍然跑。
const FROZEN_REAL_PLAN = `tasks:
  - id: "1.1"
    kind: implement
    role: tide-implementer
    change: add-wave-close-liveness
    files:
      - lib/wave-ledger.js
    acceptance:
      - id: liveness-check-in-close
        kind: file-contains
        target: lib/wave-ledger.js
        expect: "WAVE_CLOSE_RUNNER_ALIVE"
      - id: liveness-pure-fn
        kind: file-contains
        target: lib/wave-ledger.js
        expect: "runnerAliveFor"
      - id: liveness-tests-green
        kind: command-succeeds
        command: node --test lib/wave-ledger.test.js
    cls: codeable
`;

// ── 正例：mixed（只有 implement 卡的代码计划）自动合成 ─────────────────────────
test("正例 mixed 计划合成 review-verify 卡（kind=review / role=tide-reviewer / deliverable=none）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-drive.js"] },
  ]), { changeId: "add-wave-close-liveness" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.combined, true, "缺判官行的计划必须走合批通道");
  assert.equal(plan.combineReason, AUTO_SYNTHESIZED_JUDGE, "来源理由必须点名是合成，不是作者显式声明");

  const specs = planCardSpecs({ plan, changeId: "add-wave-close-liveness" });
  const judges = judgeOf(specs);
  assert.equal(judges.length, 1, JSON.stringify(specs.map((s) => s.taskId)));
  const judge = judges[0];
  assert.equal(judge.taskId, "bl-add-wave-close-liveness--review-verify");
  assert.equal(judge.kind, "review");
  assert.equal(judge.role, "tide-reviewer");
  assert.equal(judge.deliverable, "none");
  assert.deepEqual(judge.files, [], "判官卡不带文件白名单");
  assert.equal(judge.combined, true, "combined 标记决定 prompt 走 combinedJudgePromptOf（两面台账写）");
  assert.equal(judge.synthesized, true, "合成与折叠必须可区分（审计面）");
  assert.equal(specs.filter((s) => s.kind === "implement").length, 1, "实施卡原样保留");
});

test("正例 needs = 该计划全部 implement 卡 id 的并集（多卡计划）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/wave-ledger.js"] },
    { id: "1.2", kind: "implement", files: ["lib/wave-ledger.js"] },
    { id: "1.3", kind: "implement", files: ["test/x.test.mjs"], needs: ["1.1"] },
  ]), { changeId: "ledger-repo-repoint" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const judge = judgeOf(planCardSpecs({ plan, changeId: "ledger-repo-repoint" }))[0];
  assert.deepEqual(judge.needs, ["1.1", "1.2", "1.3"], "必须等全部实施卡 done 才成立");
});

test("合成卡的 acceptance 非空且是真判据（12-13 20:00 crash-loop 的形态不得复现）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
  ]), { changeId: "tide-budget-aware-ordering" });
  const specs = planCardSpecs({ plan, changeId: "tide-budget-aware-ordering" });
  for (const s of specs) {
    assert.ok(Array.isArray(s.acceptance) && s.acceptance.length > 0, `${s.id} acceptance 为空 — buildTideTaskCard 会抛，pump 每 tick 重启`);
  }
  const [item] = judgeOf(specs)[0].acceptance;
  assert.equal(item.kind, "command-succeeds");
  assert.equal(typeof item.target, "string", "必须写 target（command: 的拼法只在解析层归一）");
  assert.match(item.target, /^npx openspec validate "tide-budget-aware-ordering" --strict$/, "判据必须点名本 change 的 strict 校验");
});

test("合成判据会在真实数据上红一次（不是恒真）", () => {
  const red = spawnSync("openspec", ["validate", "no-such-change-xyz", "--strict"], { cwd: REPO, encoding: "utf8" });
  if (red.error) {
    console.log(`[skip] 无 openspec 二进制（${red.error.code}），负例红绿未跑`);
    return;
  }
  assert.notEqual(red.status, 0, "不存在的 change 必须判红，否则这条 acceptance 恒真");
  const liveDir = path.join(REPO, "openspec", "changes", "add-wave-close-liveness");
  if (!existsSync(liveDir)) {
    console.log("[skip] add-wave-close-liveness 已归档，绿半由冻结夹具判据覆盖");
    return;
  }
  const green = spawnSync("openspec", ["validate", "add-wave-close-liveness", "--strict"], { cwd: REPO, encoding: "utf8" });
  assert.equal(green.status, 0, `在途 change 必须判绿：${green.stdout}${green.stderr}`);
});

test("冻结的真实计划（add-wave-close-liveness 2026-12-14 原文）同样合成判官卡", () => {
  const plan = loadTaskPlan(FROZEN_REAL_PLAN, { changeId: "add-wave-close-liveness" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.combineReason, AUTO_SYNTHESIZED_JUDGE);
  const judge = judgeOf(planCardSpecs({ plan, changeId: "add-wave-close-liveness" }))[0];
  assert.deepEqual(judge.needs, ["1.1"]);
  assert.ok(judge.acceptance.length > 0, "crash-loop 形态不得复现");
});

// ── 负例 1：已声明判官行的计划不重复合成 ──────────────────────────────────────
test("负例1 已含 review+verify 行的计划不合成新卡（行为与现状一致）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, false, "两行判官俱在 → 既不合批也不合成");
  const specs = planCardSpecs({ plan, changeId: "demo" });
  assert.equal(judgeOf(specs).length, 0, "不得凭空多出一张 review-verify");
  assert.deepEqual(specs.map((s) => s.taskId), ["bl-demo--1.1", "bl-demo--2.1", "bl-demo--3.1"]);
});

test("负例1b 只有一行判官的计划同样不合成（缺哪一段归 admit 说）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
    { id: "2.1", kind: "review" },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, false);
  assert.equal(judgeOf(planCardSpecs({ plan, changeId: "demo" })).length, 0);
});

// ── 负例 2：显式 review_verify: combined 保持原行为 ──────────────────────────
test("负例2 显式 review_verify: combined 走既有折叠路径（acceptance 来自作者行）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
    { id: "2.1", kind: "review", acceptId: "rv-review", acceptCommand: "npx openspec validate demo --strict" },
    { id: "3.1", kind: "verify", acceptId: "rv-verify", acceptCommand: "node --test test/demo.test.mjs" },
  ], `review_verify: ${COMBINED_REVIEW_VERIFY}\n`), { changeId: "demo" });
  assert.equal(plan.explicit, true);
  assert.equal(plan.combineReason, "review_verify: combined", "显式声明的理由不得被合成理由顶替");
  const judge = judgeOf(planCardSpecs({ plan, changeId: "demo" }))[0];
  assert.notEqual(judge.synthesized, true, "折叠不是合成");
  assert.deepEqual(judge.acceptance.map((a) => a.id), ["rv-review", "rv-verify"], "作者写的判据原样进卡");
});

// ── 负例 3：实施卡不完整 / 无实施卡 → 不凭空造判官 ────────────────────────────
test("负例3 implement 卡未完整声明（files 空）→ 不合成判官卡", () => {
  assert.equal(judgeSynthesisNeededOf([{ id: "1.1", kind: "implement", files: [] }]), false);
  assert.equal(combinedPlanInfoOf({ reviewVerify: null, tasks: [{ id: "1.1", kind: "implement", files: [] }] }).combined, false);
  const plan = loadTaskPlan(planText([{ id: "1.1", kind: "implement", files: ["server/x.js"] }]), { changeId: "demo" });
  assert.equal(plan.ok, true);
  // 空 files 的实施卡在 validate 层已被拒（files_required），合成层不得替它造一张判官卡
  assert.equal(judgeSynthesisNeededOf([{ id: "1.1", kind: "implement" }]), false, "files 缺失同样不算完整声明");
});

test("负例3b 零 implement 的计划不造判官卡", () => {
  assert.equal(judgeSynthesisNeededOf([{ id: "2.1", kind: "review", files: [] }]), false);
  assert.equal(judgeSynthesisNeededOf([]), false);
  assert.equal(combinedPlanInfoOf({ reviewVerify: null, tasks: [{ id: "2.1", kind: "review", files: [] }] }).combined, false);
});

// ── 既有契约不回归：docs-only 折叠仍是原理由 ─────────────────────────────────
test("docs-only + 已声明判官行仍走 DOCS_ONLY_AUTO_COMBINED（add-judge-batching 契约不回归）", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["openspec/changes/demo/proposal.md", "openspec/changes/demo/specs/x/spec.md"] },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, true);
  assert.equal(plan.combineReason, DOCS_ONLY_AUTO_COMBINED, "有行可折 → 折叠，不是合成");
  const judge = judgeOf(planCardSpecs({ plan, changeId: "demo" }))[0];
  assert.equal(judge.synthesized, undefined, "折叠路径不打合成标记");
});

// ── 存量真实数据：在途 change 不动文件，复跑 build 即得判官卡 ─────────────────
test("存量在途计划（真实 tasks.yaml）复跑 build 每张都得到 review-verify", () => {
  const dir = path.join(REPO, "openspec", "changes");
  const census = [];
  for (const name of readdirSync(dir)) {
    if (name === "archive") continue;
    const file = path.join(dir, name, "tasks.yaml");
    if (!existsSync(file)) continue;
    let raw;
    try {
      raw = yaml.load(readFileSync(file, "utf8"));
    } catch {
      continue; // 解析不了的计划是派发回合自己的投诉，不是本判据的判点
    }
    const tasks = Array.isArray(raw?.tasks) ? raw.tasks : [];
    const implement = tasks.filter((t) => t?.kind === "implement");
    const judges = tasks.filter((t) => t?.kind === "review" || t?.kind === "verify");
    if (implement.length > 0 && judges.length === 0) census.push({ name, raw, implement });
  }
  if (census.length === 0) {
    // 机制已在 2026-12-14 对 5 个在途计划触发过；器具由冻结夹具判据常驻，
    // 这里不因「存量都合并完了」这种正常演进把 CI 判红。
    console.log("[tide-plan-judge-synthesis] 当前无 implement-only 在途计划；机制由冻结夹具判据覆盖");
    return;
  }
  for (const { name, raw, implement } of census) {
    const specs = planCardSpecs({ plan: { reviewVerify: raw.review_verify ?? null, tasks: raw.tasks }, changeId: name });
    const judges = judgeOf(specs);
    assert.equal(judges.length, 1, `${name}: 期望一张合成判官卡，实得 ${judges.length}`);
    assert.deepEqual(judges[0].needs, implement.map((t) => t.id), `${name}: needs 必须是全部实施卡`);
    for (const s of specs) {
      assert.ok(Array.isArray(s.acceptance) && s.acceptance.length > 0, `${name}/${s.id}: acceptance 为空（crash-loop 形态）`);
    }
  }
  console.log(`[tide-plan-judge-synthesis] 存量合成命中 ${census.length} 个在途计划: ${census.map((c) => c.name).join(", ")}`);
});

// 提案点名的那个 change：走真链路（读文件 → validate → specs）；归档后由冻结夹具接手
test("真链路 add-wave-close-liveness：loadTaskPlanFile 后 merge 卡有了可等的判官卡", (t) => {
  const file = path.join(REPO, "openspec", "changes", "add-wave-close-liveness", "tasks.yaml");
  if (!existsSync(file)) {
    t.skip("add-wave-close-liveness 已归档，冻结夹具覆盖同形数据");
    return;
  }
  const plan = loadTaskPlanFile(file, { changeId: "add-wave-close-liveness" });
  const specs = planCardSpecs({ plan, changeId: "add-wave-close-liveness", taskIdPrefix: "bl" });
  assert.equal(judgeOf(specs).length, 1, JSON.stringify(specs.map((s) => s.taskId)));
  assert.equal(plan.combined, true);
  assert.equal(plan.combineReason, AUTO_SYNTHESIZED_JUDGE);
});

// ── 1.2 admit 读面对齐：合成卡在场时缺行=等待而非缺失 ──────────────────────────
// 真台账三支探针：合成未派发 →「先 tide dispatch 让该卡出现」；
// 合成已派发 →「等它跑完或 tide regate --role verifier 补判」；
// 显式判官计划 → 旧「先加卡」提示逐字不变（negative control）。

test("admit hint 合成未派发：synthesized=true 且台账无 review/verify 行 →「先 tide dispatch」", () => {
  const view = { changeId: "add-wave-close-liveness", missing: ["review", "verify"] };
  const lines = admitHintLines(view, { synthesized: true, haveCard: () => false });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /合成判官卡 review-verify 未结算/);
  assert.match(lines[0], /先 tide dispatch 让该卡出现/);
  // The message says "不是"计划缺卡"" — the phrase appears only inside a negation
  assert.doesNotMatch(lines[0], /计划缺 review/);
});

test("admit hint 合成已派发：synthesized=true 且台账有 review 行但 no verdict →「等它跑完或 tide regate」", () => {
  const view = { changeId: "add-wave-close-liveness", missing: ["review", "verify"] };
  const haveCard = (m) => m === "review"; // review-verify card exists but has no verdict
  const lines = admitHintLines(view, { synthesized: true, haveCard });
  // review card exists → cardNoVerdict for review; verify still no card → noCard for verify
  assert.equal(lines.length, 2);
  // verify line: card exists (haveCard("review")=true) → "该卡已在台账，等它跑完或 tide regate"
  const verifyLine = lines.find((l) => /verify/.test(l));
  assert.match(verifyLine, /合成判官卡 review-verify 未结算/);
  assert.match(verifyLine, /该卡已在台账，等它跑完或 tide regate --role verifier 补判/);
  // review line: card exists but no verdict → "卡存在但判词未落账"
  const reviewLine = lines.find((l) => /review 卡存在/.test(l));
  assert.match(reviewLine, /卡存在但判词未落账/);
});

test("admit hint 合成卡存在且判词未落：haveCard 命中 →「卡存在但判词未落账」", () => {
  const view = { changeId: "add-wave-close-liveness", missing: ["review"] };
  // review card exists in ledger but no verdict → cardNoVerdict path
  const haveCard = (m) => m === "review";
  const lines = admitHintLines(view, { synthesized: true, haveCard });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /卡存在但判词未落账/);
  assert.doesNotMatch(lines[0], /先 tide dispatch/);
});

test("admit hint 显式判官计划（negative control）：synthesized=false → 旧「先加卡」提示逐字不变", () => {
  const view = { changeId: "demo", missing: ["review", "verify"] };
  const lines = admitHintLines(view, { synthesized: false, haveCard: () => false });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /计划缺 review\/verify 段/);
  assert.match(lines[0], /先加卡（kind: review \/ verify）再重派/);
  assert.doesNotMatch(lines[0], /合成/);
  assert.doesNotMatch(lines[0], /tide dispatch/);
});

test("admit hint 无可合成面无 missing → 不给提示（零输出）", () => {
  const view = { changeId: "demo", missing: ["bl-x--1.1:gate"] };
  const lines = admitHintLines(view, { synthesized: false, haveCard: () => false });
  assert.equal(lines.length, 0);
});
