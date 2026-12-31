import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abilityManifestList,
  clearVersionedAbilityRollout,
  getVersionedAbility,
  getVersionedAbilityChannelImpact,
  getVersionedAbilityDiff,
  getVersionedAbilityHealth,
  getVersionedAbilityStats,
  listVersionedAbilities,
  listVersionedAbilityContractEvents,
  listVersionedAbilityGrants,
  listVersionedAbilityRelations,
  listVersionedAbilityRollouts,
  rollbackVersionedAbilityChannel,
  setVersionedAbilityChannel,
  setVersionedAbilityGrant,
  setVersionedAbilityRollout,
  setVersionLifecycle,
  shortAbilityDigest,
  publishVersionedAbility,
  validateVersionedAbility,
} from "./abilities-client.ts";

test("shortAbilityDigest keeps short values and truncates long digests", () => {
  assert.equal(shortAbilityDigest("abc"), "abc");
  assert.equal(shortAbilityDigest("0123456789abcdef", 8), "01234567…");
  assert.equal(shortAbilityDigest(""), "");
});

test("abilityManifestList renders strings, arrays, objects and nested maps", () => {
  assert.deepEqual(abilityManifestList(" 查法规 "), ["查法规"]);
  assert.deepEqual(
    abilityManifestList([{ name: "research", description: "法规检索" }, { id: "cite" }, "raw"]),
    ["research — 法规检索", "cite", "raw"],
  );
  assert.deepEqual(abilityManifestList({ read: ["fs"], shell: "none" }), ["read: fs", "shell: none"]);
  assert.deepEqual(abilityManifestList(null), []);
});

