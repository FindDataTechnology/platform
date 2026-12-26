// Pure tests for multi-perspective ledger + structured agent interactions.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PerspectiveLedgerError,
  normalizeAgentInteraction,
  projectPerspective,
  renderPerspectiveMarkdown,
} from "../lib/perspective-ledger.js";

const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);

test("agent interaction validates intent, sender, summary and evidence for decision/objection", () => {
  const req = normalizeAgentInteraction({
    tenantId: "t1", projectId: "p1", narrativeId: "nar:1", changeId: "chg-1",
    from: { agentId: "agent-a", role: "implementer", harness: "doubao-acp" },
    to: { agentId: "agent-b", role: "reviewer", harness: "doubao-cdp" },
    intent: "request",
    summary: "请复核 harness 契约门禁",
    obligation: { assignee: "agent-b", dueAt: T0 + 3600_000 },
  }, { now: T0 });
  assert.equal(req.schema, "agent-interaction/1");
  assert.ok(req.interactionId.startsWith("ia:"));
  assert.equal(req.status, "open");
  assert.equal(req.obligation.assignee, "agent-b");
  assert.throws(() => normalizeAgentInteraction({ from: { agentId: "a" }, intent: "decision", summary: "x" }, { now: T0 }), (e) => e instanceof PerspectiveLedgerError && e.code === "INTERACTION_EVIDENCE_MISSING");
  assert.throws(() => normalizeAgentInteraction({ from: { agentId: "a" }, intent: "objection", summary: "x" }, { now: T0 }), /evidenceRefs/);
  assert.throws(() => normalizeAgentInteraction({ from: { agentId: "a" }, intent: "chat", summary: "x" }, { now: T0 }), /intent/);
  assert.throws(() => normalizeAgentInteraction({ intent: "request", summary: "x" }, { now: T0 }), /from.agentId/);
  assert.throws(() => normalizeAgentInteraction({ from: { agentId: "a" }, intent: "request", summary: "" }, { now: T0 }), /summary/);
  const ack = normalizeAgentInteraction({ from: { agentId: "b" }, to: { agentId: "a" }, intent: "ack", summary: "收到" }, { now: T0 });
  assert.equal(ack.status, "acked");
  assert.equal(ack.ackedAt, T0);
});

test("perspectives project one event/interaction stream across all_tasks, task and change scopes", () => {
  const narratives = [
    { narrativeId: "nar:goal", title: "Spec-Driven Harness", kind: "goal", status: "active", phase: "implement", objective: "让迭代受 Harness 约束", updatedAt: T0 + 10 },
    { narrativeId: "change:facet-spec-contract", title: "facet-spec-contract", kind: "change", subjectId: "facet-spec-contract", status: "blocked", phase: "verify", updatedAt: T0 + 20 },
  ];
  const eventsByNarrative = {
    "nar:goal": [
      { eventId: "ev-1", kind: "decision", title: "采用单一账本多视角投影", body: "decision: approved", createdAt: T0 + 1 },
      { eventId: "ev-2", kind: "risk", title: "CDP 桥无 MCP 工具", severity: "warn", body: "blocked: cdp-bridge-no-mcp", createdAt: T0 + 2 },
    ],
    "change:facet-spec-contract": [
      { eventId: "ev-3", kind: "milestone", title: "harness contract 通过", createdAt: T0 + 3 },
    ],
  };
  const interactions = [
    { ...normalizeAgentInteraction({ tenantId: "t1", projectId: "p1", narrativeId: "nar:goal", changeId: "facet-spec-contract", from: { agentId: "agent-a" }, to: { agentId: "agent-b" }, intent: "request", summary: "请复核契约", obligation: { assignee: "agent-b" } }, { now: T0 + 4 }) },
    { ...normalizeAgentInteraction({ tenantId: "t1", projectId: "p1", narrativeId: "change:facet-spec-contract", changeId: "facet-spec-contract", from: { agentId: "agent-b" }, to: { agentId: "agent-a" }, intent: "decision", summary: "契约通过", evidenceRefs: ["test/run.log"] }, { now: T0 + 5 }) },
  ];

  const all = projectPerspective({ scope: "all_tasks", narratives, eventsByNarrative, interactions });
  assert.equal(all.schema, "perspective-ledger/1");
  assert.equal(all.scope, "all_tasks");
  assert.equal(all.summary.tasks, 2);
  assert.equal(all.summary.active, 1);
  assert.equal(all.summary.blocked, 1);
  assert.equal(all.summary.openInteractions, 1);
  assert.ok(all.tasks[0].pendingInteractionCount >= 1);

  const task = projectPerspective({ scope: "task", targetId: "nar:goal", narratives, eventsByNarrative, interactions });
  assert.equal(task.scope, "task");
  assert.equal(task.task.objective, "让迭代受 Harness 约束");
  assert.equal(task.task.decisions[0].title, "采用单一账本多视角投影");
  assert.equal(task.task.blockers[0].title, "CDP 桥无 MCP 工具");
  assert.equal(task.task.openInteractions.length, 1);
  assert.equal(task.interactions.length, 1);

  const change = projectPerspective({ scope: "change", targetId: "facet-spec-contract", narratives, eventsByNarrative, interactions });
  assert.equal(change.scope, "change");
  assert.equal(change.task.narrativeId, "change:facet-spec-contract");
  assert.equal(change.task.status, "blocked");
  assert.ok(change.interactions.some((i) => i.changeId === "facet-spec-contract"));
  assert.throws(() => projectPerspective({ scope: "task", targetId: "missing", narratives }), (e) => e instanceof PerspectiveLedgerError && e.code === "PERSPECTIVE_NOT_FOUND");
  assert.throws(() => projectPerspective({ scope: "team" }), /scope/);

  const md = renderPerspectiveMarkdown(task);
  assert.match(md, /单任务视角/);
  assert.match(md, /智能体交互/);
  assert.match(md, /agent-a → agent-b/);
  assert.match(renderPerspectiveMarkdown(all), /全任务视角/);
});