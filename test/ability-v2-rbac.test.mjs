import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { decideAbilityWrite, ABILITY_WRITE_ACTIONS } from "../lib/ability-auth.js";
import { registerAbilityRoutes } from "../facet/ability-routes.js";

const ACTION_RESOURCES = {
  publish: "api:ability/publish",
  channelMove: "api:ability/channel-move",
  lifecycleSet: "api:ability/lifecycle-set",
  relationRecord: "api:ability/relation-record",
  mountRefresh: "api:ability/mount-refresh",
  mountsRefresh: "api:ability/mounts-refresh",
  grantsSet: "api:ability/grants-set",
  validate: "api:ability/validate",
  resolve: "api:ability/resolve",
};

function rbacWith(policies) {
  return {
    store: {
      livePolicies: async () => (typeof policies === "function" ? policies() : policies),
    },
  };
}

function manifest(version = "1.0.0") {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规并核验效力",
    version,
    skills: [{ name: "research", content: "检索指引" }],
  };
}

test("ABILITY_WRITE_ACTIONS descriptors and rbac service manifest stay aligned", () => {
  const manifestDoc = JSON.parse(fs.readFileSync(new URL("../rbac/services/ability.json", import.meta.url), "utf8"));
  assert.equal(manifestDoc.service, "ability");
  assert.deepEqual(manifestDoc.actions.map((a) => a.name).sort(), Object.values(ABILITY_WRITE_ACTIONS).map((d) => d.resource.replace("api:ability/", "")).sort());
  for (const [key, resource] of Object.entries(ACTION_RESOURCES)) {
    assert.equal(ABILITY_WRITE_ACTIONS[key].resource, resource);
    assert.ok(manifestDoc.actions.some((a) => a.name === resource.replace("api:ability/", "")), `manifest missing ${key}`);
  }
});

