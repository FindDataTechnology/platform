import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { registerAbilityRoutes } from "./ability-routes.js";

let seq = 0;
async function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
}

function manifest(version, over = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规与案例并核验效力",
    version,
    skills: [{ name: "research", content: `v${version} 检索指引` }],
    ...over,
  };
}

async function setup() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ability-routes-${process.pid}-${seq}-`));
  const { db } = openFacetDatabase({ file: path.join(dir, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const app = express();
  app.use(express.json());
  let currentUser = null;
  registerAbilityRoutes(app, { store, resolveUser: () => currentUser });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (method, route, body) => {
    const r = await fetch(`${base}${route}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return {
    store,
    request,
    setUser: (u) => { currentUser = u; },
    teardown: () => new Promise((r) => server.close(r)),
  };
}

test("read routes are public; publish requires creators/platform group", async () => {
  const s = await setup();
  try {
    let r = await s.request("GET", "/api/abilities");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-catalog/2");
    assert.equal(r.body.count, 0);

    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 401);

    s.setUser({ email: "reader@example.com", groups: ["reader"] });
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 403);

    s.setUser({ email: "owner@example.com", groups: ["creators"] });
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    assert.equal(r.body.abilityId, "legal-research");
    assert.equal(r.body.version, "1.0.0");
    assert.ok(r.body.digest);

    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 200);
    assert.equal(r.body.unchanged, true);
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0", { description: "改一下" }) });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "ability_version_immutable");

    r = await s.request("POST", "/api/abilities/validate", { manifest: manifest("2.0.0") });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    r = await s.request("POST", "/api/abilities/validate", { manifest: manifest("bad") });
    assert.equal(r.status, 400);
    assert.equal(r.body.ok, false);
  } finally {
    await s.teardown();
  }
});

test("GET detail/version, resolve, refresh, and packId routes work end-to-end", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    r = await s.request("GET", "/api/abilities/legal-research");
    assert.equal(r.status, 200);
    assert.equal(r.body.ability.version, "1.0.0");
    r = await s.request("GET", "/api/abilities/legal-research/versions/1.0.0");
    assert.equal(r.status, 200);
    assert.equal(r.body.version, "1.0.0");
    r = await s.request("GET", "/api/abilities/legal-research/versions/9.9.9");
    assert.equal(r.status, 404);
    r = await s.request("GET", "/api/abilities/nope");
    assert.equal(r.status, 404);

    r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research", range: "^1.0.0" }], agentId: "agent-1", mode: "resident" });
    assert.equal(r.status, 200);
    assert.equal(r.body.snapshot.schema, "ability-mount/1");
    assert.equal(r.body.snapshot.abilities[0].version, "1.0.0");
    const mountId = r.body.mountId;
    assert.ok(mountId);

    await s.request("POST", "/api/abilities", { manifest: manifest("1.2.0") });
    r = await s.request("POST", `/api/abilities/mounts/${mountId}/refresh`);
    assert.equal(r.status, 200);
    assert.equal(r.body.changed, true);
    assert.equal(r.body.snapshot.abilities[0].version, "1.2.0");

    r = await s.request("GET", `/api/abilities/mounts/${mountId}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.mount.snapshot.abilities[0].version, "1.2.0");
    assert.equal(r.body.mount.mode, "resident");

    s.store.db; // db lives in store closure; pack resolution tested in store test
    r = await s.request("POST", "/api/abilities/resolve", {});
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_refs_required");
  } finally {
    await s.teardown();
  }
});

test("lineage and spawn-execution routes expose append-only relations and execution snapshots", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0", { id: "legal-search", name: "法规检索" }) });
    assert.equal(r.status, 201);

    // Lineage write requires authentication/publish permission.
    s.setUser(null);
    r = await s.request("POST", "/api/abilities/relations", { from: "legal-research@1.0.0", to: "legal-search@1.0.0", relation: "split" });
    assert.equal(r.status, 401);
    s.setUser({ email: "reader@example.com", groups: ["reader"] });
    r = await s.request("POST", "/api/abilities/relations", { from: "legal-research@1.0.0", to: "legal-search@1.0.0", relation: "split" });
    assert.equal(r.status, 403);
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    r = await s.request("POST", "/api/abilities/relations", {
      from: "legal-research@1.0.0",
      to: "legal-search@1.0.0",
      relation: "split",
      reason: "拆分检索能力",
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.relation.relation, "split");
    r = await s.request("POST", "/api/abilities/relations", {
      from: "legal-research@1.0.0",
      to: "legal-search@1.0.0",
      relation: "split",
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.unchanged, true);
    // Deprecating blocks new resolution, so record it on an unbounded legacy ability.
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0", { id: "legacy-ability", name: "旧能力" }) });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities/relations", { from: "legacy-ability@1.0.0", relation: "deprecate" });
    assert.equal(r.status, 201);
    await s.request("POST", "/api/abilities", { manifest: manifest("1.1.0") });
    r = await s.request("GET", "/api/abilities/relations?abilityId=legal-research&direction=from");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-lineage/1");
    assert.equal(r.body.count, 1);
    assert.equal(r.body.relations[0].reason, "拆分检索能力");

    r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research", range: "^1.0.0" }, { id: "legal-search", range: "^1.0.0" }], agentId: "task-1", mode: "spawn" });
    assert.equal(r.status, 200);
    const mountId = r.body.mountId;
    const mountDigest = r.body.snapshot.digest;
    const execution = s.store.recordSpawnExecution({
      mountId,
      agentId: "task-1",
      taskId: "task-1",
      sessionId: "session-1",
      harness: "acp",
      model: "test-model",
      runtime: { schema: "spawn-runtime/1", mcpServers: ["tool-a"] },
      task: { id: "task-1", title: "双能力任务" },
    });

    r = await s.request("GET", `/api/abilities/executions/${execution.executionId}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.execution.abilityCount, 2);
    assert.equal(r.body.execution.abilitySetDigest, mountDigest);
    assert.equal(r.body.execution.sessionId, "session-1");
    r = await s.request("GET", "/api/abilities/executions?taskId=task-1");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.executions[0].executionId, execution.executionId);
    r = await s.request("GET", "/api/abilities/executions/missing");
    assert.equal(r.status, 404);
  } finally {
    await s.teardown();
  }
});

