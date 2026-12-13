// bridge-room-conclusions-to-team-decisions — pure promotion shape.
// Red-then-green: written before room-team-decision.js exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decisionSourceOf,
  promoteRoomConclusionToDecision,
  RoomDecisionError,
  DEFAULT_DECISION_OPTIONS,
} from "../room-team-decision.js";

const boundRoom = (fleetId = "fleet_a") => ({ id: "zy_1", fleetId, ownerEmail: "o@example.com" });

test("source key is zhiyu:<roomId>/<seq>", () => {
  assert.equal(decisionSourceOf("zy_1", 7), "zhiyu:zy_1/7");
});

test("未绑定房间被拒（不静默丢弃）", () => {
  assert.throws(
    () => promoteRoomConclusionToDecision({ room: { id: "zy_1", fleetId: null }, seq: 1, content: "同意", write: () => {} }),
    (e) => e instanceof RoomDecisionError && e.code === "room_unbound" && e.status === 409,
  );
});

test("跨队目标被拒", () => {
  assert.throws(
    () => promoteRoomConclusionToDecision({
      room: boundRoom("fleet_a"), targetFleetId: "fleet_b", seq: 1, content: "同意", write: () => {},
    }),
    (e) => e instanceof RoomDecisionError && e.code === "cross_team" && e.status === 403,
  );
});

test("晋升写入形状：来源键、问题、默认选项、溯源 metadata", () => {
  let written = null;
  const out = promoteRoomConclusionToDecision({
    room: boundRoom("fleet_a"),
    seq: 3,
    content: "结论首行\n第二行不该成为问题",
    participants: ["u@example.com", "agent:x"],
    by: "human:o@example.com",
    write: (input) => {
      written = input;
      return { decision: { id: "d1", ...input }, created: true };
    },
  });
  assert.equal(out.created, true);
  assert.equal(out.decision.id, "d1");
  assert.equal(written.fleetId, "fleet_a");
  assert.equal(written.sourceRef, "zhiyu:zy_1/3");
  assert.equal(written.question, "结论首行");
  assert.deepEqual(written.options, DEFAULT_DECISION_OPTIONS);
  assert.deepEqual(written.detail, {
    source: "zhiyu",
    roomId: "zy_1",
    seq: 3,
    participants: ["u@example.com", "agent:x"],
    by: "human:o@example.com",
  });
});

test("空内容被拒（不产生空决策）", () => {
  assert.throws(
    () => promoteRoomConclusionToDecision({ room: boundRoom(), seq: 1, content: "   \n  ", write: () => {} }),
    (e) => e.code === "empty_conclusion",
  );
});

test("重复晋升幂等：bySource 命中即返回既有项，不再写", () => {
  let writes = 0;
  const existing = { id: "d_existing" };
  const out = promoteRoomConclusionToDecision({
    room: boundRoom(),
    seq: 5,
    content: "同意",
    bySource: (resource) => (resource === "zhiyu:zy_1/5" ? existing : null),
    write: () => { writes += 1; return { decision: { id: "should-not-write" }, created: true }; },
  });
  assert.equal(out.created, false);
  assert.equal(out.decision.id, "d_existing");
  assert.equal(writes, 0);
});
