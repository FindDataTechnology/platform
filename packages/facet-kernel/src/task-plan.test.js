// task_plan_event/1 kernel contract + builder.
// Run: node --test packages/facet-kernel/src/task-plan.test.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  TASK_PLAN_EVENT_SCHEMA,
  TASK_PLAN_OUTCOME_SCHEMA,
  buildTaskPlanEvent,
  buildTaskPlanOutcomeEvent,
  candidateFromCapabilitySet,
  taskPlanEventId,
  taskPlanHash,
  validateTaskPlanDecision,
  validateTaskPlanOutcome,
} from "./task-plan.js";

const capabilitySet = {
  schema: "capability-set/1",
  goal: "review contract and output risk list",
  digest: "sha256:" + "a".repeat(64),
  catalogDigest: "sha256:" + "c".repeat(64),
  selected: [
    { id: "law/contract-review", kind: "skill", ref: "contract-review", cost: 600 },
    { id: "law/risk-list", kind: "tool", ref: "risk-list", cost: 300 },
  ],
};
const registry = { schema: "registry-version/1", digest: "sha256:" + "b".repeat(64), atomCount: 64 };

test("buildTaskPlanEvent produces a valid decision snapshot", () => {
  const event = buildTaskPlanEvent({
    taskId: "task_001",
    capabilitySet,
    registry,
    source: "facet.work",
    domain: "law-workbench",
    now: "2027-01-02T00:00:00Z",
  });
  assert.equal(event.schema, TASK_PLAN_EVENT_SCHEMA);
  assert.equal(event.task_id, "task_001");
  assert.equal(event.catalog_snapshot.digest, registry.digest);
  assert.equal(event.catalog_snapshot.ability_count, 64);
  assert.equal(event.candidates.length, 1);
  assert.deepEqual(event.candidates[0].abilities, ["law/contract-review", "law/risk-list"]);
  assert.equal(event.decision.plan_id, event.candidates[0].plan_id);
  assert.deepEqual(validateTaskPlanDecision(event), []);
  assert.equal(Object.prototype.hasOwnProperty.call(event, "execution"), false);
});

test("event id is deterministic for identical task + plan + catalog", () => {
  const a = buildTaskPlanEvent({ taskId: "t1", capabilitySet, registry, now: 1000 });
  const b = buildTaskPlanEvent({ taskId: "t1", capabilitySet, registry, now: 2000 });
  assert.equal(a.event_id, b.event_id);
  assert.equal(a.candidates[0].plan_hash, b.candidates[0].plan_hash);
  assert.equal(a.event_id, taskPlanEventId({ taskId: "t1", planHash: a.candidates[0].plan_hash, catalogDigest: registry.digest }));
});

test("taskPlanHash changes when plan changes", () => {
  assert.notEqual(
    taskPlanHash({ taskId: "t1", abilities: ["a"], edges: [] }),
    taskPlanHash({ taskId: "t1", abilities: ["b"], edges: [] }),
  );
});

test("validator rejects outcome fields and malformed candidate/decision state", () => {
  const event = buildTaskPlanEvent({ taskId: "t1", capabilitySet, registry });
  assert.ok(validateTaskPlanDecision({ ...event, execution: {} }).some((e) => e.includes("outcome field")));

  const broken = JSON.parse(JSON.stringify(event));
  broken.candidates.push({ ...broken.candidates[0] });
  assert.ok(validateTaskPlanDecision(broken).some((e) => e.includes("duplicate plan_id")));

  const badDecision = JSON.parse(JSON.stringify(event));
  badDecision.decision.fallback_required = false;
  badDecision.decision.plan_id = "missing";
  assert.ok(validateTaskPlanDecision(badDecision).some((e) => e.includes("not present in candidates")));
});

test("empty capability set yields fallback_required=true and still validates", () => {
  const empty = { ...capabilitySet, selected: [] };
  const candidate = candidateFromCapabilitySet(empty, { taskId: "t1" });
  assert.equal(candidate.eligible, false);
  assert.equal(candidate.ineligible_reason, "empty_capability_set");
  const event = buildTaskPlanEvent({ taskId: "t1", capabilitySet: empty, registry });
  assert.equal(event.decision.fallback_required, true);
  assert.deepEqual(validateTaskPlanDecision(event), []);
});

test("explicit candidates + selected decision are preserved", () => {
  const event = buildTaskPlanEvent({
    taskId: "t2",
    capabilitySet,
    registry,
    candidates: [
      { plan_id: "p_rule", abilities: ["a"], generation_source: "rule" },
      { plan_id: "p_llm", abilities: ["b"], generation_source: "llm" },
    ],
    decision: { plan_id: "p_llm", selector_source: "orchestrator", model_id: "qwen3-8b-lora:law-v0", confidence: 0.71, fallback_required: false },
  });
  assert.equal(event.candidates.length, 2);
  assert.equal(event.decision.plan_id, "p_llm");
  assert.equal(event.decision.selector_source, "orchestrator");
  assert.deepEqual(validateTaskPlanDecision(event), []);
});

test("outcome builder normalizes optional segments and validates", () => {
  const outcome = buildTaskPlanOutcomeEvent({
    eventId: "tpe_001",
    taskId: "task_001",
    source: "facet.chat",
    domain: "law-workbench",
    occurredAt: "2027-01-02T00:00:00Z",
    execution: { status: "passed", harness: "doubao", retries: 0, steps: [] },
  });
  assert.equal(outcome.schema, TASK_PLAN_OUTCOME_SCHEMA);
  assert.equal(outcome.tenant_id, "default");
  assert.equal(outcome.domain, "law-workbench");
  assert.deepEqual(outcome.verification, {
    verdict: "unknown",
    verifier_refs: [],
    failure_reasons: [],
    label_source: "none",
  });
  assert.deepEqual(outcome.measurements, { latency_ms: 0, cost: 0, tokens: 0, tool_calls: 0 });
  assert.deepEqual(outcome.attribution, { failure_class: "none" });
  assert.deepEqual(validateTaskPlanOutcome(outcome), []);
});

test("outcome validator rejects malformed execution, verification and measurements", () => {
  const base = buildTaskPlanOutcomeEvent({
    eventId: "tpe_001",
    taskId: "task_001",
    execution: { status: "passed", harness: "doubao", retries: 0, steps: [] },
  });

  const badStatus = { ...base, execution: { status: "queued", harness: "doubao", retries: 0, steps: [] } };
  assert.ok(validateTaskPlanOutcome(badStatus).some((e) => e.includes("execution.status")));

  const badLabel = { ...base, verification: { verdict: "pass", verifier_refs: [], failure_reasons: [], label_source: "machine_self_eval" } };
  assert.ok(validateTaskPlanOutcome(badLabel).some((e) => e.includes("label_source")));

  const badMeasurements = { ...base, measurements: { latency_ms: -1, cost: 0, tokens: 0, tool_calls: 0 } };
  assert.ok(validateTaskPlanOutcome(badMeasurements).some((e) => e.includes("measurements.latency_ms")));
});
