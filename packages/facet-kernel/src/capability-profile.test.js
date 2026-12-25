// kernel: capability-profile/1 — team/role capability need profiles resolved
// into per-role capability-set/1 snapshots (pure functions, zero IO).

import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPABILITY_PROFILE_RESOLVE_SCHEMA,
  CAPABILITY_PROFILE_SCHEMA,
  resolveCapabilityProfile,
  validateCapabilityProfile,
} from "./capability-profile.js";

const CATALOG = [
  {
    id: "demo-pack:alpha",
    pack: "demo-pack",
    kind: "skill",
    ref: "alpha",
    summary: "甲：目标对齐",
    cost: 300,
    costSource: "declared",
    origin: "declared",
    requires: [],
    permissions: [],
    roles: ["proposer"],
    triggers: ["新需求"],
  },
  {
    id: "demo-pack:beta",
    pack: "demo-pack",
    kind: "skill",
    ref: "beta",
    summary: "乙：验证",
    cost: 200,
    costSource: "declared",
    origin: "declared",
    requires: [],
    permissions: [],
    roles: ["verifier"],
    triggers: ["验证"],
  },
  {
    id: "demo-pack:gate",
    pack: "demo-pack",
    kind: "skill",
    ref: "gate",
    summary: "丙：需要权限",
    cost: 120,
    costSource: "declared",
    origin: "declared",
    requires: [],
    permissions: ["demo.admin"],
    roles: [],
    triggers: ["切权限"],
  },
];

function profile(overrides = {}) {
  return {
    schema: CAPABILITY_PROFILE_SCHEMA,
    id: "demo-team",
    name: "示例团队",
    roles: [
      { id: "proposer", goals: ["来了一个新需求"], required: ["demo-pack:alpha"], budget: { maxTokens: 2000 } },
      { id: "verifier", goals: ["做验证"], required: ["demo-pack:beta"], budget: { maxTokens: 2000 } },
    ],
    ...overrides,
  };
}

test("validateCapabilityProfile: valid profile passes; schema/id/roles/goals/budget errors are named", () => {
  assert.deepEqual(validateCapabilityProfile(profile()), { ok: true, errors: [] });
  assert.equal(validateCapabilityProfile(null).ok, false);
  const bad = validateCapabilityProfile({
    schema: "capability-profile/0",
    id: "Bad Id!",
    roles: [
      { id: "r", goals: [], budget: { maxTokens: 0, nope: 1 } },
      { id: "r", goals: "not-array" },
    ],
  });
  assert.equal(bad.ok, false);
  const joined = bad.errors.join("\n");
  for (const needle of ["schema", "id 必填", "goals", "budget.maxTokens", "未知键", "重复", "goals 必须是字符串数组"]) {
    assert.ok(joined.includes(needle), `expected error mentioning '${needle}' in:\n${joined}`);
  }
});

test("validateCapabilityProfile: static skills/MCP isolation fields are rejected at top level and on roles", () => {
  for (const key of ["skills", "mcpServers", "staticSkills", "staticMcp", "allowedSkills", "allowedMcps"]) {
    const top = validateCapabilityProfile(profile({ [key]: ["alpha"] }));
    assert.equal(top.ok, false, `top-level ${key} must be rejected`);
    assert.ok(top.errors.some((e) => e.includes(key) && e.includes("静态隔离")), `top-level ${key} error should name it`);
    const roleLevel = profile();
    roleLevel.roles[0][key] = ["alpha"];
    const bad = validateCapabilityProfile(roleLevel);
    assert.equal(bad.ok, false, `role-level ${key} must be rejected`);
  }
});

test("resolveCapabilityProfile: each role gets its own snapshot; shared atoms are referenced, not copied; digests differ", () => {
  const doc = profile();
  doc.roles[0].required = ["demo-pack:alpha"];
  doc.roles[1].required = ["demo-pack:alpha", "demo-pack:beta"];
  const resolved = resolveCapabilityProfile({ profile: doc, catalog: CATALOG });
  assert.equal(resolved.schema, CAPABILITY_PROFILE_RESOLVE_SCHEMA);
  assert.equal(resolved.profileId, "demo-team");
  assert.equal(resolved.roleCount, 2);
  const [proposer, verifier] = resolved.roles;
  assert.equal(proposer.roleId, "proposer");
  assert.equal(verifier.roleId, "verifier");
  const ids = (r) => r.snapshot.selected.map((s) => s.id);
  assert.deepEqual(ids(proposer), ["demo-pack:alpha"]);
  assert.deepEqual(ids(verifier), ["demo-pack:alpha", "demo-pack:beta"]);
  assert.notEqual(proposer.snapshot.digest, verifier.snapshot.digest, "different role/goal → different digest");
  // both reference the SAME catalog atom id; context manifest carries refs/summaries only
  assert.deepEqual(resolved.atomsReferenced, ["demo-pack:alpha", "demo-pack:beta"]);
  assert.deepEqual(proposer.context.map((c) => [c.id, c.ref, c.why]), [["demo-pack:alpha", "alpha", "required"]]);
  assert.ok(verifier.context.every((c) => !("body" in c) && !("content" in c)), "context manifest carries atom references, never skill bodies");
  assert.deepEqual(resolved.digests, { proposer: proposer.snapshot.digest, verifier: verifier.snapshot.digest });
  // same role via onlyRole resolves identically (deterministic)
  const single = resolveCapabilityProfile({ profile: doc, catalog: CATALOG, onlyRole: "verifier" });
  assert.equal(single.roleCount, 1);
  assert.equal(single.roles[0].snapshot.digest, verifier.snapshot.digest);
});

