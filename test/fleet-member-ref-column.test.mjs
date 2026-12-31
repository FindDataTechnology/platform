// fleet_members.ref column test (merge-member-status-into-linked-console 5.2)
// — ALTER TABLE ADD COLUMN migration, template-instantiation write, read-back,
// and legacy rows (ref NULL) never crash.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import { provisionFleetFromTemplate } from "../server/fleet-provisioner.js";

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

test("ref column: template instantiation writes each member's ref", async () => {
  const created = [];
  const db = {
    findFleetByTemplate: () => null,
    createFleet: (f) => ({ ...f, state: "paused" }),
    createMember: (m) => {
      created.push(m);
      return m;
    },
    updateFleet: (id, updates) => ({ id, ...updates }),
    listMembers: () => [],
    findPostByTarget: () => null,
  };
  const out = await provisionFleetFromTemplate({
    packId: "pack-ref",
    version: 1,
    manifest: {
      fleet: {
        name: "T",
        members: [
          { ref: "analyst", title: "Analyst", target: { kind: "existing-persona", id: "p1" } },
          { ref: "reviewer", title: "Reviewer", target: { kind: "existing-persona", id: "p2" } },
        ],
      },
    },
    ownerEmail: "o@x",
    deps: {
      db,
      resolveExisting: () => true,
      catalogAgentIds: () => new Set(),
      reconcile: async () => {},
      syncMemoryPolicy: async () => ({ ok: true }),
    },
  });
  assert.equal(out.ok, true);
  assert.deepEqual(created.map((m) => m.ref).sort(), ["analyst", "reviewer"]);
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