// Team-builder RBAC story (us-tb-rbac-by-preference) tests:
// A1 four-layer intersection + single decision point + decision record
// A2 revoke takes effect on next call with opposite verdicts in records
// A3 unknown permission item fails closed with 「待 agent-rbac 裁决」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFleetTemplate } from "../server/fleet-template.js";
import { provisionFleetFromTemplate } from "../server/fleet-provisioner.js";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import {
  compileTeamRbac,
  evaluateTeamMemberCall,
  revokeTeamPermission,
  TEAM_RBAC_PENDING,
} from "../lib/team-rbac.js";

function template(extra = {}) {
  return {
    mcpServers: [{ registryName: "fd-memory", allowTools: ["memory_query"] }],
    fleet: {
      name: "RBAC Team",
      members: [
        {
          ref: "publisher",
          title: "Publisher",
          target: { kind: "existing-persona", id: "p1" },
          rbac: [
            { action: "update", resource: "api:packs/publish" },
            { action: "call", resource: "tool:memory_query" },
            { action: "call", resource: "tool:secret_tool" },
          ],
        },
      ],
      rbac: {
        userPreferences: [
          { action: "update", resource: "api:packs/*" },
          { action: "create", resource: "api:packs/publish" },
          { action: "call", resource: "tool:memory_query" },
        ],
        teamGrants: [
          { action: "update", resource: "api:packs/publish" },
          { action: "call", resource: "tool:*" },
        ],
      },
      ...extra,
    },
  };
}

test("A3: unknown permission items fail closed and name 待 agent-rbac 裁决", () => {
  const badAction = template();
  badAction.fleet.members[0].rbac.push({ action: "publish", resource: "api:packs/publish" });
  const parsed = parseFleetTemplate(badAction);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, "team_rbac_unknown_permission");
  assert.match(parsed.error, new RegExp(TEAM_RBAC_PENDING));

  const badField = template();
  badField.fleet.rbac.teamGrants.push({ action: "read", resource: "api:x", scope: "all" });
  const parsed2 = parseFleetTemplate(badField);
  assert.equal(parsed2.ok, false);
  assert.match(parsed2.error, new RegExp(TEAM_RBAC_PENDING));

  const badSection = template({ rbac: { userPreferences: [], teamGrants: [], extraGrants: [] } });
  const parsed3 = parseFleetTemplate(badSection);
  assert.equal(parsed3.ok, false);
  assert.match(parsed3.error, new RegExp(TEAM_RBAC_PENDING));
});

test("A1: effective permissions are the four-layer intersection (narrow only)", () => {
  const out = compileTeamRbac({
    userPreferences: [
      { action: "update", resource: "api:packs/*" },
      { action: "create", resource: "api:packs/publish" },
      { action: "call", resource: "tool:memory_query" },
    ],
    teamGrants: [
      { action: "update", resource: "api:packs/publish" },
      { action: "call", resource: "tool:*" },
    ],
    roleDeclaration: [
      { action: "update", resource: "api:packs/publish" },
      { action: "call", resource: "tool:memory_query" },
      { action: "call", resource: "tool:secret_tool" },
    ],
    packAllowTools: ["memory_query"],
  });
  assert.equal(out.ok, true);
  assert.deepEqual(
    out.permissions.map((p) => `${p.action} ${p.resource}`).sort(),
    ["call tool:memory_query", "update api:packs/publish"],
  );
  // create was in userPreferences+role but not teamGrants; secret_tool was in
  // role+teamGrants but not pack allowTools — neither can leak through.
  assert.equal(out.permissions.some((p) => p.action === "create"), false);
  assert.equal(out.permissions.some((p) => p.resource === "tool:secret_tool"), false);
});

test("A1/A2: provision stores compiled RBAC; single decision point records allow then deny after revoke", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-rbac-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  const out = await provisionFleetFromTemplate({
    packId: "pack-rbac",
    version: 1,
    manifest: template(),
    ownerEmail: "owner@example.com",
    deps: {
      db,
      resolveExisting: () => true,
      catalogAgentIds: () => new Set(),
      reconcile: async () => {},
      syncMemoryPolicy: async () => ({ ok: true }),
    },
  });
  assert.equal(out.ok, true);
  const member = db.listMembers(out.fleet.id)[0];
  assert.ok(member.rbac, "member carries compiled rbac");
  assert.equal(member.rbac.restricted, true);
  assert.equal(member.rbac.permissions.length, 2);

  const principal = {
    kind: "agent",
    id: member.id,
    teamId: out.fleet.id,
    roleId: member.ref,
    ownerId: out.fleet.ownerEmail,
  };

  const first = evaluateTeamMemberCall({
    principal,
    memberRbac: member.rbac,
    action: "update",
    resource: "api:packs/publish",
    channel: "test",
  });
  assert.equal(first.allowed, true);
  const rec1 = db.appendRbacDecision({
    fleetId: out.fleet.id,
    memberId: member.id,
    record: first.record,
  });
  assert.equal(rec1.principalId, member.id);
  assert.equal(rec1.action, "update");
  assert.equal(rec1.resource, "api:packs/publish");
  assert.equal(rec1.verdict, "allow");
  assert.ok(rec1.reason);

  // Out-of-scope call is denied by the same decision point and recorded.
  const denied = evaluateTeamMemberCall({
    principal,
    memberRbac: member.rbac,
    action: "delete",
    resource: "api:packs/publish",
    channel: "test",
  });
  assert.equal(denied.allowed, false);
  db.appendRbacDecision({ fleetId: out.fleet.id, memberId: member.id, record: denied.record });

  // Revoke the only matching permission; no re-login/token change.
  const revoked = revokeTeamPermission(member.rbac, { action: "update", resource: "api:packs/publish" });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.removed, 1);
  const updated = db.updateMember(member.id, { rbac: revoked.rbac });
  assert.equal(updated.rbac.permissions.length, 1);

  const second = evaluateTeamMemberCall({
    principal,
    memberRbac: db.getMember(member.id).rbac,
    action: "update",
    resource: "api:packs/publish",
    channel: "test",
  });
  assert.equal(second.allowed, false);
  assert.equal(second.verdict, "default-deny");
  const rec2 = db.appendRbacDecision({
    fleetId: out.fleet.id,
    memberId: member.id,
    record: second.record,
  });
  assert.equal(rec2.verdict, "default-deny");

  const decisions = db.listRbacDecisions(out.fleet.id, member.id, { limit: 10 });
  assert.equal(decisions.length, 3);
  const allowRecs = decisions.filter((d) => d.verdict === "allow");
  const denyRecs = decisions.filter((d) => d.verdict === "default-deny");
  assert.equal(allowRecs.length, 1);
  assert.ok(denyRecs.length >= 1);
});