test("channel pointer moves are authenticated, audited, and mounts list by ability", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    await s.request("POST", "/api/abilities", { manifest: manifest("1.1.0") });
    await s.request("POST", "/api/abilities", { manifest: manifest("2.0.0-beta.1", { compatibility: { breaking: true } }), channel: "canary" });

    let r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research" }], agentId: "chat-1", mode: "resident" });
    const mountId = r.body.mountId;
    assert.equal(r.body.snapshot.abilities[0].version, "1.1.0");

    s.setUser(null);
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "1.0.0" });
    assert.equal(r.status, 401);
    s.setUser({ email: "reader@example.com", groups: ["reader"] });
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "1.0.0" });
    assert.equal(r.status, 403);

    s.setUser({ email: "owner@example.com", groups: ["creators"] });
    r = await s.request("PUT", "/api/abilities/legal-research/channels/canary", { version: "1.1.0", reason: "canary 收口" });
    assert.equal(r.status, 200);
    assert.equal(r.body.channel, "canary");

    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "2.0.0-beta.1" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_channel_prerelease");

    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "1.0.0", reason: "回滚" });
    assert.equal(r.status, 200);
    assert.equal(r.body.fromVersion, "1.1.0");
    assert.equal(r.body.version, "1.0.0");
    assert.equal(r.body.ability.stableVersion, "1.0.0");
    assert.equal(r.body.event.actor, "owner@example.com");

    r = await s.request("GET", "/api/abilities/channels/events?abilityId=legal-research&channel=stable");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-channel-events/1");
    assert.equal(r.body.count, 1);
    assert.equal(r.body.events[0].toVersion, "1.0.0");
    assert.equal(r.body.events[0].reason, "回滚");

    r = await s.request("GET", "/api/abilities/mounts?abilityId=legal-research");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-mounts/1");
    assert.equal(r.body.count, 1);
    assert.equal(r.body.mounts[0].mountId, mountId);
    assert.equal(r.body.mounts[0].agentId, "chat-1");

    r = await s.request("POST", `/api/abilities/mounts/${mountId}/refresh`);
    assert.equal(r.status, 200);
    assert.equal(r.body.snapshot.abilities[0].version, "1.0.0");
  } finally {
    await s.teardown();
  }
});