test("resolveCapabilityProfile: permissions declared in a profile are requests only (fail-closed until granted)", () => {
  const doc = profile({ roles: [{ id: "admin", goals: ["要切权限"], required: ["demo-pack:gate"], permissions: ["demo.admin"] }] });
  assert.throws(
    () => resolveCapabilityProfile({ profile: doc, catalog: CATALOG }),
    (err) => err.code === "PERMISSION_DENIED" && err.details.missing.includes("demo.admin"),
    "required atom needing ungranted permission fails closed",
  );
  const granted = resolveCapabilityProfile({ profile: doc, catalog: CATALOG, grants: { admin: ["demo.admin"] } });
  assert.deepEqual(granted.roles[0].grantedPermissions, ["demo.admin"]);
  assert.deepEqual(granted.roles[0].requestedPermissions, ["demo.admin"]);
  assert.deepEqual(granted.roles[0].snapshot.selected.map((s) => s.id), ["demo-pack:gate"]);

  // optional permission atom without grant: excluded(reason=permission), not selected
  const optionalDoc = profile({ roles: [{ id: "admin", goals: ["要切权限"], permissions: ["demo.admin"], budget: { maxTokens: 8000 } }] });
  const denied = resolveCapabilityProfile({ profile: optionalDoc, catalog: CATALOG });
  assert.deepEqual(denied.roles[0].snapshot.selected.map((s) => s.id), []);
  assert.ok(denied.roles[0].snapshot.excluded.some((e) => e.id === "demo-pack:gate" && e.reason === "permission"));
});

test("resolveCapabilityProfile: invalid profile / unknown role / unknown atom / over-budget required all throw structured errors", () => {
  assert.throws(() => resolveCapabilityProfile({ profile: { schema: "x" }, catalog: CATALOG }), (err) => err.code === "INVALID_PROFILE" && Array.isArray(err.details.errors));
  assert.throws(() => resolveCapabilityProfile({ profile: profile(), catalog: CATALOG, onlyRole: "nobody" }), (err) => err.code === "UNKNOWN_ROLE" && err.details.roles.join(",") === "proposer,verifier");
  const missingAtom = profile({ roles: [{ id: "r", goals: ["g"], required: ["demo-pack:nope"] }] });
  assert.throws(() => resolveCapabilityProfile({ profile: missingAtom, catalog: CATALOG }), (err) => err.code === "UNKNOWN_CAPABILITY");
  const tight = profile({ roles: [{ id: "r", goals: ["g"], required: ["demo-pack:alpha"], budget: { maxTokens: 100 } }] });
  assert.throws(() => resolveCapabilityProfile({ profile: tight, catalog: CATALOG }), (err) => err.code === "CAPABILITY_BUDGET_EXCEEDED");
});

test("resolveCapabilityProfile: profile-level budget is a default, role budget overrides it", () => {
  const doc = profile({
    budget: { maxTokens: 1000 },
    roles: [
      { id: "a", goals: ["来了一个新需求"], required: ["demo-pack:alpha"] },
      { id: "b", goals: ["做验证"], required: ["demo-pack:beta"], budget: { maxTokens: 500 } },
    ],
  });
  const resolved = resolveCapabilityProfile({ profile: doc, catalog: CATALOG });
  const byId = Object.fromEntries(resolved.roles.map((r) => [r.roleId, r.snapshot.budget.maxTokens]));
  assert.equal(byId.a, 1000);
  assert.equal(byId.b, 500);
});

test("resolveCapabilityProfile: role.optional preferences are honored as optional (why=optional), not required", () => {
  const doc = profile({ roles: [{ id: "r", goals: ["做验证"], required: ["demo-pack:beta"], optional: ["demo-pack:alpha"], budget: { maxTokens: 2000 } }] });
  const resolved = resolveCapabilityProfile({ profile: doc, catalog: CATALOG });
  const snap = resolved.roles[0].snapshot;
  // alpha's triggers (新需求) do NOT match goal 做验证, yet explicit optional selects it
  assert.deepEqual(snap.selected.map((s) => [s.id, s.why]), [["demo-pack:beta", "required"], ["demo-pack:alpha", "optional"]]);
  assert.deepEqual(resolved.roles[0].context.map((c) => [c.id, c.why]), [["demo-pack:beta", "required"], ["demo-pack:alpha", "optional"]]);

  // optional stays non-required: over budget → deferred(budget), no CAPABILITY_BUDGET_EXCEEDED
  const tightDoc = profile({ roles: [{ id: "r", goals: ["做验证"], required: ["demo-pack:beta"], optional: ["demo-pack:alpha"], budget: { maxTokens: 250 } }] });
  const tight = resolveCapabilityProfile({ profile: tightDoc, catalog: CATALOG });
  assert.deepEqual(tight.roles[0].snapshot.selected.map((s) => s.id), ["demo-pack:beta"]);
  assert.ok(tight.roles[0].snapshot.deferred.some((d) => d.id === "demo-pack:alpha" && d.reason === "budget"));

  // unknown optional id fails closed
  const badDoc = profile({ roles: [{ id: "r", goals: ["g"], optional: ["demo-pack:nope"] }] });
  assert.throws(() => resolveCapabilityProfile({ profile: badDoc, catalog: CATALOG }), (err) => err.code === "UNKNOWN_CAPABILITY");

  // optional with ungranted permission → excluded(reason=permission), not selected
  const gateDoc = profile({ roles: [{ id: "r", goals: ["g"], optional: ["demo-pack:gate"], permissions: ["demo.admin"] }] });
  const gate = resolveCapabilityProfile({ profile: gateDoc, catalog: CATALOG });
  assert.deepEqual(gate.roles[0].snapshot.selected.map((s) => s.id), []);
  assert.ok(gate.roles[0].snapshot.excluded.some((e) => e.id === "demo-pack:gate" && e.reason === "permission"));
});
