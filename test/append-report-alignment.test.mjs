// appendReport column/value alignment test — 12 columns, 12 values.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-report-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("appendReport: 12 columns / 12 values alignment — writes and reads back", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  db.createMember({ id: "m1", fleetId: "f1", title: "Post", targetKind: "persona", targetId: "p1", kpiSlots: [] });

  // This used to throw: "13 values for 12 columns"
  const report = db.appendReport({
    id: "r1",
    fleetId: "f1",
    memberId: "m1",
    summary: "ok",
    metrics: { sales: { value: 100, delta: "up" } },
    resources: [],
    blockers: [],
    source: "self",
    createdAt: Date.now(),
  });

  assert.equal(report.id, "r1");
  assert.equal(report.fleetId, "f1");
  assert.equal(report.memberId, "m1");
  assert.equal(report.summary, "ok");
  assert.equal(report.metrics.sales.value, 100);

  // Verify read-back round-trip
  const read = db.getReport("r1");
  assert.equal(read.id, "r1");
  assert.equal(read.summary, "ok");
});