test("mount governance routes paginate, mark stale, and batch refresh with permission checks", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    await s.request("POST", "/api/abilities", { manifest: manifest("1.1.0") });
    let r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research", range: "1.0.0" }], agentId: "agent-a", mode: "resident" });
    const pinnedId = r.body.mountId;
    r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research" }], agentId: "agent-b", mode: "spawn" });
    const floatingId = r.body.mountId;
    await s.request("POST", "/api/abilities", { manifest: manifest("1.2.0") });

    r = await s.request("GET", "/api/abilities/mounts?abilityId=legal-research&limit=1&offset=1");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.total, 2);
    assert.equal(r.body.limit, 1);
    assert.equal(r.body.offset, 1);
    assert.equal(r.body.hasMore, false);
    assert.equal(r.body.mounts[0].stale, true);
    assert.equal(r.body.mounts[0].staleAbilities[0].currentStableVersion, "1.2.0");

    r = await s.request("GET", "/api/abilities/mounts?agentId=agent-b&mode=spawn&version=1.1.0");
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.mounts[0].mountId, floatingId);

    s.setUser({ email: "reader@example.com", groups: ["reader"] });
    r = await s.request("POST", "/api/abilities/mounts/refresh", { dryRun: true });
    assert.equal(r.status, 403);
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    const before = s.store.getMount(floatingId).digest;
    r = await s.request("POST", "/api/abilities/mounts/refresh", { abilityId: "legal-research", dryRun: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 2);
    assert.equal(r.body.changed, 1);
    assert.equal(s.store.getMount(floatingId).digest, before);

    r = await s.request("POST", "/api/abilities/mounts/refresh", { abilityId: "legal-research" });
    assert.equal(r.status, 200);
    assert.equal(r.body.changed, 1);
    assert.equal(s.store.getMount(pinnedId).snapshot.abilities[0].version, "1.0.0");
    assert.equal(s.store.getMount(floatingId).snapshot.abilities[0].version, "1.2.0");
  } finally {
    await s.teardown();
  }
});

test("cross-major publish gate returns 400 with code and details, declared breaking succeeds", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);

    r = await s.request("POST", "/api/abilities", { manifest: manifest("2.0.0") });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_breaking_change_undeclared");
    assert.deepEqual(r.body.details, { prevMajors: [1], nextVersion: "2.0.0" });

    r = await s.request("POST", "/api/abilities", { manifest: manifest("2.0.0", { compatibility: { breaking: false } }) });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_breaking_change_undeclared");

    r = await s.request("POST", "/api/abilities", {
      manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "契约升级" } }),
    });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.compatibility, { breaking: true, notes: "契约升级" });
  } finally {
    await s.teardown();
  }
});

test("GET /api/abilities/stats returns read-only aggregates and surfaces store errors", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0", { domain: "legal" }) });

    let r = await s.request("GET", "/api/abilities/stats");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.stats.abilities.total, 1);
    assert.equal(r.body.stats.versions.total, 1);
    assert.equal(r.body.stats.channels.total, 1);
    assert.equal(r.body.stats.mounts.total, 0);
    assert.equal(r.body.stats.executions.total, 0);

    r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research" }], agentId: "agent-1", mode: "spawn" });
    assert.equal(r.status, 200);
    const mountId = r.body.mountId;
    s.store.recordSpawnExecution({ mountId, agentId: "agent-1", harness: "acp" });

    r = await s.request("GET", "/api/abilities/stats");
    assert.equal(r.status, 200);
    assert.equal(r.body.stats.mounts.total, 1);
    assert.equal(r.body.stats.mounts.spawn, 1);
    assert.deepEqual(r.body.stats.mounts.byAbility, [{ id: "legal-research", mounts: 1 }]);
    assert.equal(r.body.stats.executions.total, 1);
    assert.equal(r.body.stats.executions.last30d, 1);
    assert.deepEqual(r.body.stats.executions.byHarness, { acp: 1 });

    const original = s.store.getStats;
    s.store.getStats = () => {
      throw Object.assign(new Error("stats backend unavailable"), { code: "ABILITY_STATS_UNAVAILABLE", status: 503 });
    };
    try {
      r = await s.request("GET", "/api/abilities/stats");
      assert.equal(r.status, 503);
      assert.equal(r.body.error, "ability_stats_unavailable");
      assert.match(r.body.message, /stats backend unavailable/);
    } finally {
      s.store.getStats = original;
    }
  } finally {
    await s.teardown();
  }
});

