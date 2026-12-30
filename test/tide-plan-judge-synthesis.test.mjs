// tide-plan-judge-synthesis 1.1 — 声明了 implement 但缺 review/verify 的计划必须合成判官卡
// Run: node --test test/tide-plan-judge-synthesis.test.mjs
//
// Why this exists (measured 2026-12-14 03:40): 5 in-flight changes carried a
// plan with implement cards and NO judge rows, so `tide admit` demanded
// review/verify evidence that no card could ever file — four merge cards died
// with the verbatim same `acceptance fail: [{id:admit,...}]`. The old
// auto-combine only folded EXISTING judge rows and only for docs-only plans
// (add-judge-batching); this change generalizes WHEN the combined card
// appears, reusing the same template.
//
// What this file pins (1.1 scope only — the admit read face is 1.2):
//   · positive: an implement-only plan synthesizes exactly ONE review-verify
//     card whose needs are the union of every implement id;
//   · three negatives: judge rows already declared, explicit
//     `review_verify: combined`, and zero-implement plans (no invented card);
//   · the synthesized acceptance is non-empty and can go red on real data
//     (the 2026-12-13 20:00 crash-loop shape must not come back).
import test from "node:test";
import assert from "node:assert/strict";

import {
  loadTaskPlan,
  normalizeTaskPlan,
  planCardSpecs,
  combinedPlanInfoOf,
  judgeSynthesisNeededOf,
  synthesizedJudgeAcceptanceOf,
  AUTO_SYNTHESIZED_JUDGE,
  COMBINED_JUDGE_TASK_ID,
  COMBINED_REVIEW_VERIFY,
  DOCS_ONLY_AUTO_COMBINED,
  SYNTHESIZED_JUDGE_ACCEPT_ID,
} from "../server/tide-task-plan.js";

const rowText = (r) => [
  `  - id: "${r.id}"`,
  `    kind: ${r.kind}`,
  r.files ? `    files:\n${r.files.map((f) => `      - ${f}`).join("\n")}` : null,
  `    acceptance:\n      - id: ${r.acceptId ?? "check"}\n        kind: command-succeeds\n        command: ${JSON.stringify(r.acceptCommand ?? "node --test x.test.mjs")}`,
].filter(Boolean).join("\n");

const planText = (rows, planLevel = "") => `tasks:\n${rows.map(rowText).join("\n")}\n${planLevel}`;

const judgeOf = (specs) => specs.filter((s) => s.taskId?.endsWith(`--${COMBINED_JUDGE_TASK_ID}`));

// ── 正例：mixed（只有 implement 卡的代码计划）自动合成 ─────────────────────────
test("positive: implement-only code plan synthesizes one review-verify judge card", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-drive.js"] },
  ]), { changeId: "add-wave-close-liveness" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.combined, true, "a plan with no judge rows must take the synthesize path");
  assert.equal(plan.synthesized, true);
  assert.equal(plan.combineReason, AUTO_SYNTHESIZED_JUDGE, "the reason must name synthesis, not an explicit declaration");

  const specs = planCardSpecs({ plan, changeId: "add-wave-close-liveness" });
  const judges = judgeOf(specs);
  assert.equal(judges.length, 1, JSON.stringify(specs.map((s) => s.taskId)));
  const judge = judges[0];
  assert.equal(judge.taskId, "bl-add-wave-close-liveness--review-verify");
  assert.equal(judge.kind, "review");
  assert.equal(judge.role, "tide-reviewer");
  assert.equal(judge.deliverable, "none");
  assert.deepEqual(judge.files, [], "a judge card carries no file whitelist");
  assert.equal(judge.combined, true, "combined=true routes the prompt through combinedJudgePromptOf (both ledger writes)");
  assert.equal(judge.synthesized, true, "synthesis must stay distinguishable from folding (audit face)");
  assert.equal(specs.filter((s) => s.kind === "implement").length, 1, "the implement card is untouched");
});

test("positive: needs is the union of every implement id (multi-card plan)", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/wave-ledger.js"] },
    { id: "1.2", kind: "implement", files: ["lib/wave-ledger.js"] },
    { id: "1.3", kind: "implement", files: ["test/x.test.mjs"] },
  ]), { changeId: "ledger-repo-repoint" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const judge = judgeOf(planCardSpecs({ plan, changeId: "ledger-repo-repoint" }))[0];
  assert.deepEqual(judge.needs, ["1.1", "1.2", "1.3"], "the judge waits for every implement card");
});

