import test from "node:test";
import assert from "node:assert/strict";
import { createWorkReportSink } from "./work-report-sink.js";

test("WorkReportSink accepts reports and aggregates by reporter", async () => {
  const sink = createWorkReportSink();
  const result = await sink.submit({
    reporter: "agent", scope: "session", scopeId: "s1",
    startedAt: "2026-12-18T00:00:00Z", completedAt: "2026-12-18T00:01:00Z",
    status: "success", summary: "did work",
    memoryPagesCreated: ["default/notes/a.md"],
    knowledgeConceptsPublished: [],
  });
  assert.equal(result.accepted, true);
  const rows = await sink.query({reporter: "agent"});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].memoryPagesCreated, ["default/notes/a.md"]);
  const agg = await sink.aggregate({byReporter: true});
  assert.equal(agg[0].successRate, 1);
  assert.equal(agg[0].memoryPages, 1);
});

test("WorkReportSink refuses incomplete reports", async () => {
  const sink = createWorkReportSink();
  await assert.rejects(() => sink.submit({reporter: "agent"}), /missing scope/);
});
