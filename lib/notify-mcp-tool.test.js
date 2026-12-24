import test from "node:test";
import assert from "node:assert/strict";
import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { handleNotify, notifyToolSchema } from "./notify-mcp-tool.js";

/**
 * In-memory ledger stand-in: these cases assert that the ledger write happens
 * (and in which order), not how it persists — the real store is exercised in
 * notify-ledger-bridge.test.mjs, so nothing here needs DB or network IO.
 */
function fakeLedger() {
  const rows = [];
  return {
    rows,
    insert(envelope) {
      rows.push(envelope);
      return { created: true, merged: false, message: envelope };
    },
  };
}

test("notify tool publishes, delivers and reports work results", async () => {
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  const ledger = fakeLedger();
  const seen = [];
  bus.subscribe("task.execution.*", (event) => seen.push(event));

  const out = await handleNotify({
    event: "task.completed",
    payload: {
      taskId: "task-1", summary: "done", memoryPagesCreated: ["default/notes/a.md"],
    },
    priority: "normal",
  }, {bus, sink, channels: ["inbox", "websocket"], source: {kind: "agent", id: "impl-1"}, ledgerStore: ledger});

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

  // Ledger first: the alert row carries the delivery + event anchors, so the
  // notification stays readable even when every channel is down.
  assert.equal(ledger.rows.length, 1);
  assert.equal(ledger.rows[0].form, "alert");
  assert.deepEqual(ledger.rows[0].refs, [`delivery:${out.deliveryId}`, `event:${out.eventId}`]);
  assert.deepEqual(out.ledger, {
    ok: true,
    messageId: ledger.rows[0].id,
    created: true,
    occurrences: 1,
  });
  assert.notEqual(out.ledger.messageId, out.deliveryId, "ledger row id is the message id, not the delivery id");
});

test("notify without explicit channels routes by preset", async () => {
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  const out = await handleNotify({
    event: "knowledge.published",
    payload: {conceptId: "c1", type: "Note", title: "t"},
  }, {bus, sink, presetId: "knowledge-curation", source: {kind: "agent", id: "curator"}, ledgerStore: fakeLedger()});
  assert.deepEqual(out.routed, {channels: ["inbox", "email"], source: "preset", profile: "curator"});
  assert.deepEqual(out.delivery.map((r) => r.channelId), ["inbox", "email"]);
});

test("notify degrades open when the ledger store is unavailable", async () => {
  const bus = createAgentEventBus();
  const sink = createWorkReportSink();
  const out = await handleNotify({
    event: "task.completed",
    payload: {taskId: "task-2", summary: "done"},
  }, {
    bus,
    sink,
    channels: ["websocket"],
    source: {kind: "agent", id: "impl-1"},
    ledgerGetStore: () => {
      throw new Error("ledger unavailable");
    },
  });
  // The notify still succeeds; only the ledger record is missing.
  assert.equal(out.accepted, true);
  assert.equal(out.ledger.ok, false);
  assert.match(out.ledger.error, /ledger unavailable/);
  assert.equal(out.delivery.length, 1);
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