test("version lifecycle routes enforce auth, validate status/replacedBy, and accept archive/retire relations", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.1.0") });
    assert.equal(r.status, 201);

    // Public read starts active.
    s.setUser(null);
    r = await s.request("GET", "/api/abilities/legal-research/versions/1.0.0/lifecycle");
    assert.equal(r.status, 200);
    assert.equal(r.body.lifecycle.status, "active");
    assert.equal(r.body.lifecycle.replacedBy, null);
    r = await s.request("GET", "/api/abilities/legal-research/versions/9.9.9/lifecycle");
    assert.equal(r.status, 404);

    // Write requires authentication + publish groups.
    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", { status: "deprecated" });
    assert.equal(r.status, 401);
    s.setUser({ email: "reader@example.com", groups: ["reader"] });
    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", { status: "deprecated" });
    assert.equal(r.status, 403);

    s.setUser({ email: "owner@example.com", groups: ["creators"] });
    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", { status: "active" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_lifecycle_invalid");
    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", { status: "deprecated", replacedBy: 42 });
    assert.equal(r.status, 400);
    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", { status: "deprecated", replacedBy: "legal-research@9.9.9" });
    assert.equal(r.status, 404);
    r = await s.request("POST", "/api/abilities/legal-research/versions/9.9.9/lifecycle", { status: "deprecated" });
    assert.equal(r.status, 404);

    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", {
      status: "deprecated",
      replacedBy: { abilityId: "legal-research", version: "1.1.0" },
      reason: "1.1.0 替代",
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.lifecycle.status, "deprecated");
    assert.deepEqual(r.body.lifecycle.replacedBy, { abilityId: "legal-research", version: "1.1.0" });
    assert.equal(r.body.lifecycle.reason, "1.1.0 替代");
    assert.equal(r.body.ability.version, "1.0.0");
    assert.equal(r.body.ability.lifecycle, "deprecated");
    assert.equal(r.body.ability.versions.find((v) => v.version === "1.0.0").lifecycle, "deprecated");

    r = await s.request("POST", "/api/abilities/legal-research/versions/1.0.0/lifecycle", {
      status: "deprecated",
      replacedBy: "legal-research@1.1.0",
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.unchanged, true);

    r = await s.request("GET", "/api/abilities/legal-research/versions/1.0.0/lifecycle");
    assert.equal(r.status, 200);
    assert.equal(r.body.lifecycle.status, "deprecated");

    // Existing relations route accepts archive/retire and optional deprecate target.
    r = await s.request("POST", "/api/abilities/relations", { from: "legal-research@1.0.0", relation: "archive" });
    assert.equal(r.status, 201);
    assert.equal(r.body.relation.relation, "archive");
    r = await s.request("POST", "/api/abilities/relations", { from: "legal-research@1.0.0", relation: "retire" });
    assert.equal(r.status, 201);
    r = await s.request("GET", "/api/abilities/legal-research/versions/1.0.0/lifecycle");
    assert.equal(r.body.lifecycle.status, "retired");

    // setChannel rejects non-active versions with 409; refresh retains deprecated snapshot with warning.
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "1.1.0" });
    assert.equal(r.status, 200);
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "1.0.0" });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "ability_version_unavailable");

    r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research", range: "^1.0.0" }], agentId: "agent-1", mode: "resident" });
    assert.equal(r.status, 200);
    const mountId = r.body.mountId;
    assert.equal(r.body.snapshot.abilities[0].version, "1.1.0");
    r = await s.request("POST", "/api/abilities/legal-research/versions/1.1.0/lifecycle", { status: "deprecated", reason: "待升级" });
    assert.equal(r.status, 201);
    r = await s.request("POST", `/api/abilities/mounts/${mountId}/refresh`);
    assert.equal(r.status, 200);
    assert.equal(r.body.retained, true);
    assert.equal(r.body.changed, false);
    assert.match(r.body.warning, /deprecated/);
    assert.equal(r.body.snapshot.abilities[0].version, "1.1.0");
  } finally {
    await s.teardown();
  }
});

