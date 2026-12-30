// lib/capability-permissions.js — capability permissions decided by the ONE
// agent RBAC decision point (lib/rbac-decision.js), no second engine, no memo.

import test from "node:test";
import assert from "node:assert/strict";
import {
  capabilityPermissionResource,
  normalizeRbacPolicies,
  parsePrincipalSpec,
  permissionsFromCatalog,
  rbacPermissionDecisions,
} from "./capability-permissions.js";

const allowOnboarding = {
  id: "p-onboarding",
  principal: { kind: "agent", id: "demo" },
  resource: "capability:rbac.onboarding",
  actions: ["call"],
  effect: "allow",
  mode: "enforce",
};

const denyOnboarding = {
  id: "p-deny",
  principal: { kind: "agent", id: "demo" },
  resource: "capability:rbac.onboarding",
  actions: ["call"],
  effect: "deny",
  mode: "enforce",
};

test("parsePrincipalSpec: kind:id round-trips, malformed input is USAGE", () => {
  assert.deepEqual(parsePrincipalSpec("agent:demo"), { kind: "agent", id: "demo" });
  assert.deepEqual(parsePrincipalSpec("agent:team:tide:worker"), { kind: "agent", id: "team:tide:worker" });
  assert.deepEqual(parsePrincipalSpec({ kind: "user", id: "u1" }), { kind: "user", id: "u1" });
  for (const bad of ["", "demo", "agent:", ":demo", "robot:demo", "agent:  ", null, 42, ["agent:demo"]]) {
    assert.throws(() => parsePrincipalSpec(bad), (err) => err.code === "USAGE", `should reject ${JSON.stringify(bad)}`);
  }
});

test("normalizeRbacPolicies accepts array or {policies} and fails closed on any invalid entry", () => {
  assert.equal(normalizeRbacPolicies([allowOnboarding]).ok, true);
  assert.equal(normalizeRbacPolicies({ policies: [allowOnboarding, denyOnboarding] }).policies.length, 2);
  const bad = normalizeRbacPolicies([allowOnboarding, { id: "x", principal: { kind: "robot", id: "a" }, resource: "r", actions: ["read"], effect: "allow" }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.policies.length, 0, "invalid document grants nothing");
  assert.ok(bad.errors.some((e) => e.includes("policies[1]")));
  assert.equal(normalizeRbacPolicies({ nope: true }).ok, false);
  assert.equal(normalizeRbacPolicies("[]").ok, false);
});

test("resource convention is capability:<permission>", () => {
  assert.equal(capabilityPermissionResource("rbac.onboarding"), "capability:rbac.onboarding");
});

test("permissionsFromCatalog unions declared permissions and ignores blank/non-string entries", () => {
  const atoms = [
    { id: "a", permissions: ["rbac.onboarding", "x.y"] },
    { id: "b", permissions: ["rbac.onboarding", "  ", 7, ""] },
    { id: "c" },
    { id: "d", permissions: "nope" },
  ];
  assert.deepEqual(permissionsFromCatalog(atoms), ["rbac.onboarding", "x.y"]);
  assert.deepEqual(permissionsFromCatalog([]), []);
});

test("allow policy grants; decision record carries permission/verdict/reason/policyId", () => {
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies: [allowOnboarding], permissions: ["rbac.onboarding"] });
  assert.deepEqual(out.granted, ["rbac.onboarding"]);
  assert.equal(out.decisions.length, 1);
  assert.deepEqual(
    { permission: out.decisions[0].permission, verdict: out.decisions[0].verdict, policyId: out.decisions[0].policyId, mode: out.decisions[0].mode },
    { permission: "rbac.onboarding", verdict: "allow", policyId: "p-onboarding", mode: "enforce" },
  );
  assert.equal(typeof out.decisions[0].reason, "string");
  assert.equal(out.decisions[0].decision, true);
});

test("no policy → default deny (fail-closed): nothing granted, verdict default-deny", () => {
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies: [], permissions: ["rbac.onboarding"] });
  assert.deepEqual(out.granted, []);
  assert.equal(out.decisions[0].verdict, "default-deny");
  assert.equal(out.decisions[0].decision, false);
  assert.equal(out.decisions[0].policyId, null);
});

test("deny wins over allow (one decision point's precedence, not re-implemented here)", () => {
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies: [allowOnboarding, denyOnboarding], permissions: ["rbac.onboarding"] });
  assert.deepEqual(out.granted, []);
  assert.equal(out.decisions[0].verdict, "deny");
  assert.equal(out.decisions[0].policyId, "p-deny");
});

test("principal mismatch does not grant", () => {
  const other = { ...allowOnboarding, id: "p-other", principal: { kind: "agent", id: "someone-else" } };
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies: [other], permissions: ["rbac.onboarding"] });
  assert.deepEqual(out.granted, []);
  assert.equal(out.decisions[0].verdict, "default-deny");
});

test("wildcard agent principal and capability:* prefix policies both work", () => {
  const wildcard = { id: "p-star", principal: { kind: "agent", id: "*" }, resource: "capability:*", actions: ["call"], effect: "allow", mode: "enforce" };
  const out = rbacPermissionDecisions({ principal: "agent:anyone", policies: [wildcard], permissions: ["a.b", "c.d"] });
  assert.deepEqual(out.granted, ["a.b", "c.d"]);
  assert.deepEqual(out.decisions.map((d) => d.permission), ["a.b", "c.d"]);
});

test("only action call is asked: a read-only policy does not grant a capability", () => {
  const readOnly = { ...allowOnboarding, id: "p-read", actions: ["read"] };
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies: [readOnly], permissions: ["rbac.onboarding"] });
  assert.deepEqual(out.granted, []);
});

test("revocation takes effect on the next call (policies are passed in, never held)", () => {
  const first = rbacPermissionDecisions({ principal: "agent:demo", policies: [allowOnboarding], permissions: ["rbac.onboarding"] });
  assert.deepEqual(first.granted, ["rbac.onboarding"]);
  const revoked = [{ ...allowOnboarding, revokedAt: "2026-12-25T00:00:00.000Z" }];
  const second = rbacPermissionDecisions({ principal: "agent:demo", policies: revoked, permissions: ["rbac.onboarding"] });
  assert.deepEqual(second.granted, []);
  const removed = rbacPermissionDecisions({ principal: "agent:demo", policies: [], permissions: ["rbac.onboarding"] });
  assert.deepEqual(removed.granted, []);
});

test("partial catalog: one permission granted, another default-denied; output sorted", () => {
  const policies = [allowOnboarding];
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies, permissions: ["zzz.last", "rbac.onboarding", "aaa.first"] });
  assert.deepEqual(out.decisions.map((d) => `${d.permission}=${d.verdict}`), ["aaa.first=default-deny", "rbac.onboarding=allow", "zzz.last=default-deny"]);
  assert.deepEqual(out.granted, ["rbac.onboarding"]);
});

test("empty permission list: no decisions and no grants", () => {
  const out = rbacPermissionDecisions({ principal: "agent:demo", policies: [allowOnboarding], permissions: [] });
  assert.deepEqual(out, { granted: [], decisions: [] });
});