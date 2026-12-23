// add-judge-batching 1.1 — combined judge cards, docs-only auto-combine, and
// verifier-grade evidence from the combined card. Run:
//   node --test server/tide-task-plan.combined.test.js
import test from "node:test";
import assert from "node:assert/strict";

import {
  loadTaskPlan,
  planCardSpecs,
  mergeGateFor,
  combinedJudgePromptOf,
  docsOnlyPlanOf,
  DOCS_ONLY_AUTO_COMBINED,
} from "./tide-task-plan.js";
import { TIDE_GATE_CHECKS } from "./tide-task-fields.js";

const planText = (rows, planLevel = "") => `tasks:\n${rows.map((r) => [
  `  - id: "${r.id}"`,
  `    kind: ${r.kind}`,
  r.files ? `    files:\n${r.files.map((f) => `      - ${f}`).join("\n")}` : null,
  '    acceptance:\n      - id: check\n        kind: command-succeeds\n        command: "node --test"',
].filter(Boolean).join("\n")).join("\n")}\n${planLevel}`;

function fullPlan(planLevel = "") {
  // 2026-12-13：95e4292be 起「implement 卡必须声明 files」（空面不可判 + 分档
  // 器看不到大小）。本夹具判的是 combined 机制，不是 files 校验——补一个最小
  // 声明，保持判点单一。
  return loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-task-plan.js"] },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ], planLevel), { changeId: "demo" });
}

function docsPlan(planLevel = "") {
  return loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["openspec/changes/demo/tasks.md", "openspec/changes/demo/specs/x/spec.yaml"] },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ], planLevel), { changeId: "demo" });
}

const checks = () => TIDE_GATE_CHECKS.map((id) => ({ id, status: "pass", evidence: {} }));
const verdictGate = () => ({ byRole: "verifier", verdict: "pass", checks: checks(), missing: [] });

test("1.1 review_verify accepts only `combined`", () => {
  assert.equal(fullPlan("review_verify: combined\n").reviewVerify, "combined");
  assert.throws(
    () => fullPlan("review_verify: separate\n"),
    /review_verify.*combined/,
  );
});

test("1.1 explicit combined plan emits ONE judge card, needs = implement ids", () => {
  const plan = fullPlan("review_verify: combined\n");
  const specs = planCardSpecs({ plan, changeId: "demo" });
  assert.deepEqual(
    specs.map((s) => s.taskId),
    ["bl-demo--1.1", "bl-demo--review-verify"],
  );
  const judge = specs.find((s) => s.combined);
  assert.equal(judge.kind, "review");
  assert.equal(judge.role, "tide-reviewer");
  assert.equal(judge.deliverable, "none");
  assert.deepEqual(judge.needs, ["1.1"], "no new dependency edges");
  assert.equal(specs.filter((s) => s.kind === "verify").length, 0);
});

test("1.1 docs-only plan auto-combines and names the reason in the dispatch report source", () => {
  const plan = docsPlan();
  assert.equal(docsOnlyPlanOf(plan.tasks), true);
  assert.equal(plan.combined, true);
  assert.equal(plan.combineReason, DOCS_ONLY_AUTO_COMBINED);
  assert.equal(planCardSpecs({ plan, changeId: "demo" }).filter((s) => s.combined).length, 1);

  // judge-synthesis（tide-plan-judge-synthesis 1.1）：非 docs-only 的
  // implement-only 计划也走合成判官卡（combined=true, synthesized=true），
  // docs-only 自动合并且**有判官行**才是 DOCS_ONLY_AUTO_COMBINED。
  const mixed = loadTaskPlan(planText([{ id: "1.1", kind: "implement", files: ["server/tide-task-plan.js"] }]), { changeId: "demo" });
  assert.equal(mixed.combined, true);
  assert.equal(mixed.synthesized, true);
  assert.notEqual(mixed.combineReason, DOCS_ONLY_AUTO_COMBINED);
  assert.equal(docsOnlyPlanOf(mixed.tasks), false);
});

test("1.1 combined prompt carries BOTH ledger writes in one session", () => {
  const prompt = combinedJudgePromptOf("demo", "openspec", { row: { taskId: "bl-demo--review-verify" } });
  assert.match(prompt, /tide review-state bl-demo--review-verify/);
  assert.match(prompt, /wave_reviews/);
  assert.match(prompt, /node scripts\/tide-regate\.mjs bl-demo--review-verify --role verifier/);
  assert.match(prompt, /byRole=verifier/);
  assert.match(prompt, /both ledger writes/i);
});

