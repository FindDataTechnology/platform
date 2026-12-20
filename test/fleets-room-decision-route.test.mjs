// bridge-room-conclusions-to-team-decisions — fleet lane write face, end to end:
// promote a room conclusion → a pending decision item → owner approves it.
// Red-then-green: written before POST /:id/decisions/from-room exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-route-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "f1", name: "Team", ownerEmail: "owner@local" });
  db.createFleet({ id: "f2", name: "Other", ownerEmail: "other@local" });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  // ctx.cellUserEmail → resolveUser yields this identity for every request.
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        db,
        post: (p, body) =>
          fetch(`${base}${p}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const PROMOTION = {
  sourceRef: "zhiyu:zy_1/3",
  question: "是否采用方案 A",
  options: [{ value: "approve", label: "批准" }, { value: "reject", label: "驳回" }],
  detail: { source: "zhiyu", roomId: "zy_1", seq: 3, participants: ["u@example.com"], by: "human:o@example.com" },
};

test("晋升 → 决策项出现（open）→ 主人 approve 流转", async () => {
  const h = await setup();
  try {
    const res = await h.post("/api/fleets/f1/decisions/from-room", PROMOTION);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.created, true);
    assert.equal(body.decision.state, "open");
    assert.equal(body.decision.sourceRef, "zhiyu:zy_1/3");
    assert.equal(body.decision.detail.roomId, "zy_1");

    const approved = await h.post(`/api/fleets/f1/decisions/${body.decision.id}/approve`, { choice: "approve" });
    assert.equal(approved.status, 200);
    const after = (await approved.json()).decision;
    assert.equal(after.state, "approved");
  } finally {
    await h.close();
  }
});

test("重复晋升幂等：同一来源不增项", async () => {
  const h = await setup();
  try {
    const first = await (await h.post("/api/fleets/f1/decisions/from-room", PROMOTION)).json();
    const second = await (await h.post("/api/fleets/f1/decisions/from-room", PROMOTION)).json();
    assert.equal(second.created, false);
    assert.equal(second.decision.id, first.decision.id);
    assert.equal(h.db.listDecisions({ fleetId: "f1", state: null }).length, 1);
  } finally {
    await h.close();
  }
});

test("负例：目标团队不属于调用者 / 来源形状非法都被拒", async () => {
  const h = await setup();
  try {
    const cross = await h.post("/api/fleets/f2/decisions/from-room", PROMOTION);
    assert.equal(cross.status, 403, "别人的舰队不能写");
    const bad = await h.post("/api/fleets/f1/decisions/from-room", { ...PROMOTION, sourceRef: "nope" });
    assert.equal(bad.status, 400);
    assert.equal(h.db.listDecisions({ fleetId: "f1", state: null }).length, 0);
  } finally {
    await h.close();
  }
});
