// workspace-only: imports the sibling fd-memory repo's dist/ (../../fd-memory),
// which a single-repo checkout (public CI) does not carry — unit-shard skips it
// by name there, and the orphan-import scanner skips it for the same reason.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreRoot } from "../../fd-memory/dist/store.js";
import { newPage } from "../../fd-memory/dist/okf.js";
import { AutoTieredDistillationPlugin } from "../../fd-memory/dist/plugins/distillation.js";
import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { handleNotify } from "./notify-mcp-tool.js";

test("E2E: memory write -> distill -> handoff -> notify -> work report", async () => {
  const data = mkdtempSync(join(tmpdir(), "fdm-e2e-flow-"));
  try {
    const root = new StoreRoot(data, "u-e2e");
    const pageRel = root.writePage("default", "notes", "e2e", newPage("note", "E2E", "flow body"));
    const handoff = root.beginHandoff("default", "agent", {summary: "E2E handoff"});

    const distill = new AutoTieredDistillationPlugin({
      presetId: "agent-work", pluginId: "distillation:auto-tiered", options: {}, dataDir: data,
      rootKey: "u-e2e", token: {kind: "person", namespace: "u/e2e"},
    });
    await distill.initialize({presetId: "agent-work", pluginId: "distillation:auto-tiered", options: {}, dataDir: data, rootKey: "u-e2e", token: {kind: "person", namespace: "u/e2e"}});
    const batch = await distill.distill({count: 1});
    assert.equal(batch.scheduled, true);
    assert.equal((await distill.promote({id: "e2e"}, {modelConfidence: 0.9, retrievalHits: 10})).action, "promote");

    const bus = createAgentEventBus();
    const sink = createWorkReportSink();
    const events = [];
    bus.subscribe("task.execution.*", (event) => events.push(event));
    const notified = await handleNotify({
      event: "task.completed",
      payload: {
        taskId: "e2e-task", summary: "E2E flow", memoryPagesCreated: [pageRel], handoffsCreated: [handoff.id],
      },
      priority: "normal",
    }, {bus, sink, channels: ["inbox", "websocket"], source: {kind: "agent", id: "e2e"}});

    assert.equal(notified.accepted, true);
    assert.equal(events.length, 1);
    const reports = await sink.query({scopeId: "e2e-task"});
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0].memoryPagesCreated, [pageRel]);
    assert.deepEqual(reports[0].handoffsCreated, [handoff.id]);
    const agg = await sink.aggregate({byReporter: true, byScope: true});
    assert.equal(agg[0].memoryPages, 1);
  } finally {
    rmSync(data, {recursive: true, force: true});
  }
});
