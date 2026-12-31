// close-out-trial-fleets 4.1 — GET /api/fleets?trialResidue=1 只列仍在运行的试跑舰队。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-residue-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  // 残留：active + 「·试跑」后缀。
  db.createFleet({ id: "t1", name: "投研·试跑", ownerEmail: "owner@local" });
  db.updateFleet("t1", { state: "active" }, { actor: "test" });
  // 试跑但不残留：已归档应被排除。
  db.createFleet({ id: "t2", name: "审计·试跑", ownerEmail: "owner@local" });
  db.updateFleet("t2", { state: "archived" }, { actor: "test" });
  // 非试跑：active 但无后缀应被排除。
  db.createFleet({ id: "p1", name: "正式队", ownerEmail: "owner@local" });
  db.updateFleet("p1", { state: "active" }, { actor: "test" });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        get: (q) => fetch(`${base}/api/fleets${q}`),
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("trialResidue=1 列出 active 残留，空则空数组", async () => {
  const h = await setup();
  try {
    const res = await h.get("?trialResidue=1");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(
      body.fleets.map((f) => [f.id, f.name, f.state]),
      [
        ["t1", "投研·试跑", "active"],
      ],
    );
  } finally {
    await h.close();
  }
});

test("默认列表不返回已归档舰队；includeArchived=1 才返回全部", async () => {
  const h = await setup();
  try {
    const body = await (await h.get("")).json();
    // us-yz-workspace-lifecycle A1: archived leaves the default list.
    assert.deepEqual(
      body.fleets.map((f) => [f.id, f.state]).sort(),
      [["p1", "active"], ["t1", "active"]].sort(),
    );
    const all = await (await h.get("?includeArchived=1")).json();
    // listFleets 按 created_at DESC 排序，测试内连续建库时间戳可能相同导致顺序不定——只比集合不比序。
    assert.deepEqual(
      all.fleets.map((f) => [f.id, f.state]).sort(),
      [["p1", "active"], ["t1", "active"], ["t2", "archived"]].sort(),
    );
  } finally {
    await h.close();
  }
});