const impl = () => ({
  taskId: "bl-demo--1.1", kind: "implement", changeId: "demo", status: "done",
  evidenceRef: { verdict: "pass", checks: checks(), missing: [] },
});
const reviewTask = (over = {}) => ({
  taskId: "bl-demo--review-verify", kind: "review", changeId: "demo", status: "done", combined: true, ...over,
});
const reviewRow = (taskId = "bl-demo--review-verify") => ({ taskId, verdict: "pass", reasons: [], round: 1 });

test("1.1 mergeGateFor accepts the combined card's verifier-grade gate", () => {
  const result = mergeGateFor({
    changeId: "demo",
    tasks: [impl(), reviewTask()],
    reviews: [reviewRow()],
    gateDetailOf: () => verdictGate(),
  });
  assert.equal(result.ok, true, JSON.stringify(result.missing));
  assert.equal(result.verifySource, "combined-judge-card");
  assert.equal(result.evidence.verify[0].byRole, "verifier");
});

test("combined judge card supersedes stale separate review/verify rows (add-domain shape)", () => {
  const staleReview = reviewTask({ combined: false, taskId: "bl-demo--2.1", status: "queued" });
  const staleVerify = reviewTask({ combined: false, kind: "verify", taskId: "bl-demo--3.1", status: "queued" });
  const result = mergeGateFor({
    changeId: "demo",
    tasks: [impl(), staleReview, staleVerify, reviewTask()],
    reviews: [reviewRow()],
    gateDetailOf: () => verdictGate(),
  });
  assert.equal(result.ok, true, JSON.stringify(result.missing));
  assert.equal(result.verifySource, "combined-judge-card");
});

test("combined judge card still owes its own review verdict and verify gate", () => {
  const staleReview = reviewTask({ combined: false, taskId: "bl-demo--2.1", status: "queued" });
  const staleVerify = reviewTask({ combined: false, kind: "verify", taskId: "bl-demo--3.1", status: "queued" });
  const result = mergeGateFor({
    changeId: "demo",
    tasks: [impl(), staleReview, staleVerify, reviewTask()],
    reviews: [],
    gateDetailOf: () => null,
  });
  assert.equal(result.ok, false);
  assert.ok(result.missing.includes("bl-demo--review-verify:review"), JSON.stringify(result.missing));
  assert.ok(result.missing.includes("verify"), JSON.stringify(result.missing));
});

test("1.1 plain review row without a verifier gate still misses verify", () => {
  const result = mergeGateFor({
    changeId: "demo",
    tasks: [impl(), reviewTask({ combined: false, taskId: "bl-demo--2.1" })],
    reviews: [reviewRow("bl-demo--2.1")],
    gateDetailOf: () => null,
  });
  assert.equal(result.ok, false);
  assert.ok(result.missing.includes("verify"), JSON.stringify(result.missing));
  assert.equal(result.verifySource, "missing");
});

test("1.1 legacy implement-gate fallback is unchanged when no combined card exists", () => {
  const result = mergeGateFor({
    changeId: "demo",
    tasks: [impl(), reviewTask({ combined: false, taskId: "bl-demo--2.1" })],
    reviews: [reviewRow("bl-demo--2.1")],
    gateDetailOf: () => verdictGate(),
  });
  assert.equal(result.ok, true);
  assert.equal(result.verifySource, "implement-gate-detail");
});

test("review_segment_absent warns when implement exists without review and without combined", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-task-plan.js"] },
    { id: "2.1", kind: "verify" },
  ]), { changeId: "demo" });
  assert.ok((plan.warnings || []).some((w) => w.code === "review_segment_absent"),
    `expected review_segment_absent warning, got ${JSON.stringify((plan.warnings || []).map((w) => w.code))}`);
  // negative: a review card suppresses the warning
  const withReview = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-task-plan.js"] },
    { id: "2.1", kind: "review" },
  ]), { changeId: "demo" });
  assert.ok(!(withReview.warnings || []).some((w) => w.code === "review_segment_absent"));
});