test("positive: synthesized acceptance is non-empty (the 2026-12-13 crash-loop shape cannot recur)", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
  ]), { changeId: "tide-budget-aware-ordering" });
  const specs = planCardSpecs({ plan, changeId: "tide-budget-aware-ordering" });
  for (const s of specs) {
    assert.ok(Array.isArray(s.acceptance) && s.acceptance.length > 0, `${s.id} acceptance is empty — buildTideTaskCard would throw and the pump would relaunch every tick`);
  }
  const [item] = judgeOf(specs)[0].acceptance;
  assert.equal(item.id, SYNTHESIZED_JUDGE_ACCEPT_ID);
  assert.equal(item.kind, "command-succeeds");
  assert.equal(typeof item.target, "string", "must carry target (the `command:` spelling only exists at parse time)");
  assert.match(item.target, /^npx openspec validate tide-budget-aware-ordering --strict$/);
});

test("positive: normalizeTaskPlan itself carries combined+synthesized (the consumer only reads the flag)", () => {
  const out = normalizeTaskPlan({
    review_verify: null,
    tasks: [{ id: "1.1", kind: "implement", files: ["server/tide-task-plan.js"], acceptance: [{ id: "a", kind: "command-succeeds", command: "node --test" }] }],
  }, { changeId: "demo" });
  assert.equal(out.combined, true);
  assert.equal(out.synthesized, true);
  assert.equal(out.reason, AUTO_SYNTHESIZED_JUDGE);
});

test("positive: frozen real plan (add-wave-close-liveness, 2026-12-14) synthesizes a judge card", () => {
  // The shape that actually died at the merge gate (four merge cards with the
  // verbatim same admit refusal). Frozen so the criterion still fires on real
  // data after the change archives and its live tasks.yaml disappears.
  const frozen = `tasks:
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
      - id: liveness-tests-green
        kind: command-succeeds
        command: node --test lib/wave-ledger.test.js
    cls: codeable
`;
  const plan = loadTaskPlan(frozen, { changeId: "add-wave-close-liveness" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.combineReason, AUTO_SYNTHESIZED_JUDGE);
  const judge = judgeOf(planCardSpecs({ plan, changeId: "add-wave-close-liveness" }))[0];
  assert.equal(judge.taskId, "bl-add-wave-close-liveness--review-verify");
  assert.deepEqual(judge.needs, ["1.1"]);
  assert.equal(judge.synthesized, true);
  assert.ok(judge.acceptance.length > 0, "the crash-loop shape (empty acceptance) must not recur");
});

test("positive: a docs-only implement-only plan (no judge rows) synthesizes too — with non-empty acceptance", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["openspec/changes/demo/proposal.md"] },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, true);
  assert.equal(plan.synthesized, true);
  assert.equal(plan.combineReason, AUTO_SYNTHESIZED_JUDGE);
  const specs = planCardSpecs({ plan, changeId: "demo" });
  const judge = judgeOf(specs)[0];
  assert.ok(judge && judge.acceptance.length > 0, "no empty-acceptance combined card may ever be built");
});

test("positive: a docs-only plan WITH judge rows still folds under DOCS_ONLY_AUTO_COMBINED (existing contract)", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["openspec/changes/demo/proposal.md"] },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, true);
  assert.equal(plan.synthesized, false);
  assert.equal(plan.combineReason, DOCS_ONLY_AUTO_COMBINED, "rows to fold → folding, not synthesis");
  const judge = judgeOf(planCardSpecs({ plan, changeId: "demo" }))[0];
  assert.equal(judge.synthesized, undefined, "the folding path does not carry the synthesis mark");
});

// ── 负例 1：已声明判官行的计划不重复合成 ──────────────────────────────────────
test("negative 1: a plan with review+verify rows synthesizes nothing", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
    { id: "2.1", kind: "review" },
    { id: "3.1", kind: "verify" },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, false, "both judge rows present → neither fold nor synthesize");
  assert.equal(plan.synthesized, false);
  const specs = planCardSpecs({ plan, changeId: "demo" });
  assert.equal(judgeOf(specs).length, 0, "no review-verify may appear out of nowhere");
  assert.deepEqual(specs.map((s) => s.taskId), ["bl-demo--1.1", "bl-demo--2.1", "bl-demo--3.1"]);
});

