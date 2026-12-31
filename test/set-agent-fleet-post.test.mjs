// setAgentFleetPost: write/clear fleet attribution coordinates on an agent's
// registry metadata (give-acp-members-fleet-attribution 1.1/1.2).
// The runner reads entry.metadata.fleet_post at spawn and writes the three
// x-fleet-* headers into fleet bridge rows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { setAgentFleetPost } from "../lib/agent-serving.js";

const REGISTRY = "http://registry.test";
const TOKEN = "tok-abc";
const PATH = "/packs/test/agent";

function mockFetch(entries) {
  return async (url, opts = {}) => {
    const key = `${opts.method || "GET"} ${url}`;
    if (entries.has(key)) return entries.get(key);
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test("setAgentFleetPost writes fleet_post to metadata", async () => {
  const entry = { path: PATH, metadata: { persona: "test-agent" } };
  const entries = new Map([
    ["GET /api/agents" + PATH, { ok: true, status: 200, json: async () => entry }],
    ["PUT /api/agents" + PATH, { ok: true, status: 200, json: async () => entry }],
  ]);
  const out = await setAgentFleetPost({
    registryUrl: REGISTRY, token: TOKEN, fetchImpl: mockFetch(entries),
    agentPath: PATH,
    fleetPost: { fleetId: "fleet_1", memberId: "m_1", persona: "chief" },
  });
  assert.equal(out.agentPath, PATH);
  assert.deepEqual(out.fleetPost, { fleetId: "fleet_1", memberId: "m_1", persona: "chief" });
  assert.deepEqual(entry.metadata.fleet_post, { fleetId: "fleet_1", memberId: "m_1", persona: "chief" });
  assert.equal(entry.metadata.persona, "test-agent", "existing metadata preserved");
});

test("setAgentFleetPost clears fleet_post when null", async () => {
  const entry = { path: PATH, metadata: { fleet_post: { fleetId: "old", memberId: "old", persona: "old" }, persona: "test-agent" } };
  const entries = new Map([
    ["GET /api/agents" + PATH, { ok: true, status: 200, json: async () => entry }],
    ["PUT /api/agents" + PATH, { ok: true, status: 200, json: async () => entry }],
  ]);
  const out = await setAgentFleetPost({
    registryUrl: REGISTRY, token: TOKEN, fetchImpl: mockFetch(entries),
    agentPath: PATH, fleetPost: null,
  });
  assert.equal(out.fleetPost, null);
  assert.equal(entry.metadata.fleet_post, undefined, "fleet_post cleared");
  assert.equal(entry.metadata.persona, "test-agent", "other metadata preserved");
});

test("setAgentFleetPost preserves existing metadata on write", async () => {
  const entry = { path: PATH, metadata: { config_overrides: { model: "gpt-4" }, notify_channel: "email" } };
  const entries = new Map([
    ["GET /api/agents" + PATH, { ok: true, status: 200, json: async () => entry }],
    ["PUT /api/agents" + PATH, { ok: true, status: 200, json: async () => entry }],
  ]);
  await setAgentFleetPost({
    registryUrl: REGISTRY, token: TOKEN, fetchImpl: mockFetch(entries),
    agentPath: PATH,
    fleetPost: { fleetId: "f", memberId: "m", persona: "p" },
  });
  assert.deepEqual(entry.metadata.config_overrides, { model: "gpt-4" });
  assert.equal(entry.metadata.notify_channel, "email");
  assert.deepEqual(entry.metadata.fleet_post, { fleetId: "f", memberId: "m", persona: "p" });
});

test("setAgentFleetPost throws on registry GET failure", async () => {
  const entries = new Map([
    ["GET /api/agents" + PATH, { ok: false, status: 500, json: async () => ({}) }],
  ]);
  await assert.rejects(
    setAgentFleetPost({
      registryUrl: REGISTRY, token: TOKEN, fetchImpl: mockFetch(entries),
      agentPath: PATH, fleetPost: { fleetId: "f", memberId: "m", persona: "p" },
    }),
    /registry GET.*failed/,
  );
});
// ── Live 2026-12-08: the registry refuses a PUT whose backend points at the
// gateway itself (SelfLoopBackendError → 500). Its GET answers that display url
// and keeps the executor in proxy_target_url, so a GET-merge-PUT must carry the
// backend — otherwise every fleet_post write dies behind the fire-and-forget
// catch and `metadata.fleet_post` stays null forever.
function selfLoopRegistry(entry, seen) {
  const gatewayHost = "mcp.finddatatech.cloud";
  return async (url, opts = {}) => {
    const key = `${opts.method || "GET"} ${url}`;
    if (key.startsWith("GET ")) return { ok: true, status: 200, json: async () => entry };
    const body = JSON.parse(opts.body || "{}");
    seen.push(body);
    let host = "";
    try { host = new URL(body.url).host; } catch { /* empty = invalid */ }
    if (!host || host === gatewayHost) {
      return { ok: false, status: 500, json: async () => ({ detail: "backend points at the gateway itself" }) };
    }
    return { ok: true, status: 200, json: async () => body };
  };
}

test("setAgentFleetPost writes the proxied backend, not the gateway display url", async () => {
  const entry = {
    path: PATH,
    url: "https://mcp.finddatatech.cloud/agent" + PATH + "/",
    proxy_target_url: "http://10.0.0.9:8834",
    is_proxied: true,
    metadata: { persona: "acp-report" },
  };
  const seen = [];
  const out = await setAgentFleetPost({
    registryUrl: REGISTRY, token: TOKEN, fetchImpl: selfLoopRegistry(entry, seen),
    agentPath: PATH,
    fleetPost: { fleetId: "fleet_1", memberId: "m_1", persona: "acp-report" },
  });
  assert.equal(out.agentPath, PATH);
  assert.equal(seen.length, 1, "exactly one PUT was attempted");
  assert.equal(seen[0].url, "http://10.0.0.9:8834", "PUT carries the executor address");
  assert.equal(seen[0].proxy_target_url, "http://10.0.0.9:8834");
  assert.equal(seen[0].is_proxied, true);
  assert.deepEqual(seen[0].metadata.fleet_post, { fleetId: "fleet_1", memberId: "m_1", persona: "acp-report" });
});

test("setAgentFleetPost leaves a non-proxied entry's url untouched", async () => {
  const entry = { path: PATH, url: "http://10.0.0.5:9000/", metadata: {} };
  const seen = [];
  await setAgentFleetPost({
    registryUrl: REGISTRY, token: TOKEN, fetchImpl: selfLoopRegistry(entry, seen),
    agentPath: PATH, fleetPost: { fleetId: "f", memberId: "m", persona: "p" },
  });
  assert.equal(seen[0].url, "http://10.0.0.5:9000/");
  assert.equal(seen[0].is_proxied, undefined, "no proxy flags invented");
});

test("writableEntryPayload falls back to proxy_pass_url when GET hides proxy_target_url", async () => {
  // Live shape (registry GIT 2026-12-08): url = public gateway display url,
  // proxy_target_url = null, proxy_pass_url = the runner's executor address.
  const entry = {
    path: PATH,
    url: "https://mcp.example.test/agent" + PATH + "/",
    proxy_target_url: null,
    proxy_pass_url: "http://10.0.0.5:8833",
    is_proxied: false,
    metadata: { persona: "test-agent" },
    supported_protocol: "a2a",
  };
  let putBody = null;
  const entries = new Map([
    ["GET /api/agents" + PATH, { ok: true, status: 200, json: async () => ({ ...entry }) }],
    ["PUT /api/agents" + PATH, {
      ok: true, status: 200,
      json: async () => ({}),
    }],
  ]);
  const fetchImpl = async (url, opts = {}) => {
    if ((opts.method || "GET") === "PUT") putBody = JSON.parse(opts.body);
    const key = `${opts.method || "GET"} ${url}`;
    if (entries.has(key)) return entries.get(key);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  await setAgentFleetPost({
    registryUrl: REGISTRY, token: TOKEN, fetchImpl,
    agentPath: PATH,
    fleetPost: { fleetId: "fleet_1", memberId: "m_1", persona: "test-agent" },
  });
  assert.equal(putBody.url, "http://10.0.0.5:8833", "backend written, not the gateway display url");
  assert.equal(putBody.proxy_target_url, "http://10.0.0.5:8833");
  assert.equal(putBody.is_proxied, true);
  assert.deepEqual(putBody.metadata.fleet_post, { fleetId: "fleet_1", memberId: "m_1", persona: "test-agent" });
});
