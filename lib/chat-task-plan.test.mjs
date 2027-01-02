import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { validateTaskPlanOutcome } from "../packages/facet-kernel/src/task-plan.js";
import { openChatWorkStore, recordChatTaskPlanEvent, recordChatTaskPlanOutcome } from "./chat-task-plan.js";

function fakePack() {
  return {
    id: "demo-pack",
    manifest: {
      name: "demo-pack",
      skills: [{ name: "triage", description: "把任务分诊到正确的处理流程" }],
      mcpServers: [],
      agents: [{ id: "analyst", name: "分析师", persona: "先澄清再执行" }],
    },
  };
}

test("recordChatTaskPlanEvent writes a valid decision-time task_plan_event/1", () => {
  const store = createWorkStore({ backend: "memory" });
  const out = recordChatTaskPlanEvent({
    store,
    taskId: "chat:test-1",
    prompt: "帮我判断这份合同有哪些风险",
    pack: fakePack(),
    agentId: "analyst",
    env: {},
    splitGroup: "chat:test-1",
  });
  assert.equal(out.skipped, null);
  assert.ok(out.summary);
  assert.equal(out.summary.planId !== undefined, true);
  assert.equal(out.summary.persisted, true);
  const rows = store.listRecords("task_plan", { taskId: "chat:test-1" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].schema, "task_plan_event/1");
  assert.equal(rows[0].source, "facet.chat");
  assert.equal(rows[0].domain, "chat");
  assert.equal(rows[0].task.goal, "帮我判断这份合同有哪些风险");
  assert.equal(rows[0].task.split_group, "chat:test-1");
  assert.ok(Array.isArray(rows[0].candidates));
  // replay of same task/plan is deduped, not duplicated
  const again = recordChatTaskPlanEvent({
    store,
    taskId: "chat:test-1",
    prompt: "帮我判断这份合同有哪些风险",
    pack: fakePack(),
    agentId: "analyst",
    env: {},
    splitGroup: "chat:test-1",
  });
  assert.equal(again.summary.deduped, true);
  assert.equal(store.listRecords("task_plan", { taskId: "chat:test-1" }).length, 1);
});

test("recordChatTaskPlanEvent skips honestly without store/prompt/taskId", () => {
  const store = createWorkStore({ backend: "memory" });
  assert.equal(recordChatTaskPlanEvent({ store: null, taskId: "t", prompt: "x", pack: fakePack() }).skipped, "no_work_store");
  assert.equal(recordChatTaskPlanEvent({ store, taskId: "t", prompt: "   ", pack: fakePack() }).skipped, "empty_prompt");
  assert.equal(recordChatTaskPlanEvent({ store, taskId: "", prompt: "x", pack: fakePack() }).skipped, "no_task_id");
});