test("decideAbilityWrite: auth, validation, legacy group fallback, policy allow/deny, fail-closed", async () => {
  const invalid = await decideAbilityWrite({ user: { email: "a@b" }, descriptor: "nope" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.error, "ability_action_invalid");

  const anonymous = await decideAbilityWrite({ user: null, descriptor: "publish" });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.error, "authentication_required");

  const reader = { email: "reader@example.com", groups: ["reader"] };
  const creator = { email: "owner@example.com", groups: ["creators"] };

  let out = await decideAbilityWrite({ user: creator, descriptor: "publish" });
  assert.equal(out.ok, true);
  assert.equal(out.verdict, "group-allow");
  out = await decideAbilityWrite({ user: reader, descriptor: "publish" });
  assert.equal(out.ok, false);
  assert.equal(out.status, 403);
  assert.equal(out.error, "forbidden");

  // No matching policy + RBAC store present still falls back to the legacy group gate.
  out = await decideAbilityWrite({ user: reader, descriptor: "publish", rbac: rbacWith([]) });
  assert.equal(out.ok, false);
  assert.equal(out.error, "forbidden");

  const allowPolicy = {
    id: "allow-editor-grants",
    principal: { kind: "user", id: "editor@example.com" },
    actions: ["update"],
    resource: "api:ability/grants-set",
    effect: "allow",
    mode: "enforce",
  };
  out = await decideAbilityWrite({
    user: { email: "editor@example.com", groups: ["reader"] },
    descriptor: "grantsSet",
    rbac: rbacWith([allowPolicy]),
  });
  assert.equal(out.ok, true);
  assert.equal(out.verdict, "allow");
  assert.equal(out.explicit, true);

  const denyPolicy = {
    id: "deny-owner-grants",
    principal: { kind: "user", id: "owner@example.com" },
    actions: ["update"],
    resource: "api:ability/grants-set",
    effect: "deny",
    mode: "enforce",
  };
  out = await decideAbilityWrite({ user: creator, descriptor: "grantsSet", rbac: rbacWith([denyPolicy]) });
  assert.equal(out.ok, false);
  assert.equal(out.status, 403);
  assert.equal(out.error, "rbac_denied");
  assert.equal(out.extra.policyId, "deny-owner-grants");
  assert.equal(out.extra.verdict, "deny");

  // deny wins over allow for the same principal
  out = await decideAbilityWrite({ user: creator, descriptor: "grantsSet", rbac: rbacWith([
    { ...allowPolicy, id: "allow-owner", principal: { kind: "user", id: "owner@example.com" } },
    denyPolicy,
  ]) });
  assert.equal(out.ok, false);
  assert.equal(out.error, "rbac_denied");

  out = await decideAbilityWrite({
    user: creator,
    descriptor: "publish",
    rbac: rbacWith(() => { throw new Error("policy db offline"); }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.status, 403);
  assert.equal(out.error, "rbac_error");
  assert.match(out.message, /permission check failed: policy db offline/);
});

test("ability routes: grants/contract-events reads + RBAC-gated writes + fail-closed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ability-rbac-routes-"));
  const { db } = openFacetDatabase({ file: path.join(dir, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const app = express();
  app.use(express.json());
  let currentUser = null;
  let policies = [];
  let policyError = null;
  registerAbilityRoutes(app, {
    store,
    resolveUser: () => currentUser,
    rbac: rbacWith(() => {
      if (policyError) throw policyError;
      return policies;
    }),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    let r = await request("GET", "/api/abilities/grants");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-grants/1");
    assert.equal(r.body.count, 0);
    r = await request("GET", "/api/abilities/contract-events");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-contract-events/1");
    assert.equal(r.body.count, 0);

    // Reader cannot write grants (no policy, not in creator groups).
    currentUser = { email: "reader@example.com", groups: ["reader"] };
    r = await request("PUT", "/api/abilities/grants", { agentId: "a1", permissions: ["legal:read"] });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "forbidden");

    // Explicit allow policy lets a non-creator write grants.
    policies = [{
      id: "allow-reader-grant-set",
      principal: { kind: "user", id: "reader@example.com" },
      actions: ["update"],
      resource: "api:ability/grants-set",
      effect: "allow",
      mode: "enforce",
    }];
    r = await request("PUT", "/api/abilities/grants", { agentId: "a1", permissions: ["legal:read"] });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.deepEqual(r.body.grant.permissions, ["legal:read"]);
    assert.equal(r.body.grant.updatedBy, "reader@example.com");

    r = await request("GET", "/api/abilities/grants?scopeType=agent&scopeId=a1");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.grants[0].scopeId, "a1");

    r = await request("PUT", "/api/abilities/grants", { agentId: "a1", permissions: "not-an-array" });
    assert.equal(r.status, 400, "non-array permissions are rejected");
    assert.match(String(r.body.error), /grant|permission/);

    // Explicit allow policy applies to publish too.
    policies = [{
      id: "allow-reader-publish",
      principal: { kind: "user", id: "reader@example.com" },
      actions: ["create"],
      resource: "api:ability/publish",
      effect: "allow",
      mode: "enforce",
    }];
    r = await request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    assert.equal(r.body.abilityId, "legal-research");

    // Explicit deny beats creator group membership.
    currentUser = { email: "owner@example.com", groups: ["creators"] };
    policies = [{
      id: "deny-owner-grant-set",
      principal: { kind: "user", id: "owner@example.com" },
      actions: ["update"],
      resource: "api:ability/grants-set",
      effect: "deny",
      mode: "enforce",
    }];
    r = await request("PUT", "/api/abilities/grants", { agentId: "a1", permissions: ["legal:read"] });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "rbac_denied");
    assert.equal(r.body.policyId, "deny-owner-grant-set");

    // Unauthenticated write still rejected before policy lookup.
    currentUser = null;
    r = await request("POST", "/api/abilities/mounts/refresh", {});
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "authentication_required");

    // Policy load failure fails closed.
    currentUser = { email: "owner@example.com", groups: ["creators"] };
    policyError = new Error("policy store offline");
    r = await request("POST", "/api/abilities/mounts/refresh", {});
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "rbac_error");
    policyError = null;

    // Contract events are queryable through the read face with filters.
    const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*" }], agentId: "a1", mode: "resident" });
    const blocked = store.recordContractEvent({
      mountId: mount.mountId,
      agentId: "a1",
      sessionId: "s1",
      harness: "doubao-acp",
      mode: "resident",
      abilities: [{ id: "legal-research", version: "1.0.0" }],
      ok: false,
      violations: [{ code: "permission_missing", permission: "legal:write", message: "missing" }],
      error: "blocked",
    });
    store.recordContractEvent({
      mountId: mount.mountId,
      agentId: "a1",
      abilities: [{ id: "legal-research", version: "1.0.0" }],
      ok: true,
      error: null,
    });
    r = await request("GET", "/api/abilities/contract-events?abilityId=legal-research&ok=false&code=permission_missing");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.events[0].id, blocked.id);
    assert.equal(r.body.events[0].contract, null);
    assert.deepEqual(r.body.events[0].abilityEntries, [{ id: "legal-research", version: "1.0.0", digest: null }]);
    assert.equal(r.body.events[0].violations[0].code, "permission_missing");
    r = await request("GET", "/api/abilities/contract-events?abilityId=legal-research&version=1.0.0");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 2);
    r = await request("GET", "/api/abilities/contract-events?abilityId=legal-research&version=9.9.9");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 0);
    r = await request("GET", `/api/abilities/contract-events?mountId=${mount.mountId}`);
    assert.equal(r.body.count, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
