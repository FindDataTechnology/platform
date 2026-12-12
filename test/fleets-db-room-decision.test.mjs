// bridge-room-conclusions-to-team-decisions — decision lane source_ref write face.
// Red-then-green: written before source_ref support exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("source_ref 落库并可按来源精确查回（幂等的判据）", () => {
  const db = freshDb();
  const created = db.appendDecision({
    id: "d_room_1",
    fleetId: "f1",
    memberId: "room:zy_1",
    question: "是否采用方案 A",
    options: [{ value: "approve", label: "批准" }, { value: "reject", label: "驳回" }],
    sourceRef: "zhiyu:zy_1/3",
    detail: { source: "zhiyu", roomId: "zy_1", seq: 3, participants: ["u@example.com"], by: "human:o@example.com" },
  });
  assert.equal(created.sourceRef, "zhiyu:zy_1/3");
  assert.equal(created.state, "open");
  assert.equal(created.detail.roomId, "zy_1");

  const found = db.getDecisionBySourceRef("f1", "zhiyu:zy_1/3");
  assert.equal(found?.id, "d_room_1");
  assert.equal(db.getDecisionBySourceRef("f1", "zhiyu:zy_1/4"), null);
  // 不同舰队看不见彼此的来源键
  assert.equal(db.getDecisionBySourceRef("f2", "zhiyu:zy_1/3"), null);
});

test("历史行无 source_ref 时读面为 null（不伪造来源）", () => {
  const db = freshDb();
  const legacy = db.appendDecision({
    id: "d_legacy",
    fleetId: "f1",
    memberId: "m1",
    question: "旧事项",
    options: [{ value: "a", label: "A" }, { value: "b", label: "B" }],
  });
  assert.equal(legacy.sourceRef, null);
});
