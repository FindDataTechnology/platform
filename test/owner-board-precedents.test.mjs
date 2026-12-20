// cut-fleet-owner-board-cost 2.1/5.3 — the batch citable-precedent count must
// equal the per-fleet listCitablePrecedents({limit}).length, including the
// per-fleet 500 cap (no cross-fleet串算, no truncation drift).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner-board-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

function seedDecision(db, { id, fleetId, grade, state = "delivered" }) {
  db.appendDecision({ id, fleetId, memberId: "m1", question: `q-${id}`, options: [] });
  db.db
    .prepare("UPDATE decision_items SET state = ?, precedent_grade = ?, resolved_at = ? WHERE id = ?")
    .run(state, grade, Date.now(), id);
}

test("citablePrecedentCounts equals per-fleet capped counts (same-value regression)", () => {
  const db = freshDb();
  // Fleet A: 3 citable rows + 1 non-citable + 1 undelivered (excluded).
  seedDecision(db, { id: "a1", fleetId: "fa", grade: "owner-authored" });
  seedDecision(db, { id: "a2", fleetId: "fa", grade: "owner-approved" });
  seedDecision(db, { id: "a3", fleetId: "fa", grade: "agent-independent" });
  seedDecision(db, { id: "a4", fleetId: "fa", grade: "agent-self" });
  seedDecision(db, { id: "a5", fleetId: "fa", grade: "owner-authored", state: "open" });
  // Fleet B: 1 citable. Fleet C: none.
  seedDecision(db, { id: "b1", fleetId: "fb", grade: "agent-independent-unverified" });

  const fleets = ["fa", "fb", "fc"];
  const batch = db.citablePrecedentCounts({ fleetIds: fleets, limit: 500 });
  for (const fleetId of fleets) {
    const legacy = db.listCitablePrecedents({ fleetId, limit: 500 }).length;
    assert.equal(batch[fleetId] ?? 0, legacy, `fleet ${fleetId} count matches`);
  }
  assert.equal(batch.fa, 3);
  assert.equal(batch.fb, 1);
  assert.equal(batch.fc ?? 0, 0);
});

test("citablePrecedentCounts keeps the per-fleet limit cap (>500 stays 500)", () => {
  const db = freshDb();
  // Fleet big: 600 citable rows → both readings cap at 500.
  for (let i = 0; i < 600; i += 1) {
    seedDecision(db, { id: `big${i}`, fleetId: "fbig", grade: "owner-authored" });
  }
  // Fleet small interleaved: 7 rows — must not inherit big's count.
  for (let i = 0; i < 7; i += 1) {
    seedDecision(db, { id: `small${i}`, fleetId: "fsmall", grade: "agent-independent" });
  }

  const batch = db.citablePrecedentCounts({ fleetIds: ["fbig", "fsmall"], limit: 500 });
  assert.equal(batch.fbig, db.listCitablePrecedents({ fleetId: "fbig", limit: 500 }).length);
  assert.equal(batch.fbig, 500);
  assert.equal(batch.fsmall, db.listCitablePrecedents({ fleetId: "fsmall", limit: 500 }).length);
  assert.equal(batch.fsmall, 7);
});

test("citablePrecedentCounts tolerates empty / missing fleet ids", () => {
  const db = freshDb();
  assert.deepEqual(db.citablePrecedentCounts({ fleetIds: [] }), {});
  assert.deepEqual(db.citablePrecedentCounts({ fleetIds: ["nope"] }), {});
});
