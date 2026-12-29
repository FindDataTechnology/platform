import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abilityManifestList,
  getVersionedAbility,
  getVersionedAbilityStats,
  listVersionedAbilities,
  listVersionedAbilityRelations,
  setVersionLifecycle,
  shortAbilityDigest,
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
