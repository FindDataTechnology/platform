// 角色版本 + 定向指导（agent-as-employee-model 1.4 / 2.5）。
//
// Run: node --test scripts/test-role-guidance.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { createFleetDatabase } = await import("../server/routes/fleets-db.js");

function freshRole() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "role-guidance-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.upsertRoleState({ fleetId: "f1", memberId: "m1", organs: { charter: "v0" } });
  return db;
}
const human = { kind: "human", id: "owner@x" };
const agentA = { kind: "agent", id: "agent-a" };
const patch = (over = {}) => ({ fleetId: "f1", memberId: "m1", baseVersion: 0, organ: "charter", content: "new", author: agentA, reason: "tighten", ...over });

test("缺发起人的补丁被拒，点名字段，版本不变", () => {
  const db = freshRole();
  const r = db.submitGuidancePatch(patch({ author: undefined }));
  assert.ok(r.error);
  assert.ok(r.missing.includes("author"));
  assert.equal(db.currentRoleVersion("f1", "m1"), 0);
});

test("agent 不能自批", () => {
  const db = freshRole();
  const { patch: p } = db.submitGuidancePatch(patch());
  const r = db.mergeGuidancePatch(p.id, { by: agentA });
  assert.equal(r.code, "self-approval");
  assert.equal(db.getGuidancePatch(p.id).state, "pending");
});

test("合入产生新版本，source=guidance，可追到补丁与发起人", () => {
  const db = freshRole();
  const { patch: p } = db.submitGuidancePatch(patch());
  const r = db.mergeGuidancePatch(p.id, { by: human });
  assert.equal(r.version, 1);
  assert.equal(db.getRoleState("f1", "m1").organs.charter, "new");
  const [v] = db.listRoleVersions("f1", "m1", { source: "guidance" });
  assert.equal(v.patchId, p.id);
  assert.equal(v.actor, "human:owner@x");
});

test("期间角色自我进化 ⇒ 基版本过期，拒合", () => {
  const db = freshRole();
  const { patch: p } = db.submitGuidancePatch(patch());
  db.commitRoleVersion({ fleetId: "f1", memberId: "m1", organs: { charter: "self-learned" }, source: "self" });
  const r = db.mergeGuidancePatch(p.id, { by: human });
  assert.equal(r.code, "stale-base");
  assert.equal(db.getRoleState("f1", "m1").organs.charter, "self-learned");
});

test("版本史按来源筛看", () => {
  const db = freshRole();
  db.commitRoleVersion({ fleetId: "f1", memberId: "m1", organs: { charter: "a" }, source: "self" });
  const { patch: p } = db.submitGuidancePatch(patch({ baseVersion: 1 }));
  db.mergeGuidancePatch(p.id, { by: human });
  assert.deepEqual(db.listRoleVersions("f1", "m1").map((v) => v.source), ["self", "guidance"]);
  assert.equal(db.listRoleVersions("f1", "m1", { source: "self" }).length, 1);
});

test("驳回需理由且终态", () => {
  const db = freshRole();
  const { patch: p } = db.submitGuidancePatch(patch());
  assert.ok(db.rejectGuidancePatch(p.id, { by: human }).error);
  assert.ok(db.rejectGuidancePatch(p.id, { by: human, reason: "off-charter" }).ok);
  assert.ok(db.mergeGuidancePatch(p.id, { by: human }).error);
});
