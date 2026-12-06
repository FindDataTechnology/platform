// scope-fleet-reads-to-owner — owner-scoped fleet reads cross-test.
// Red-then-green: tests two owners each holding a fleet; verify that
// owner A's credential list does not expose owner B's data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-owner-"));
  return createFleetDatabase({ file: path.join(dir, "fleets.db") });
}

test("listFleetCredentials: owner 窄化，owner A 看不到 owner B 的凭据", () => {
  const db = freshDb();
  const _fleetA = db.createFleet({ id: "fA", name: "A的舰队", ownerEmail: "aloadtree@gmail.com" });
  const _fleetB = db.createFleet({ id: "fB", name: "B的舰队", ownerEmail: "platform-test@findmail.com" });
  db.setFleetCredential({ fleetId: "fA", kind: "bench", token: "tokenAAA" });
  db.setFleetCredential({ fleetId: "fB", kind: "bench", token: "tokenBBB" });

  const credsA = db.listFleetCredentials({ ownerEmail: "aloadtree@gmail.com" });
  const credsB = db.listFleetCredentials({ ownerEmail: "platform-test@findmail.com" });
  const credsAll = db.listFleetCredentials({});

  assert.equal(credsA.length, 1);
  assert.equal(credsA[0].fleetId, "fA");

  assert.equal(credsB.length, 1);
  assert.equal(credsB[0].fleetId, "fB");

  assert.equal(credsAll.length, 2);
});

test("listFleetCredentials: ownerEmail 大小写不敏感", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "User@Example.COM" });
  db.setFleetCredential({ fleetId: "f1", kind: "bench", token: "t1" });

  assert.equal(db.listFleetCredentials({ ownerEmail: "user@example.com" }).length, 1);
  assert.equal(db.listFleetCredentials({ ownerEmail: "USER@EXAMPLE.COM" }).length, 1);
  assert.equal(db.listFleetCredentials({ ownerEmail: "other@example.com" }).length, 0);
});

test("listFleetCredentials: ownerEmail + kind 双重过滤", () => {
  const db = freshDb();
  db.createFleet({ id: "f1", name: "Fleet", ownerEmail: "a@example.com" });
  db.setFleetCredential({ fleetId: "f1", kind: "bench", token: "t1" });
  db.setFleetCredential({ fleetId: "f1", kind: "api", token: "t2" });

  assert.equal(db.listFleetCredentials({ ownerEmail: "a@example.com", kind: "bench" }).length, 1);
  assert.equal(db.listFleetCredentials({ ownerEmail: "a@example.com", kind: "api" }).length, 1);
  assert.equal(db.listFleetCredentials({ ownerEmail: "b@example.com", kind: "bench" }).length, 0);
});