test("registry client reads list, version detail and lineage endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url) === "/api/abilities") {
      return new Response(JSON.stringify({ schema: "ability-catalog/2", count: 1, abilities: [{ id: "legal-research" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (String(url).startsWith("/api/abilities/relations")) {
      return new Response(JSON.stringify({ ok: true, relations: [{ id: "r1", relation: "split" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, ability: { id: "legal-research", version: "1.0.0" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const list = await listVersionedAbilities();
    assert.equal(list[0].id, "legal-research");
    const detail = await getVersionedAbility("legal-research", "1.0.0");
    assert.equal(detail.version, "1.0.0");
    const relations = await listVersionedAbilityRelations("legal-research");
    assert.equal(relations[0].relation, "split");
    assert.deepEqual(calls, [
      "/api/abilities",
      "/api/abilities/legal-research?version=1.0.0",
      "/api/abilities/relations?abilityId=legal-research",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("setVersionLifecycle posts lifecycle status, replacement and reason", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({
      ok: true,
      lifecycle: {
        status: "deprecated",
        replacedBy: { abilityId: "legal-research", version: "1.1.0" },
        reason: "1.1.0 替代",
        at: "2026-12-29T00:00:01.000Z",
        relationId: "rel-1",
      },
      ability: { id: "legal-research", version: "1.0.0", lifecycle: "deprecated" },
    }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await setVersionLifecycle("legal-research", "1.0.0", {
      status: "deprecated",
      replacedBy: { abilityId: "legal-research", version: "1.1.0" },
      reason: " 1.1.0 替代 ",
    });
    assert.equal(result.lifecycle.status, "deprecated");
    assert.deepEqual(result.lifecycle.replacedBy, { abilityId: "legal-research", version: "1.1.0" });
    assert.equal(result.ability.version, "1.0.0");
    assert.deepEqual(calls, [{
      url: "/api/abilities/legal-research/versions/1.0.0/lifecycle",
      method: "POST",
      body: {
        status: "deprecated",
        replacedBy: { abilityId: "legal-research", version: "1.1.0" },
        reason: "1.1.0 替代",
      },
    }]);

    await setVersionLifecycle("legal-research", "1.0.0", { status: "archived" });
    assert.deepEqual(calls[1].body, { status: "archived" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("registry client surfaces server error messages", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "ability_not_found", message: "ability 'x' not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  try {
    await assert.rejects(() => getVersionedAbility("x"), /ability 'x' not found/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("registry client reads the operations stats endpoint", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const stats = {
    abilities: { total: 2, deprecated: 1, byDomain: { legal: 2 } },
    versions: { total: 3 },
    channels: { total: 2, byChannel: { stable: 2 } },
    mounts: { total: 4, resident: 1, spawn: 3, byAbility: [{ id: "legal-research", mounts: 4 }] },
    executions: { total: 5, last30d: 2, byHarness: { acp: 3, cli: 2 } },
    channelEvents: 1,
    relations: 0,
  };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true, stats }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const got = await getVersionedAbilityStats();
    assert.deepEqual(got, stats);
    assert.deepEqual(calls, ["/api/abilities/stats"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("registry client reads/writes ability grants and reads contract events", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const entry = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(entry);
    if (entry.url === "/api/abilities/grants" && entry.method === "GET") {
      return new Response(JSON.stringify({
        ok: true,
        grants: [{ scopeType: "agent", scopeId: "agent-1", permissions: ["legal:read"], updatedAt: "2026-12-29T00:00:00.000Z", updatedBy: "ops@example.com" }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (entry.url === "/api/abilities/grants" && entry.method === "PUT") {
      return new Response(JSON.stringify({
        ok: true,
        grant: { scopeType: "pack", scopeId: "legal-pack", permissions: ["legal:read"], updatedAt: "2026-12-29T00:00:01.000Z", updatedBy: "ops@example.com" },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (entry.url.startsWith("/api/abilities/contract-events")) {
      return new Response(JSON.stringify({
        ok: true,
        events: [{ id: "evt-1", ok: false, abilities: ["legal-research"], violations: [{ code: "permission_missing" }], contract: { grantedPermissionsSource: "none" } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "not_found", message: "unexpected" }), { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const grants = await listVersionedAbilityGrants();
    assert.equal(grants.length, 1);
    assert.equal(grants[0].scopeId, "agent-1");

    const saved = await setVersionedAbilityGrant({ packId: "legal-pack", permissions: ["legal:read"] });
    assert.equal(saved.scopeType, "pack");
    assert.deepEqual(calls[1], {
      url: "/api/abilities/grants",
      method: "PUT",
      body: { packId: "legal-pack", permissions: ["legal:read"] },
    });

    const events = await listVersionedAbilityContractEvents({ abilityId: "legal-research", ok: false, code: "", limit: 5 });
    assert.equal(events.length, 1);
    assert.equal(events[0].contract.grantedPermissionsSource, "none");
    assert.equal(calls[2].url, "/api/abilities/contract-events?abilityId=legal-research&ok=false&limit=5");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("registry client reads ability version diff and channel move impact preview", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url) === "/api/abilities/legal-research/diff?from=1.0.0&to=2.0.0") {
      return new Response(JSON.stringify({
        ok: true,
        diff: {
          schema: "ability-diff/1", abilityId: "legal-research", fromVersion: "1.0.0", toVersion: "2.0.0",
          bump: "major", changed: true,
          breaking: { declared: true, previouslyDeclared: false, semverMajor: true, notes: "major" },
          contract: { changed: false, fields: [] },
          skills: { added: [], removed: [], changed: ["research"], unchangedCount: 0 },
          mcpServers: { added: [], removed: [], changed: [], unchangedCount: 0 },
          permissions: { added: ["file:write"], removed: [] },
          metadata: { changedFields: [] },
          warnings: [{ code: "breaking_change_declared", message: "major" }],
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url) === "/api/abilities/legal-research/channels/stable/impact?version=2.0.0") {
      return new Response(JSON.stringify({
        ok: true,
        schema: "ability-channel-impact/1",
        impact: {
          schema: "ability-channel-impact/1", abilityId: "legal-research", channel: "stable",
          fromVersion: "1.1.0", toVersion: "2.0.0", unchanged: false,
          mounts: {
            totalConsumers: 1, affectedCount: 1, unchangedCount: 0, blockedCount: 0,
            affected: [{ mountId: "m1", agentId: "agent-1", mode: "resident", before: { version: "1.1.0", digest: "a" }, after: { version: "2.0.0", digest: "b" }, digestChanged: true }],
            blocked: [],
          },
        },
        diff: { schema: "ability-diff/1", warnings: [{ code: "major_version_bump", message: "major" }] },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "not_found", message: "unexpected" }), { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const diff = await getVersionedAbilityDiff("legal-research", "1.0.0", "2.0.0");
    assert.equal(diff.bump, "major");
    assert.deepEqual(diff.permissions.added, ["file:write"]);
    assert.equal(diff.warnings[0].code, "breaking_change_declared");

    const { impact, diff: impactDiff } = await getVersionedAbilityChannelImpact("legal-research", "stable", "2.0.0");
    assert.equal(impact.channel, "stable");
    assert.equal(impact.fromVersion, "1.1.0");
    assert.equal(impact.mounts.affectedCount, 1);
    assert.equal(impact.mounts.affected[0].after?.version, "2.0.0");
    assert.equal(impactDiff?.warnings[0]?.code, "major_version_bump");
    assert.deepEqual(calls, [
      "/api/abilities/legal-research/diff?from=1.0.0&to=2.0.0",
      "/api/abilities/legal-research/channels/stable/impact?version=2.0.0",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("registry client reads ability health with optional window parameters", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url) === "/api/abilities/legal-research/health?windowDays=7&now=2026-12-29T00%3A00%3A00.000Z") {
      return new Response(JSON.stringify({
        ok: true,
        health: {
          schema: "ability-health/1", abilityId: "legal-research", generatedAt: "2026-12-29T00:00:00.000Z",
          windowDays: 7, stableVersion: "1.0.0", latestVersion: "1.1.0", channels: { stable: "1.0.0" },
          versions: [{ version: "1.0.0", digest: "a", publishedAt: "2026-12-29T00:00:00.000Z", lifecycle: "active", replacedBy: null, channels: ["stable"], mounts: { total: 1, resident: 1, spawn: 0 }, executions: { total: 0, window: 0, lastAt: null }, contract: { events: 0, window: 0, ok: 0, blocked: 0, violations: 0, byCode: {}, okRate: null, blockedRate: null, lastAt: null } }],
          mounts: { total: 1, resident: 1, spawn: 0, stale: 0, byVersion: { "1.0.0": 1 } },
          executions: { total: 0, window: 0, lastAt: null, byHarness: {}, byVersion: {} },
          contract: { events: 0, window: 0, ok: 0, blocked: 0, violations: 0, byCode: {}, okRate: null, blockedRate: null, lastAt: null, unattributed: 0 },
          lastActivityAt: null,
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "not_found", message: "unexpected" }), { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const health = await getVersionedAbilityHealth("legal-research", { windowDays: 7, now: "2026-12-29T00:00:00.000Z" });
    assert.equal(health.schema, "ability-health/1");
    assert.equal(health.windowDays, 7);
    assert.equal(health.mounts.total, 1);
    assert.equal(health.contract.okRate, null);
    assert.deepEqual(calls, ["/api/abilities/legal-research/health?windowDays=7&now=2026-12-29T00%3A00%3A00.000Z"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("registry client filters contract events by version and keeps abilityEntries", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url) === "/api/abilities/contract-events?abilityId=legal-research&version=1.1.0&ok=false&limit=10") {
      return new Response(JSON.stringify({
        ok: true,
        schema: "ability-contract-events/1",
        count: 1,
        events: [{
          id: "evt-v2",
          ok: false,
          abilities: ["legal-research"],
          abilityEntries: [{ id: "legal-research", version: "1.1.0", digest: "d2" }],
          violations: [{ code: "mcp_unresolved" }],
          contract: null,
        }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "not_found", message: "unexpected" }), { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const events = await listVersionedAbilityContractEvents({ abilityId: "legal-research", version: "1.1.0", ok: false, limit: 10 });
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].abilityEntries, [{ id: "legal-research", version: "1.1.0", digest: "d2" }]);
    assert.deepEqual(calls, ["/api/abilities/contract-events?abilityId=legal-research&version=1.1.0&ok=false&limit=10"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("registry client sends promotion, rollback and rollout requests", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const key = `${init.method || "GET"} ${String(url)}`;
    calls.push({ key, body: init.body ? JSON.parse(String(init.body)) : null });
    if (key === "PUT /api/abilities/legal-research/channels/stable") {
      return new Response(JSON.stringify({ ok: true, ability: { id: "legal-research", stableVersion: "2.0.0" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (key === "POST /api/abilities/legal-research/channels/stable/rollback") {
      return new Response(JSON.stringify({ ok: true, ability: { id: "legal-research", stableVersion: "1.0.0" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (key === "GET /api/abilities/legal-research/rollouts") {
      return new Response(JSON.stringify({ ok: true, rollouts: [{ schema: "ability-rollout/1", abilityId: "legal-research", channel: "stable", version: "2.0.0", baselineVersion: "1.0.0", percentage: 25 }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (key === "PUT /api/abilities/legal-research/channels/stable/rollout") {
      return new Response(JSON.stringify({ ok: true, rollout: { schema: "ability-rollout/1", abilityId: "legal-research", channel: "stable", version: "2.0.0", baselineVersion: "1.0.0", percentage: 25 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "unexpected", message: key }), { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const ability = await setVersionedAbilityChannel("legal-research", "stable", "2.0.0", "r", { gate: true, confirm: true });
    assert.equal(ability.stableVersion, "2.0.0");
    const rolled = await rollbackVersionedAbilityChannel("legal-research", "stable", { toVersion: "1.0.0", reason: "bad" });
    assert.equal(rolled.stableVersion, "1.0.0");
    const rollouts = await listVersionedAbilityRollouts("legal-research");
    assert.equal(rollouts.length, 1);
    assert.equal(rollouts[0].percentage, 25);
    const saved = await setVersionedAbilityRollout("legal-research", "stable", "2.0.0", 25, "1.0.0");
    assert.equal(saved.version, "2.0.0");
    await clearVersionedAbilityRollout("legal-research", "stable");
    assert.deepEqual(calls.map((entry) => entry.key), [
      "PUT /api/abilities/legal-research/channels/stable",
      "POST /api/abilities/legal-research/channels/stable/rollback",
      "GET /api/abilities/legal-research/rollouts",
      "PUT /api/abilities/legal-research/channels/stable/rollout",
      "PUT /api/abilities/legal-research/channels/stable/rollout",
    ]);
    assert.deepEqual(calls[0].body, { version: "2.0.0", reason: "r", gate: true, confirm: true });
    assert.deepEqual(calls[1].body, { toVersion: "1.0.0", reason: "bad" });
    assert.deepEqual(calls[3].body, { version: "2.0.0", percentage: 25, baselineVersion: "1.0.0" });
    assert.deepEqual(calls[4].body, { clear: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("validateVersionedAbility surfaces 400 validation errors and publishVersionedAbility posts the manifest", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), method: init?.method, body });
    if (String(url) === "/api/abilities/validate") {
      const invalid = body?.manifest?.i18n && "zh-CN" in body.manifest.i18n && "zh-cn" in body.manifest.i18n;
      if (invalid) {
        return new Response(JSON.stringify({
          ok: false,
          errors: [{ code: "ABILITY_I18N_INVALID", entry: "i18n.zh-cn", error: "duplicate locale 'zh-cn' collides case-insensitively with 'zh-CN'" }],
        }), { status: 400, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ ok: true, errors: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      ok: true,
      unchanged: false,
      abilityId: "english-zh",
      version: "1.0.0",
      digest: "sha256:test",
      channel: "stable",
      publishedAt: "2026-12-30T00:00:00.000Z",
    }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    const bad = await validateVersionedAbility({
      id: "english-zh",
      name: "Base",
      description: "Desc",
      version: "1.0.0",
      i18n: { "zh-CN": { name: "甲" }, "zh-cn": { name: "乙" } },
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors[0].code, "ABILITY_I18N_INVALID");
    assert.match(bad.errors[0].error, /duplicate locale/);

    const manifest = {
      id: "english-zh",
      name: "Base",
      description: "Desc",
      version: "1.0.0",
      skills: [{ name: "main", content: "Do the thing." }],
      i18n: { "zh-CN": { name: "甲" } },
    };
    const good = await validateVersionedAbility(manifest);
    assert.equal(good.ok, true);
    assert.deepEqual(good.errors, []);

    const published = await publishVersionedAbility(manifest);
    assert.equal(published.abilityId, "english-zh");
    assert.equal(published.channel, "stable");
    assert.equal(published.unchanged, false);
    assert.equal(calls.at(-1).url, "/api/abilities");
    assert.equal(calls.at(-1).method, "POST");
    assert.deepEqual(calls.at(-1).body, { manifest, channel: "stable" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