test("v3 read routes: version diff and channel move impact preview are public and read-only", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0", { permissions: ["network:read"] }) });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.1.0", { permissions: ["network:read", "file:write"] }) });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities", {
      manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "major" }, skills: [{ name: "research", content: "v2 指引" }], permissions: ["network:read", "file:write"] }),
      channel: "canary",
    });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities/resolve", {
      bindings: [{ id: "legal-research", range: "*", channel: "stable" }],
      agentId: "agent-stable",
      mode: "resident",
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.snapshot.abilities[0].version, "1.1.0");

    s.setUser(null);
    r = await s.request("GET", "/api/abilities/legal-research/diff?from=1.0.0&to=2.0.0");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.diff.schema, "ability-diff/1");
    assert.equal(r.body.diff.bump, "major");
    assert.equal(r.body.diff.breaking.declared, true);
    assert.deepEqual(r.body.diff.permissions.added, ["file:write"]);
    assert.ok(r.body.diff.warnings.some((w) => w.code === "breaking_change_declared"));

    r = await s.request("GET", "/api/abilities/legal-research/diff?from=1.0.0");
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_diff_params_required");
    r = await s.request("GET", "/api/abilities/legal-research/diff?from=1.0.0&to=9.9.9");
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "ability_version_not_found");

    r = await s.request("GET", "/api/abilities/legal-research/channels/stable/impact?version=2.0.0");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-channel-impact/1");
    assert.equal(r.body.impact.fromVersion, "1.1.0");
    assert.equal(r.body.impact.toVersion, "2.0.0");
    assert.equal(r.body.impact.mounts.totalConsumers, 1);
    assert.equal(r.body.impact.mounts.affectedCount, 1);
    assert.equal(r.body.impact.mounts.affected[0].agentId, "agent-stable");
    assert.equal(r.body.diff.bump, "major");

    r = await s.request("GET", "/api/abilities/legal-research/channels/stable/impact");
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_impact_version_required");
    r = await s.request("GET", "/api/abilities/legal-research/channels/stable/impact?version=9.9.9");
    assert.equal(r.status, 404);
    r = await s.request("GET", "/api/abilities/legal-research");
    assert.equal(r.status, 200);
    assert.equal(r.body.ability.stableVersion, "1.1.0");
  } finally {
    await s.teardown();
  }
});

test("v4 read route: ability health is public, validates windowDays, and reports mounts", async () => {
  const s = await setup();
  try {
    s.setUser({ email: "owner@example.com", groups: ["platform"] });
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities/resolve", {
      bindings: [{ id: "legal-research", range: "*", channel: "stable" }],
      agentId: "agent-health",
      mode: "resident",
    });
    assert.equal(r.status, 200);

    s.setUser(null);
    r = await s.request("GET", "/api/abilities/legal-research/health?windowDays=7&now=2026-12-29T00:00:00.000Z");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.health.schema, "ability-health/1");
    assert.equal(r.body.health.windowDays, 7);
    assert.equal(r.body.health.mounts.total, 1);
    assert.equal(r.body.health.mounts.resident, 1);
    assert.equal(r.body.health.versions[0].mounts.total, 1);

    r = await s.request("GET", "/api/abilities/legal-research/health");
    assert.equal(r.status, 200);
    assert.equal(r.body.health.windowDays, 30);

    r = await s.request("GET", "/api/abilities/legal-research/health?windowDays=0");
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_health_window_invalid");
    r = await s.request("GET", "/api/abilities/missing/health");
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "ability_not_found");
  } finally {
    await s.teardown();
  }
});

