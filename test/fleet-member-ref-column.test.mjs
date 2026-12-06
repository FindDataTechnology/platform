// fleet_members.ref column test (merge-member-status-into-linked-console 5.2)
// — ALTER TABLE ADD COLUMN migration, template-instantiation write, read-back,
// and legacy rows (ref NULL) never crash.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-ref-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("ref column: template-instantiated member writes and reads back", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  const member = db.createMember({
    id: "m1",
    fleetId: "f1",
    ref: "analyst",
    title: "Analyst",
    targetKind: "persona",
    targetId: "p1",
    kpiSlots: [],
  });
  assert.equal(member.ref, "analyst");
  assert.equal(db.getMember("m1").ref, "analyst");
});

test("ref column: legacy member without ref stays NULL and reads fine", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  // Pre-5.2 shape: no ref supplied (old rows existing before migration).
  const member = db.createMember({ id: "m1", fleetId: "f1", title: "Old Post", targetKind: "persona", targetId: "p1", kpiSlots: [] });
  assert.equal(member.ref, null);
  // Re-apply path fills ref onto the legacy row without dropping anything.
  db.updateMember("m1", { ref: "auditor" });
  assert.equal(db.getMember("m1").ref, "auditor");
});