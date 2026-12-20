// land-fleet-workspace-on-run-domain 5.2: fleet workspace round-trip.
// Red-then-green: the serialization layer (1.1 / 2.1 / 2.2) existed before
// this test; this pins the contract so a future refactor cannot silently
// drop or corrupt the declared shared disk.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ws-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("createFleet 写入 workspace 并在 getFleet 读回（对象往返）", () => {
  const db = freshDb();
  const ws = { root: "/data/shared/f1", members: ["a@x.com", "b@x.com"] };
  db.createFleet({ id: "f1", name: "Test", ownerEmail: "o@x.com", workspace: ws });
  const got = db.getFleet("f1");
  assert.deepEqual(got.workspace, ws);
});

test("createFleet 不带 workspace 时读回为 null（不伪造声明）", () => {
  const db = freshDb();
  db.createFleet({ id: "f2", name: "NoWS", ownerEmail: "o@x.com" });
  const got = db.getFleet("f2");
  assert.equal(got.workspace, null);
});

test("updateFleet 改 workspace 并读回", () => {
  const db = freshDb();
  db.createFleet({ id: "f3", name: "Init", ownerEmail: "o@x.com" });
  const next = { root: "/data/shared/f3" };
  db.updateFleet("f3", { workspace: next });
  assert.deepEqual(db.getFleet("f3").workspace, next);
});

test("updateFleet 传 null 清空 workspace（回到无共享盘）", () => {
  const db = freshDb();
  db.createFleet({ id: "f4", name: "HasWS", ownerEmail: "o@x.com", workspace: { root: "/x" } });
  db.updateFleet("f4", { workspace: null });
  assert.equal(db.getFleet("f4").workspace, null);
});