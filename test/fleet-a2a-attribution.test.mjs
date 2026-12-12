import test from "node:test";
import assert from "node:assert/strict";
import { isAttributableTargetKind } from "../server/routes/fleets-db.js";
import { normalizeSelfIdentity } from "../server/fleet-reports.js";

const a2aMember = {
  id: "m_1",
  fleetId: "fleet_1",
  title: "甲岗",
  targetKind: "a2a",
  targetId: "registry-packs-p1-acp-alpha",
};

test("a2a is an attributable target kind (fleet_post + self-report)", () => {
  assert.equal(isAttributableTargetKind("a2a"), true);
  assert.equal(isAttributableTargetKind("persona"), true);
  assert.equal(isAttributableTargetKind("auditor"), true);
  assert.equal(isAttributableTargetKind("tool"), false);
  assert.equal(isAttributableTargetKind("cluster"), false);
  assert.equal(isAttributableTargetKind(undefined), false);
});

test("self identity from an a2a post normalizes when fleet/member/persona agree", () => {
  const self = normalizeSelfIdentity(
    { fleetId: "fleet_1", memberId: "m_1", persona: "registry-packs-p1-acp-alpha" },
    [a2aMember],
  );
  assert.ok(self);
  assert.equal(self.memberId, "m_1");
});

test("self identity is refused when the member belongs to another fleet", () => {
  const self = normalizeSelfIdentity(
    { fleetId: "fleet_other", memberId: "m_1", persona: "registry-packs-p1-acp-alpha" },
    [a2aMember],
  );
  assert.equal(self, null);
});

test("self identity is refused when the persona does not match the post target", () => {
  const self = normalizeSelfIdentity(
    { fleetId: "fleet_1", memberId: "m_1", persona: "registry-packs-p1-acp-beta" },
    [a2aMember],
  );
  assert.equal(self, null);
});
