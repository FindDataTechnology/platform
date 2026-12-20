import test from "node:test";
import assert from "node:assert/strict";
import { createAgentEventBus } from "./index.js";

test("AgentEventBus publishes and subscribes by wildcard", async () => {
  const bus = createAgentEventBus();
  const seen = [];
  bus.subscribe("task.execution.*", (event) => seen.push(event));
  await bus.publish({
    category: "task.execution",
    type: "completed",
    source: {kind: "agent", id: "impl-1"},
    payload: {taskId: "task-1"},
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].eventId.startsWith("evt-"), true);
  assert.equal(seen[0].payload.taskId, "task-1");
});

test("AgentEventBus replays persisted events", async () => {
  const bus = createAgentEventBus();
  await bus.publish({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
  await bus.publish({category: "knowledge.lifecycle", type: "concept_created", source: {kind: "agent", id: "a1"}, payload: {}});
  const events = [];
  for await (const event of bus.replay(0, "agent.lifecycle.*")) events.push(event);
  assert.equal(events.length, 1);
  assert.equal(events[0].category, "agent.lifecycle");
});
