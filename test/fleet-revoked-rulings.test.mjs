// exclude-revoked-rulings-from-delivery — revoked items must never be delivered.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import { isDeliverableDecision, renderDecisionSegment } from "../server/fleet-decisions.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-revoked-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("listDecisions({pendingDeliveryFor}) excludes revoked items", () => {
  const db = freshDb();
  db.appendDecision({ id: "d1", fleetId: "f1", memberId: "m1", question: "Q1", options: [{ value: "a", label: "A" }] });
  db.appendDecision({ id: "d2", fleetId: "f1", memberId: "m1", question: "Q2", options: [{ value: "a", label: "A" }] });
  db.transitionDecision("d1", "open", { state: "approved", resolvedAt: Date.now() });
  db.transitionDecision("d2", "open", { state: "approved", resolvedAt: Date.now() });
  // Revoke d2
  db.transitionDecision("d2", "approved", { revokedAt: Date.now() });

  const pending = db.listDecisions({ fleetId: "f1", pendingDeliveryFor: "m1" });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, "d1");
  assert.equal(pending[0].revokedAt, null, "d1 should not be revoked");
});

test("renderDecisionSegment excludes revoked items", () => {
  const approved = { id: "d1", state: "approved", deliveredAt: null, revokedAt: null, question: "Q1", resolvedAt: 1000, options: [{ value: "a", label: "A" }], resolution: { kind: "approve", choice: "a" } };
  const revoked = { id: "d2", state: "approved", deliveredAt: null, revokedAt: 12345, question: "Q2", resolvedAt: 2000, options: [{ value: "a", label: "A" }], resolution: { kind: "approve", choice: "a" } };

  const segment = renderDecisionSegment([approved, revoked]);
  assert.ok(segment);
  assert.ok(segment.includes("Q1"));
  assert.ok(!segment.includes("Q2"));
});

test("renderDecisionSegment returns null when only revoked items exist", () => {
  const revoked = { id: "d1", state: "approved", deliveredAt: null, revokedAt: 12345, question: "Q1", resolvedAt: 1000 };
  assert.equal(renderDecisionSegment([revoked]), null);
});

test("isDeliverableDecision predicate", () => {
  assert.ok(isDeliverableDecision({ state: "approved", deliveredAt: null, revokedAt: null }));
  assert.ok(isDeliverableDecision({ state: "rejected", deliveredAt: null, revokedAt: null }));
  assert.ok(!isDeliverableDecision({ state: "approved", deliveredAt: null, revokedAt: 12345 }));
  assert.ok(!isDeliverableDecision({ state: "approved", deliveredAt: 99999, revokedAt: null }));
  assert.ok(!isDeliverableDecision({ state: "open", deliveredAt: null, revokedAt: null }));
});

test("markDelivered skips revoked items", () => {
  const db = freshDb();
  db.appendDecision({ id: "d1", fleetId: "f1", memberId: "m1", question: "Q1", options: [{ value: "a", label: "A" }] });
  db.appendDecision({ id: "d2", fleetId: "f1", memberId: "m1", question: "Q2", options: [{ value: "a", label: "A" }] });
  db.transitionDecision("d1", "open", { state: "approved", resolvedAt: Date.now() });
  db.transitionDecision("d2", "open", { state: "approved", resolvedAt: Date.now() });
  db.transitionDecision("d2", "approved", { revokedAt: Date.now() });

  const marked = db.markDelivered("m1", { limit: 5 });
  assert.equal(marked, 1, "only one non-revoked item should be marked");
});