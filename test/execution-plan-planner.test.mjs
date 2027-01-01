import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePlanGoalInput,
  buildPlannerPrompt,
  extractPlannerJson,
  planExecutionWithAI,
} from "../lib/execution-plan-planner.js";

function goalInput(over = {}) {
  return {
    goalId: "demo-goal",
    title: "Ship demo",
    objective: "Make the demo feature work",
    acceptance: ["npm test passes"],
    files: ["src/a.js"],
    constraints: ["do not touch unrelated files"],
    ...over,
  };
}

function aiPlan(over = {}) {
  return {
    schema: "execution-plan/1",
    planId: "demo-goal-plan",
    goalId: "demo-goal",
    title: "Ship demo",
    objective: "Make the demo feature work",
    acceptance: ["npm test passes"],
    executionMode: "single_session",
    roles: [
      {
        id: "implementer",
        kind: "implementer",
        capabilities: ["edit-code"],
        permissions: [{ resource: "repo:src/a.js", actions: ["read", "update"] }],
      },
    ],
    cards: [
      {
        id: "c1",
        title: "Implement demo",
        kind: "implement",
        role: "implementer",
        approach: "edit src/a.js",
        files: ["src/a.js"],
        acceptance: [{ id: "a1", kind: "command-succeeds", target: "npm test" }],
        needs: [],
      },
    ],
    merge: { mode: "none" },
    budget: { maxConcurrent: 1, maxRounds: 3 },
    ...over,
  };
}

test("normalizePlanGoalInput accepts goal-loop-like contracts and rejects incomplete goals", () => {
  const ok = normalizePlanGoalInput(goalInput());
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.goal.goalId, "demo-goal");
  assert.equal(ok.goal.planId, "demo-goal-plan");

  const contract = normalizePlanGoalInput({
    id: "goal-2",
    contract: {
      title: "Contract title",
      objective: "Contract objective",
      definitionOfDone: { criteria: [{ id: "d1", kind: "command-succeeds", target: "npm test" }] },
    },
  });
  assert.equal(contract.ok, true, JSON.stringify(contract.errors));
  assert.equal(contract.goal.goalId, "goal-2");
  assert.ok(contract.goal.acceptance[0].includes("command-succeeds"));

  const bad = normalizePlanGoalInput({ goalId: "g" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === "GOAL_TITLE_REQUIRED"));
  assert.ok(bad.errors.some((e) => e.code === "GOAL_ACCEPTANCE_REQUIRED"));
});

test("buildPlannerPrompt includes schema, constraints and previous errors", () => {
  const prompt = buildPlannerPrompt({
    goal: normalizePlanGoalInput(goalInput()).goal,
    repoFacts: { path: "/tmp/repo", head: "abc123" },
    previousErrors: [{ code: "ROLE_PERMISSION_UNSAFE", message: "no update for reviewer" }],
  });
  assert.match(prompt, /execution-plan\/1/);
  assert.match(prompt, /single_session/);
  assert.match(prompt, /ROLE_PERMISSION_UNSAFE/);
  assert.match(prompt, /"head":"abc123"/);
});

test("extractPlannerJson tolerates fences, prose and nested braces", () => {
  const plan = aiPlan({ notes: "contains {braces} and \"quotes\"" });
  const fenced = `好的，计划如下：\n\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`\n请查收`;
  assert.equal(extractPlannerJson(fenced).planId, "demo-goal-plan");
  const prose = `prefix {"a":{"b":"}"}} suffix`;
  assert.deepEqual(extractPlannerJson(prose), { a: { b: "}" } });
  assert.throws(() => extractPlannerJson("no json here"), /找不到合法 JSON/);
});

test("planExecutionWithAI patches goal fields and returns validated plan", async () => {
  let seenPrompt = "";
  const result = await planExecutionWithAI({
    goal: goalInput(),
    repoFacts: { path: "/tmp/repo" },
    runner: (prompt) => {
      seenPrompt = prompt;
      const p = aiPlan();
      delete p.goalId;
      delete p.title;
      delete p.objective;
      delete p.acceptance;
      return "```json\n" + JSON.stringify(p) + "\n```";
    },
    maxAttempts: 1,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.attempts, 1);
  assert.equal(result.plan.goalId, "demo-goal");
  assert.equal(result.plan.title, "Ship demo");
  assert.equal(result.plan.cards.length, 1);
  assert.match(seenPrompt, /Ship demo/);
});

test("planExecutionWithAI retries once with validation errors and can recover", async () => {
  const prompts = [];
  const result = await planExecutionWithAI({
    goal: goalInput(),
    runner: async (prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        return JSON.stringify(aiPlan({
          roles: [{ id: "reviewer", kind: "reviewer", permissions: [{ resource: "*", actions: ["read", "update"] }] }],
          cards: [{ ...aiPlan().cards[0], role: "reviewer" }],
        }));
      }
      return JSON.stringify(aiPlan());
    },
    maxAttempts: 2,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.attempts, 2);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /ROLE_PERMISSION_TOO_BROAD/);
});

test("planExecutionWithAI reports runner failure and exhausted validation", async () => {
  const failed = await planExecutionWithAI({
    goal: goalInput(),
    runner: () => { throw new Error("network down"); },
    maxAttempts: 2,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "PLANNER_RUNNER_FAILED");
  assert.equal(failed.attempts, 1);

  const invalid = await planExecutionWithAI({
    goal: goalInput(),
    runner: () => JSON.stringify(aiPlan({ cards: [], executionMode: "single_session" })),
    maxAttempts: 2,
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, "PLAN_INVALID");
  assert.equal(invalid.attempts, 2);
  assert.ok(invalid.errors.length > 0);

  const unparseable = await planExecutionWithAI({
    goal: goalInput(),
    runner: () => "sorry I cannot output JSON",
    maxAttempts: 1,
  });
  assert.equal(unparseable.ok, false);
  assert.equal(unparseable.code, "PLAN_INVALID");
  assert.equal(unparseable.errors[0].code, "PLANNER_OUTPUT_INVALID");
});