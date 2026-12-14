#!/usr/bin/env node
// ── Deploy placement health gate (fix-runner-fleet-dead-first-row) ──────────
//
// The fleet table is geometry, not liveness: its first row can be a retired
// 0/0 runner that is absent from the board. Auto-placement must only choose a
// runner with a live heartbeat; when the board is blind it must fall back to
// the env default runner, never to fleetRows[0].
//
// Drives the real deploy route (gateway/packs.js) with the scheduler armed and
// the board stubbed at the global-fetch seam (as test-deploy-roster-gate does).
//
//   node --test scripts/test-fleet-placement-fallback.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { test, after } from "node:test";

process.env.FLEET_SCHEDULER_ENABLED = "1";
process.env.FLEET_BOARD_URL = "http://board.test";
process.env.AGENT_SERVING_RUNNER_URL = "http://runner:8790";
process.env.AGENT_SERVING_DEFAULT_RUNNER_ID = "legacy-runner";
// Dead row FIRST (the exact production shape: runner-b 0/0 sorts first).
process.env.AGENT_RUNNER_ROWS = JSON.stringify([
  { id: "dead-runner", baseUrl: "http://100.64.0.99", portBase: 8851, portSpan: 32, note: "retired 0/0" },
  { id: "live-runner", baseUrl: "http://100.64.0.14", portBase: 8891, portSpan: 32, note: "alive" },
]);

const { createPackRegistry, registerPackRoutes } = await import("../gateway/packs.js");

const tmpRoot = mkdtempSync(path.join(tmpdir(), "placement-fallback-"));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

function registryStub() {
  const agents = new Map();
  const writes = [];
  return {
    writes,
    agents,
    async fetch(rawUrl, init = {}) {
      const url = String(rawUrl).split("?")[0];
      const body = init.body ? JSON.parse(init.body) : null;
      if (url === "/api/agents/register" && init.method === "POST") {
        writes.push(body.path);
        agents.set(body.path, body);
        return { ok: true, status: 201, json: async () => ({ path: body.path, ...body }) };
      }
      let m = url.match(/^\/api\/agents\/(.+)\/toggle$/);
      if (m && init.method === "POST") {
        return { ok: true, status: 200, json: async () => ({ message: "ok", path: m[1], is_enabled: true }) };
      }
      m = url.match(/^\/api\/agents\/(.+)$/);
      if (m && (init.method === "PUT" || init.method === "POST")) {
        writes.push(m[1]);
        agents.set(m[1], body);
        return { ok: true, status: 200, json: async () => ({ path: m[1], ...body }) };
      }
      if (m && !init.method) {
        if (agents.has(m[1])) return { ok: true, status: 200, json: async () => agents.get(m[1]) };
        return { ok: false, status: 404, json: async () => ({ detail: "not found" }) };
      }
      if (url === "/api/agents" && !init.method) {
        return { ok: true, status: 200, json: async () => ({ agents: Array.from(agents.values()) }) };
      }
      return { ok: false, status: 404, json: async () => ({ detail: `no stub route ${init.method} ${url}` }) };
    },
  };
}

const manifest = {
  name: "placement probe",
  skills: [],
  agents: [{ id: "place-agent", name: "P", persona: "p", serving: { protocol: "a2a" } }],
};

function withGlobalFetch(board, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("http://board.test")) {
      if (board?.fail) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => board.doc };
    }
    return original(url, init);
  };
  return async (...args) => {
    try {
      return await fn(...args);
    } finally {
      globalThis.fetch = original;
    }
  };
}

async function deployOnce({ file, board }) {
  const stub = registryStub();
  const registry = createPackRegistry({ file });
  const { id } = registry.publish({ email: "author@x", manifest });
  const app = express();
  registerPackRoutes(app, {
    registry,
    resolveUser: () => ({ email: "author@x", groups: [] }),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth required" }),
    creatorGroups: ["creators"],
    adminGroups: [],
    deployConfig: {
      registryUrl: "https://mcp.example.test",
      token: "t",
      runnerBaseUrl: "http://runner:8790",
      packsPublicBase: "https://packs.example.test",
      fetchImpl: stub.fetch,
    },
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = withGlobalFetch(board, async () => {
    const r = await fetch(`${base}/api/packs/${id}/versions/1/deploy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  });
  try {
    return { ...(await run()), stub, registry };
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    registry.close();
  }
}

const boardWith = (runners) => ({ doc: { runners } });
const heartbeat = (over = {}) => ({ seen_at: Date.now(), children: 0, budget_mb: 0, budget_mb_limit: 1024, ...over });

test("board blind: the dead FIRST row is never chosen — deploy falls back to the env default runner", async () => {
  const file = path.join(tmpRoot, "blind.db");
  const out = await deployOnce({ file, board: { fail: true } });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  const written = [...out.stub.agents.values()];
  assert.equal(written.length, 1, "the deploy wrote one entry");
  assert.equal(new URL(written[0].url).hostname, "runner", "env default runner served the deploy");
  assert.equal(written[0].metadata?.runner_id, undefined, "untagged legacy default — no dead row tag");
});

test("board healthy but the dead FIRST row is absent: placement picks the live row", async () => {
  const file = path.join(tmpRoot, "healthy.db");
  const out = await deployOnce({ file, board: boardWith({ "live-runner": heartbeat() }) });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  const written = [...out.stub.agents.values()];
  assert.equal(new URL(written[0].url).hostname, "100.64.0.14", "the live row hosted the deploy");
  assert.equal(written[0].metadata?.runner_id, "live-runner");
});

test("AGENT_RUNNER_ROWS is the declared truth: a row removed from the manifest is retired on boot", () => {
  const file = path.join(tmpRoot, "prune.db");
  process.env.AGENT_RUNNER_ROWS = JSON.stringify([
    { id: "a-runner", baseUrl: "http://100.64.0.11" },
    { id: "b-runner", baseUrl: "http://100.64.0.12" },
    { id: "c-runner", baseUrl: "http://100.64.0.13" },
  ]);
  let reg = createPackRegistry({ file });
  assert.deepEqual(reg.runnerList().map((r) => r.id), ["a-runner", "b-runner", "c-runner"]);
  reg.close();
  process.env.AGENT_RUNNER_ROWS = JSON.stringify([
    { id: "a-runner", baseUrl: "http://100.64.0.11" },
    { id: "c-runner", baseUrl: "http://100.64.0.13" },
  ]);
  reg = createPackRegistry({ file });
  try {
    assert.deepEqual(reg.runnerList().map((r) => r.id), ["a-runner", "c-runner"], "removed row is gone");
  } finally {
    reg.close();
    process.env.AGENT_RUNNER_ROWS = JSON.stringify([
      { id: "dead-runner", baseUrl: "http://100.64.0.99", portBase: 8851, portSpan: 32, note: "retired 0/0" },
      { id: "live-runner", baseUrl: "http://100.64.0.14", portBase: 8891, portSpan: 32, note: "alive" },
    ]);
  }
});
