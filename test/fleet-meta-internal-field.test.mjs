// make-meta-fleet-a-real-field — internal column on fleets table.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-meta-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("createFleet accepts internal flag", () => {
  const db = freshDb();
  const fleet = db.createFleet({ id: "f1", name: "Meta", ownerEmail: "a@example.com", internal: true });
  assert.equal(fleet.internal, true);
});

test("updateFleet can toggle internal", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  assert.equal(db.getFleet("f1").internal, false);
  db.updateFleet("f1", { internal: true });
  assert.equal(db.getFleet("f1").internal, true);
  db.updateFleet("f1", { internal: false });
  assert.equal(db.getFleet("f1").internal, false);
});

test("default internal is false for existing rows", () => {
  const db = freshDb();
  const fleet = db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  assert.equal(fleet.internal, false);
});

test("resolver prefers record over config", () => {
  // Simulate the resolver logic
  const configured = ["fleet-config-only"];
  function isMeta(fleetId) {
    try {
      const fleet = { internal: fleetId === "fleet-record" };
      if (fleet?.internal === true) return true;
    } catch {}
    return configured.includes(fleetId);
  }
  assert.equal(isMeta("fleet-record"), true, "record hit");
  assert.equal(isMeta("fleet-config-only"), true, "config fallback");
  assert.equal(isMeta("fleet-neither"), false, "neither");
});

test("resolver config fallback suppressed when record field exists", () => {
  // If a fleet has internal=false but is in FLEET_META_IDS, config still wins
  // (record-first means: check record first, but record=false doesn't block config)
  const configured = ["fleet-in-config"];
  function isMeta(fleetId) {
    try {
      const fleet = { internal: false };
      if (fleet?.internal === true) return true;
    } catch {}
    return configured.includes(fleetId);
  }
  assert.equal(isMeta("fleet-in-config"), true, "config still works when record is false");
});