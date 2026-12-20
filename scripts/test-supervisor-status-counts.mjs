#!/usr/bin/env node
// The System Status payload (system-status-dashboard). Two properties matter
// and both need a negative case, because a gate that never fires is not a gate:
//   • counts come from the REAL store (a readable empty store is 0, not
//     "unknown"); and
//   • an unreadable source answers "unknown", never 0 and never a missing field
//     — 0 is a fact, and a failure is not that fact.
// Health must also carry the real runtime state, not a hardcoded green.
//
// Run: node --test scripts/test-supervisor-status-counts.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { buildSupervisorStatus } = await import("../server/lib/supervisor-status.js");

function ctxWith({ docs = [], collections = [], dbReady = true, agentId = "local", bridge = null } = {}) {
  return {
    PORT: 47600,
    db: { isDbReady: () => dbReady },
    documents: { listDocuments: () => docs },
    collections: { listCollections: () => collections },
    currentAgentId: agentId,
    dshBridge: bridge,
  };
}

test("counts are read from the real stores", async () => {
  const docs = [
    { id: "1", status: "ready" },
    { id: "2", status: "ready" },
    { id: "3", status: "error" },
  ];
  const out = await buildSupervisorStatus(ctxWith({ docs, collections: [{ id: "c1" }, { id: "c2" }] }));
  assert.equal(out.documentCount, 3, "document count is the store size");
  assert.deepEqual(out.documentByStatus, { ready: 2, error: 1 }, "per-status split sums to the total");
  assert.equal(out.collectionCount, 2);
  assert.equal(out.currentAgent, "local");
  assert.equal(out.mcpToolCount, "unknown", "no runtime bridge ⇒ unknown, not 0");
});

test("a readable empty store is 0, not unknown", async () => {
  const out = await buildSupervisorStatus(ctxWith({ docs: [], collections: [] }));
  assert.equal(out.documentCount, 0, "empty is a fact");
  assert.equal(out.collectionCount, 0);
});

test("an unreadable document source is unknown, never 0", async () => {
  const ctx = ctxWith();
  ctx.documents.listDocuments = () => { throw new Error("SQLITE_CORRUPT"); };
  const out = await buildSupervisorStatus(ctx);
  assert.equal(out.documentCount, "unknown", "read failure is not a count");
  assert.equal(out.documentByStatus, null, "no fabricated per-status split");
});

test("a database that is not ready is unknown, never 0", async () => {
  const out = await buildSupervisorStatus(ctxWith({ dbReady: false }));
  assert.equal(out.documentCount, "unknown");
  assert.equal(out.collectionCount, "unknown");
});

test("MCP tool count comes from the live registry", async () => {
  const bridge = {
    isReady: () => true,
    isRestarting: () => false,
    toolRegistry: async () => ({ total: 42, servers: 3, byServer: {}, matches: [] }),
  };
  const out = await buildSupervisorStatus(ctxWith({ bridge }));
  assert.equal(out.mcpToolCount, 42);
  const rt = out.servers.find((s) => s.id === "dsh-runtime");
  assert.equal(rt?.state, "healthy");
});

test("a registry that answers {error} is unknown, not zero tools", async () => {
  const bridge = {
    isReady: () => true,
    isRestarting: () => false,
    toolRegistry: async () => ({ error: "registry unreadable", names: [] }),
  };
  const out = await buildSupervisorStatus(ctxWith({ bridge }));
  assert.equal(out.mcpToolCount, "unknown");
});

test("a registry call that throws is unknown", async () => {
  const bridge = {
    isReady: () => true,
    isRestarting: () => false,
    toolRegistry: async () => { throw new Error("transport closed"); },
  };
  const out = await buildSupervisorStatus(ctxWith({ bridge }));
  assert.equal(out.mcpToolCount, "unknown");
});

test("Health is not all-green when the runtime is down or restarting", async () => {
  const down = { isReady: () => false, isRestarting: () => false };
  const downOut = await buildSupervisorStatus(ctxWith({ bridge: down }));
  assert.equal(downOut.servers.find((s) => s.id === "dsh-runtime")?.state, "unhealthy");

  const booting = { isReady: () => false, isRestarting: () => true };
  const bootingOut = await buildSupervisorStatus(ctxWith({ bridge: booting }));
  assert.equal(bootingOut.servers.find((s) => s.id === "dsh-runtime")?.state, "starting");
});