test("v6/v7/v8 routes: promotion gate, rollback, rollout and execution outcome", async () => {
  const s = await setup();
  try {
    const creator = { email: "owner@example.com", groups: ["creators"] };
    s.setUser(creator);
    let r = await s.request("POST", "/api/abilities", { manifest: manifest("1.0.0") });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities", { manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1" }] }), channel: "canary" });
    assert.equal(r.status, 201);
    r = await s.request("POST", "/api/abilities", { manifest: manifest("2.0.0", { compatibility: { breaking: true, notes: "major" } }), channel: "canary" });
    assert.equal(r.status, 201);

    // Read-only promotion probe is public and reports the high-risk requirement.
    s.setUser(null);
    r = await s.request("GET", "/api/abilities/legal-research/channels/stable/promotion?version=2.0.0");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-promotion-eval/1");
    assert.equal(r.body.evaluation.decision, "confirmation_required");
    assert.equal(r.body.evaluation.highRisk.some((item) => item.code === "major_version_bump"), true);
    r = await s.request("GET", "/api/abilities/legal-research/channels/stable/promotion");
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_promotion_version_required");

    // Writes require auth; gate surfaces 409 confirmation and succeeds with confirm:true.
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "2.0.0", gate: true });
    assert.equal(r.status, 401);
    s.setUser({ email: "reader@example.com", groups: ["reader"] });
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "2.0.0", gate: true });
    assert.equal(r.status, 403);
    s.setUser(creator);
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "2.0.0", gate: true });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "ability_promotion_confirm_required");
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable", { version: "2.0.0", gate: true, confirm: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.ability.stableVersion, "2.0.0");
    assert.equal(r.body.promotion.decision, "allow");

    // Rollback returns to the most recent predecessor.
    r = await s.request("POST", "/api/abilities/legal-research/channels/stable/rollback", { reason: "post-verify rollback" });
    assert.equal(r.status, 200);
    assert.equal(r.body.ability.stableVersion, "1.0.0");
    assert.equal(r.body.rolledBackFrom, "2.0.0");

    // Rollout CRUD.
    r = await s.request("GET", "/api/abilities/legal-research/rollouts");
    assert.equal(r.status, 200);
    assert.equal(r.body.schema, "ability-rollouts/1");
    assert.equal(r.body.count, 0);
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable/rollout", { version: "2.0.0", percentage: 25, baselineVersion: "1.0.0" });
    assert.equal(r.status, 200);
    assert.equal(r.body.rollout.schema, "ability-rollout/1");
    assert.equal(r.body.rollout.percentage, 25);
    assert.equal(r.body.rollout.updatedBy, "owner@example.com");
    r = await s.request("GET", "/api/abilities/legal-research/rollouts");
    assert.equal(r.body.count, 1);
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable/rollout", { version: "2.0.0", percentage: 150, baselineVersion: "1.0.0" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_rollout_invalid");
    r = await s.request("PUT", "/api/abilities/legal-research/channels/stable/rollout", { clear: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.cleared, true);

    // Spawn execution outcome ingestion drives per-version health outcomes.
    r = await s.request("POST", "/api/abilities/resolve", { bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: "agent-outcome", mode: "spawn" });
    assert.equal(r.status, 200);
    const execution = s.store.recordSpawnExecution({ mountId: r.body.mountId, agentId: "agent-outcome", harness: "acp" });
    const executionId = execution.executionId;
    assert.ok(executionId);
    r = await s.request("POST", `/api/abilities/executions/${executionId}/outcome`, { outcome: "success", durationMs: 800, tokens: 120, costUsd: 0.05, turnCount: 2 });
    assert.equal(r.status, 200);
    assert.equal(r.body.execution.outcome, "success");
    assert.equal(r.body.execution.tokens, 120);
    r = await s.request("POST", `/api/abilities/executions/${executionId}/outcome`, { outcome: "bogus" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "ability_outcome_invalid");
    r = await s.request("POST", "/api/abilities/executions/missing/outcome", { outcome: "success" });
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "ability_execution_not_found");
    r = await s.request("GET", "/api/abilities/legal-research/health?now=2026-12-29T00:00:00.000Z");
    assert.equal(r.status, 200);
    assert.equal(r.body.health.outcomes.withOutcome, 1);
    assert.equal(r.body.health.outcomes.success, 1);
    assert.equal(r.body.health.outcomes.tokens.avg, 120);
    const v = r.body.health.versions.find((entry) => entry.version === "1.0.0");
    assert.equal(v.outcomes.success, 1);
  } finally {
    await s.teardown();
  }
});