test("negative 1b: a plan with only ONE judge row still synthesizes nothing (the missing segment stays admit's call)", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
    { id: "2.1", kind: "review" },
  ]), { changeId: "demo" });
  assert.equal(plan.combined, false);
  assert.equal(judgeOf(planCardSpecs({ plan, changeId: "demo" })).length, 0);
});

// ── 负例 2：显式 review_verify: combined 保持原行为 ──────────────────────────
test("negative 2: explicit review_verify: combined keeps the old fold path (acceptance from authored rows)", () => {
  const plan = loadTaskPlan(planText([
    { id: "1.1", kind: "implement", files: ["server/tide-gate.js"] },
    { id: "2.1", kind: "review", acceptId: "rv-review", acceptCommand: "npx openspec validate demo --strict" },
    { id: "3.1", kind: "verify", acceptId: "rv-verify", acceptCommand: "node --test test/demo.test.mjs" },
  ], `review_verify: ${COMBINED_REVIEW_VERIFY}\n`), { changeId: "demo" });
  assert.equal(plan.explicit, true);
  assert.equal(plan.synthesized, false);
  assert.equal(plan.combineReason, "review_verify: combined", "the explicit reason must not be overwritten by the synthesis reason");
  const judge = judgeOf(planCardSpecs({ plan, changeId: "demo" }))[0];
  assert.notEqual(judge.synthesized, true, "folding is not synthesis");
  assert.deepEqual(judge.acceptance.map((a) => a.id), ["rv-review", "rv-verify"], "the author's criteria ride into the card unchanged");
});

// ── 负例 3：实施卡不完整 / 无实施卡 → 不凭空造判官 ────────────────────────────
test("negative 3: an incompletely declared implement card does not synthesize a judge", () => {
  assert.equal(judgeSynthesisNeededOf([{ id: "1.1", kind: "implement", files: [] }]), false);
  assert.equal(judgeSynthesisNeededOf([{ id: "1.1", kind: "implement" }]), false, "missing files is not a complete declaration either");
  const info = combinedPlanInfoOf({ reviewVerify: null, tasks: [{ id: "1.1", kind: "implement", files: [] }] });
  assert.equal(info.combined, false);
  assert.equal(info.synthesized, false);
});

test("negative 3b: a zero-implement plan invents no judge card", () => {
  assert.equal(judgeSynthesisNeededOf([{ id: "2.1", kind: "review", files: [] }]), false);
  assert.equal(judgeSynthesisNeededOf([]), false);
  const info = combinedPlanInfoOf({ reviewVerify: null, tasks: [{ id: "2.1", kind: "review", files: [] }] });
  assert.equal(info.combined, false);
  assert.equal(info.synthesized, false);
});

// ── 判据真实性：合成 acceptance 有真红的一半 ─────────────────────────────────
test("criterion: the synthesized acceptance names THIS change and its verdict can be red", async () => {
  const [item] = synthesizedJudgeAcceptanceOf("this-change-does-not-exist-xyz");
  const { execFileSync } = await import("node:child_process");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let status = 0;
  try {
    execFileSync("sh", ["-c", item.target], { cwd: repo, stdio: "pipe", timeout: 120_000 });
  } catch (err) {
    status = err?.status ?? 1;
  }
  assert.notEqual(status, 0, "a nonexistent change must go red, otherwise this criterion is a constant true");
});

test("execution-plan/1 顶层 meta 随 loadTaskPlan 返回（merge.mode=manual 不被丢失）", () => {
  const text = planText(
    [{ id: "c1", kind: "implement", files: ["facet/cli/plan-commands.mjs"] }],
    [
      "source: execution-plan/1",
      "planId: plan-run-command-plan",
      "goalId: plan-run-command",
      "mergeMode: manual",
      "mergeAcceptance:",
      "  - id: m1",
      "    kind: command-succeeds",
      "    target: node --test test/execution-plan-cli.test.mjs",
    ].join("\n"),
  );
  const plan = loadTaskPlan(text, { changeId: "plan-run-command-plan" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.meta.source, "execution-plan/1");
  assert.equal(plan.meta.planId, "plan-run-command-plan");
  assert.equal(plan.meta.goalId, "plan-run-command");
  assert.equal(plan.meta.mergeMode, "manual");
  assert.equal(plan.meta.mergeAcceptance.length, 1);
});
