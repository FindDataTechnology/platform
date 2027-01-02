// Rule candidate recall for task_plan_event/1 (host JS mirror of Python baseline).
// Run: node --test lib/task-plan-candidates.test.js

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRuleCandidatesForTask,
  rankRuleCandidates,
  tokenizeTaskText,
} from "./task-plan-candidates.js";
import { buildTaskPlanEvent, validateTaskPlanDecision, TASK_PLAN_EVENT_SCHEMA } from "../packages/facet-kernel/src/task-plan.js";

const ATOMS = [
  {
    id: "demo-pack:alpha",
    pack: "demo-pack",
    kind: "skill",
    ref: "alpha",
    summary: "甲技能：处理新需求分诊",
    provides: ["目标拆解"],
    triggers: ["新需求", "分诊"],
    cost: 300,
  },
  {
    id: "demo-pack:beta",
    pack: "demo-pack",
    kind: "skill",
    ref: "beta",
    summary: "乙技能：给团队派任务",
    provides: ["派发"],
    triggers: ["派任务", "任务分派"],
    cost: 200,
  },
  {
    id: "demo-pack:gamma",
    pack: "demo-pack",
    kind: "tool",
    ref: "gamma",
    summary: "合同审查与风险清单",
    provides: ["合同审查"],
    triggers: ["审查合同", "风险"],
    cost: 400,
  },
];

function capabilitySet(selectedIds) {
  return {
    schema: "capability-set/1",
    goal: "来了一个新需求",
    digest: "sha256:" + "a".repeat(64),
    catalogDigest: "sha256:" + "c".repeat(64),
    selected: selectedIds.map((id) => ({ id, kind: "skill", ref: id.split(":")[1], cost: 100 })),
  };
}

test("tokenizeTaskText handles Chinese bigrams and ASCII words", () => {
  const tokens = tokenizeTaskText("Review 采购合同");
  assert.ok(tokens.includes("w:review"));
  assert.ok(tokens.includes("c:采购"));
  assert.ok(tokens.includes("c:购合"));
  assert.ok(tokens.includes("c:合同"));
});

test("rankRuleCandidates picks the atom matching goal triggers", () => {
  const ranked = rankRuleCandidates({ goal: "来了一个新需求", atoms: ATOMS });
  assert.ok(ranked.length >= 1);
  assert.equal(ranked[0].atom.id, "demo-pack:alpha");
  const contract = rankRuleCandidates({ goal: "帮我审查合同风险", atoms: ATOMS });
  assert.equal(contract[0].atom.id, "demo-pack:gamma");
});

test("buildRuleCandidatesForTask keeps generated candidates plus the actual plan", () => {
  const candidates = buildRuleCandidatesForTask({
    goal: "来了一个新需求",
    atoms: ATOMS,
    taskId: "t1",
    capabilitySet: capabilitySet(["demo-pack:beta"]),
  });
  assert.ok(candidates.length >= 2);
  assert.deepEqual(candidates[0].abilities, ["demo-pack:alpha"]);
  assert.equal(candidates[0].generation_source, "rule");
  assert.equal(candidates.some((c) => c.abilities.includes("demo-pack:beta")), true);
  const event = buildTaskPlanEvent({
    taskId: "t1",
    capabilitySet: capabilitySet(["demo-pack:beta"]),
    registry: { digest: "sha256:" + "b".repeat(64), atomCount: ATOMS.length },
    candidates,
    now: "2027-01-02T00:00:00Z",
  });
  assert.equal(event.schema, TASK_PLAN_EVENT_SCHEMA);
  assert.deepEqual(validateTaskPlanDecision(event), []);
  const selected = event.candidates.find((c) => c.plan_id === event.decision.plan_id);
  assert.deepEqual(selected.abilities, ["demo-pack:beta"]);
});

test("buildRuleCandidatesForTask dedupes when actual plan is already a generated candidate", () => {
  const candidates = buildRuleCandidatesForTask({
    goal: "来了一个新需求",
    atoms: ATOMS,
    taskId: "t2",
    capabilitySet: capabilitySet(["demo-pack:alpha"]),
  });
  assert.equal(candidates.filter((c) => c.abilities.includes("demo-pack:alpha")).length, 1);
  assert.equal(candidates.length, 1);
});

test("buildRuleCandidatesForTask returns null for empty selected capability set", () => {
  const candidates = buildRuleCandidatesForTask({
    goal: "来了一个新需求",
    atoms: ATOMS,
    taskId: "t3",
    capabilitySet: capabilitySet([]),
  });
  assert.equal(candidates, null);
});

test("buildRuleCandidatesForTask respects topK and handles empty inputs", () => {
  const limited = buildRuleCandidatesForTask({ goal: "合同审查 新需求 派任务", atoms: ATOMS, taskId: "t4", topK: 1 });
  assert.equal(limited.length, 1);
  assert.equal(buildRuleCandidatesForTask({ goal: "", atoms: ATOMS, taskId: "t5" }), null);
  assert.equal(buildRuleCandidatesForTask({ goal: "x", atoms: [], taskId: "t6" }), null);
});
