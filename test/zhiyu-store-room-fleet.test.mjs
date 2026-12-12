// bridge-room-conclusions-to-team-decisions — zy_rooms fleet binding + promotion ledger.
// Red-then-green: written before store support exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyustore-"));
  return createZhiyuStore({ file: path.join(dir, "zhiyu.db") });
}

test("房间绑定：fleetId 落库并读写暴露", () => {
  const store = freshStore();
  const bound = store.roomCreate({ title: "t", ownerEmail: "o@example.com", fleetId: "fleet_a" });
  assert.equal(bound.fleetId, "fleet_a");
  assert.equal(store.roomGet(bound.id).fleetId, "fleet_a");

  const plain = store.roomCreate({ title: "p", ownerEmail: "o@example.com" });
  assert.equal(plain.fleetId, null, "未绑定房间保持 null");
  store.close();
});

test("晋升台账：同一 seq 幂等覆盖，一条结论一条记录", () => {
  const store = freshStore();
  const room = store.roomCreate({ title: "t", ownerEmail: "o@example.com", fleetId: "fleet_a" });
  store.roomDecisionPromotionRecord({ roomId: room.id, seq: 3, decisionId: "d_1" });
  store.roomDecisionPromotionRecord({ roomId: room.id, seq: 3, decisionId: "d_1" });
  store.roomDecisionPromotionRecord({ roomId: room.id, seq: 4, decisionId: "d_2" });
  const rows = store.roomDecisionPromotions(room.id);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.seq, r.decisionId]), [[3, "d_1"], [4, "d_2"]]);
  assert.equal(store.roomDecisionPromotion(room.id, 3).decisionId, "d_1");
  store.close();
});
