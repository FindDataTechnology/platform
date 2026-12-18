import test from "node:test";
import assert from "node:assert/strict";
import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { handleNotify, notifyToolSchema } from "./notify-mcp-tool.js";

test("notify tool publishes, delivers and reports work results", async () => {
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  const seen = [];
  bus.subscribe("task.execution.*", (event) => seen.push(event));

  const out = await handleNotify({
    event: "task.completed",
    payload: {
      taskId: "task-1", summary: "done", memoryPagesCreated: ["default/notes/a.md"],
    },
    priority: "normal",
  }, {bus, sink, channels: ["inbox", "websocket"], source: {kind: "agent", id: "impl-1"}});

  assert.equal(out.accepted, true);
  assert.equal(out.queued, true);
  assert.ok(out.deliveryId.startsWith("dlv-"));
  assert.equal(seen.length, 1);
  assert.equal(out.delivery.length, 2);
  assert.ok(out.reportId);
  assert.deepEqual(out.routed, {channels: ["inbox", "websocket"], source: "explicit", profile: null});
  const reports = await sink.query({scopeId: "task-1"});
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].memoryPagesCreated, ["default/notes/a.md"]);
});

test("notify without explicit channels routes by preset", async () => {
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  const out = await handleNotify({
    event: "knowledge.published",
    payload: {conceptId: "c1", type: "Note", title: "t"},
  }, {bus, sink, presetId: "knowledge-curation", source: {kind: "agent", id: "curator"}});
  assert.deepEqual(out.routed, {channels: ["inbox", "email", "mattermost"], source: "preset", profile: "curator"});
  assert.deepEqual(out.delivery.map((r) => r.channelId), ["inbox", "email", "mattermost"]);
});

test("notify tool validates event and payload", async () => {
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  await assert.rejects(
    () => handleNotify({event: "bogus", payload: {}}, {bus, sink}),
    /unknown notify event/,
  );
  await assert.rejects(
    () => handleNotify({event: "task.completed", payload: {}}, {bus, sink}),
    /missing taskId/,
  );
  assert.deepEqual(notifyToolSchema.inputSchema.required, ["event", "payload"]);
});