test("recordChatTaskPlanEvent records an honest uninstrumented snapshot when no pack is attached", () => {
  const store = createWorkStore({ backend: "memory" });
  const out = recordChatTaskPlanEvent({
    store,
    taskId: "chat:bare-1",
    prompt: "帮我修一个 bug",
    pack: null,
    env: {},
    splitGroup: "task:chat:bare-1",
  });
  assert.equal(out.skipped, null);
  assert.equal(out.summary.candidateCount, 0);
  assert.equal(out.summary.planId, null);
  assert.equal(out.summary.fallbackRequired, true);
  assert.equal(out.summary.candidateSource, "uninstrumented");
  assert.equal(out.summary.captureReason, "no_pack");
  assert.equal(out.summary.persisted, true);
  const rows = store.listRecords("task_plan", { taskId: "chat:bare-1" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "facet.chat");
  assert.equal(rows[0].domain, "chat");
  assert.equal(rows[0].catalog_snapshot.ability_count, 0);
  assert.equal(rows[0].catalog_snapshot.candidate_source, "uninstrumented");
  assert.equal(rows[0].catalog_snapshot.capture_reason, "no_pack");
  assert.deepEqual(rows[0].candidates, []);
  assert.equal(rows[0].decision.plan_id, null);
  assert.equal(rows[0].decision.fallback_required, true);
  const again = recordChatTaskPlanEvent({
    store,
    taskId: "chat:bare-1",
    prompt: "帮我修一个 bug",
    pack: null,
    env: {},
    splitGroup: "task:chat:bare-1",
  });
  assert.equal(again.summary.deduped, true);
  assert.equal(store.listRecords("task_plan", { taskId: "chat:bare-1" }).length, 1);
});

test("recordChatTaskPlanEvent records no_capability_atoms as an uninstrumented snapshot", () => {
  const store = createWorkStore({ backend: "memory" });
  const out = recordChatTaskPlanEvent({
    store,
    taskId: "chat:empty-pack",
    prompt: "x",
    pack: { manifest: { name: "empty" } },
    env: {},
  });
  assert.equal(out.skipped, null);
  assert.equal(out.summary.candidateCount, 0);
  assert.equal(out.summary.fallbackRequired, true);
  assert.equal(out.summary.candidateSource, "uninstrumented");
  assert.equal(out.summary.captureReason, "no_capability_atoms");
  assert.equal(store.listRecords("task_plan", { taskId: "chat:empty-pack" }).length, 1);
});

test("openChatWorkStore only opens when runtime explicitly configured", () => {
  assert.equal(openChatWorkStore({}), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-plan-store-"));
  const store = openChatWorkStore({ FACET_ROOT: root, FACET_WORK_STORE_BACKEND: "memory" });
  assert.ok(store);
  assert.equal(typeof store.append, "function");
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test("recordChatTaskPlanEvent records ranked rule alternatives while selecting the assembled plan", () => {
  const store = createWorkStore({ backend: "memory" });
  const pack = {
    id: "multi-pack",
    manifest: {
      id: "multi-pack",
      name: "multi-pack",
      skills: [{ name: "alpha" }, { name: "beta" }],
      capabilities: [
        { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：新需求分诊", provides: ["目标"], triggers: ["新需求"], cost: 300 },
        { id: "beta", kind: "skill", ref: "beta", summary: "乙：派任务", provides: ["派发"], triggers: ["派任务"], cost: 200 },
      ],
    },
  };
  const out = recordChatTaskPlanEvent({
    store,
    taskId: "chat:test-multi",
    prompt: "来了一个新需求，帮我派任务",
    pack,
    env: {},
  });
  assert.equal(out.skipped, null);
  assert.ok(out.summary.candidateCount >= 2);
  const rows = store.listRecords("task_plan", { taskId: "chat:test-multi" });
  assert.equal(rows.length, 1);
  assert.ok(rows[0].candidates.length >= 2);
  assert.equal(rows[0].candidates[0].generation_source, "rule");
  const selected = rows[0].candidates.find((c) => c.plan_id === rows[0].decision.plan_id);
  assert.ok(selected);
  assert.ok(selected.abilities.length >= 1);
});

test("recordChatTaskPlanOutcome appends a task_plan_outcome/1 linked to the decision event", () => {
  const store = createWorkStore({ backend: "memory" });
  const decision = recordChatTaskPlanEvent({ store, taskId: "chat:out-1", prompt: "帮我修一个 bug", pack: null, env: {} });
  const eventId = decision.summary.eventId;
  assert.ok(eventId);
  const out = recordChatTaskPlanOutcome({
    store,
    eventId,
    taskId: "chat:out-1",
    outcome: "success",
    harness: "doubao",
    durationMs: 1200,
    tokens: 42,
  });
  assert.equal(out.skipped, null);
  assert.equal(out.summary.schema, "task_plan_outcome/1");
  assert.equal(out.summary.executionStatus, "done");
  assert.equal(out.summary.verificationVerdict, "unknown");
  assert.equal(out.summary.labelSource, "none");
  assert.equal(out.summary.failureClass, "none");
  const rows = store.listRecords("task_plan", { taskId: "chat:out-1" });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].schema, "task_plan_event/1");
  const outcome = rows[1];
  assert.equal(outcome.schema, "task_plan_outcome/1");
  assert.equal(outcome.event_id, eventId);
  assert.equal(outcome.task_id, "chat:out-1");
  assert.equal(outcome.domain, rows[0].domain);
  assert.equal(outcome.source, "facet.chat");
  assert.deepEqual(outcome.execution, { status: "done", harness: "doubao", retries: 0, steps: [] });
  assert.deepEqual(outcome.verification, {
    verdict: "unknown",
    verifier_refs: [],
    failure_reasons: [],
    label_source: "none",
  });
  assert.equal(outcome.measurements.latency_ms, 1200);
  assert.equal(outcome.measurements.tokens, 42);
  assert.deepEqual(outcome.attribution, { failure_class: "none" });
  assert.deepEqual(validateTaskPlanOutcome(outcome), []);
  // The decision snapshot stays outcome-free and its dedupe ignores outcome rows.
  assert.equal(Object.prototype.hasOwnProperty.call(rows[0], "execution"), false);
  const again = recordChatTaskPlanEvent({ store, taskId: "chat:out-1", prompt: "帮我修一个 bug", pack: null, env: {} });
  assert.equal(again.summary.deduped, true);
  assert.equal(store.listRecords("task_plan", { taskId: "chat:out-1" }).length, 2);
});

test("recordChatTaskPlanOutcome marks failed runs honestly without inventing a verdict", () => {
  const store = createWorkStore({ backend: "memory" });
  const decision = recordChatTaskPlanEvent({ store, taskId: "chat:out-2", prompt: "做点什么", pack: null, env: {} });
  const out = recordChatTaskPlanOutcome({
    store,
    eventId: decision.summary.eventId,
    taskId: "chat:out-2",
    outcome: "failed",
    harness: "doubao",
    error: new Error("ACP handshake failed"),
    durationMs: 30,
  });
  assert.equal(out.skipped, null);
  assert.equal(out.summary.executionStatus, "failed");
  assert.equal(out.summary.failureClass, "execution_error");
  assert.equal(out.summary.verificationVerdict, "unknown");
  assert.equal(out.summary.labelSource, "none");
  const outcome = store.listRecords("task_plan", { taskId: "chat:out-2" }).find((r) => r.schema === "task_plan_outcome/1");
  assert.deepEqual(outcome.verification.failure_reasons, ["ACP handshake failed"]);
  assert.equal(outcome.execution.status, "failed");
  assert.deepEqual(validateTaskPlanOutcome(outcome), []);
});

test("recordChatTaskPlanOutcome skips honestly without store/decision event/outcome/harness", () => {
  const store = createWorkStore({ backend: "memory" });
  const base = { store, eventId: "tpe_1", taskId: "t", outcome: "success", harness: "doubao" };
  assert.equal(recordChatTaskPlanOutcome({ ...base, store: null }).skipped, "no_work_store");
  assert.equal(recordChatTaskPlanOutcome({ ...base, eventId: "" }).skipped, "no_decision_event");
  assert.equal(recordChatTaskPlanOutcome({ ...base, taskId: "" }).skipped, "no_task_id");
  assert.equal(recordChatTaskPlanOutcome({ ...base, outcome: "weird" }).skipped, "unknown_outcome");
  assert.equal(recordChatTaskPlanOutcome({ ...base, harness: "" }).skipped, "no_harness");
  assert.equal(store.listRecords("task_plan", { taskId: "t" }).length, 0);
});
