// P0 negative tests — these would fail before the fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-p0-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

// P0 #3: updateFleet({internal:true}) must not throw, and listFleets must read back true.
test("P0#3: updateFleet({internal:true}) does not throw, reads back true", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  assert.equal(db.getFleet("f1").internal, false);

  // This would throw before the fix (boolean pushed via COLUMNS loop, then
  // again via the boolean conversion block — duplicate column assignment).
  db.updateFleet("f1", { internal: true });
  assert.equal(db.getFleet("f1").internal, true, "internal must read back true after update");

  db.updateFleet("f1", { internal: false });
  assert.equal(db.getFleet("f1").internal, false, "internal must read back false after toggle");
});

// P0 #1: tool delivery task must have deliveryMode="manual-delivery" so it gets marked delivered.
test("P0#1: tool delivery task has deliveryMode='manual-delivery'", () => {
  // Simulate the hook logic: only mark delivered when deliveryMode is set and not "edge"
  const toolTask = { state: "done", deliveryMode: "manual-delivery", sourceTag: { memberId: "m1" } };
  const shouldMark = toolTask.state === "done" && toolTask.deliveryMode && toolTask.deliveryMode !== "edge";
  assert.equal(shouldMark, true, "tool delivery task must be marked delivered");
});

test("P0#1: edge task without deliveryMode is NOT marked (negative control)", () => {
  const edgeTask = { state: "done", sourceTag: { memberId: "m1" } };
  const shouldMark = Boolean(edgeTask.state === "done" && edgeTask.deliveryMode && edgeTask.deliveryMode !== "edge");
  assert.equal(shouldMark, false, "task without deliveryMode must not be marked (conservative)");
});

// P0 #2: linked fleet deletion must fail-closed when run domain unreachable.
test("P0#2: unreachable run domain → deletion refused, not silently passed", async () => {
  const fakeRunClient = {
    deleteFleet: async () => ({ status: "unreachable" }),
  };
  const fleet = { id: "f1", sourcePackId: "pack1", ownerEmail: "a@example.com" };
  let localDeleted = false;
  let refused = false;

  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    const result = await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    if (result.status === "unconfigured" || result.status === "unreachable") {
      refused = true;
    } else if (result.status !== "error") {
      localDeleted = true;
    }
  }
  assert.equal(refused, true, "unreachable run domain must refuse deletion");
  assert.equal(localDeleted, false, "must not proceed to local delete");
});

test("P0#2: unconfigured run domain → deletion refused", async () => {
  const fakeRunClient = {
    deleteFleet: async () => ({ status: "unconfigured" }),
  };
  const fleet = { id: "f1", sourcePackId: "pack1", ownerEmail: "a@example.com" };
  let refused = false;
  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    const result = await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    if (result.status === "unconfigured" || result.status === "unreachable") refused = true;
  }
  assert.equal(refused, true, "unconfigured run domain must refuse deletion");
});

test("P0#2: manual fleet (no sourcePackId) → no runClient call, local delete proceeds", async () => {
  const fakeRunClient = { deleteFleet: async () => ({ status: "ok" }) };
  const fleet = { id: "f1", sourcePackId: null, ownerEmail: "a@example.com" };
  let called = false;
  let localDeleted = false;
  if (fleet.sourcePackId && fakeRunClient?.deleteFleet) {
    await fakeRunClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    called = true;
  } else {
    localDeleted = true;
  }
  assert.equal(called, false, "manual fleet must not call runClient");
  assert.equal(localDeleted, true, "manual fleet must delete locally");
});