#!/usr/bin/env node
// ── Spawner health check is pinned to THIS cell (fix-spawn-port-identity) ────
//
// freePort() releases its probe before the child binds, so a foreign listener
// can take the port in the window. The child then dies on EADDRINUSE, but the
// old waitForPort saw any TCP accept as success and marked the cell running.
//
// The negative test injects a port held by a foreign server; the stub cell
// tries to bind it and exits, exactly like the real server.js on EADDRINUSE.

import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCellRegistry, userIdFor } from "../gateway/spawner.js";

const STUB = `
import http from "node:http";
const port = Number(process.env.PORT || 0);
const server = http.createServer((req, res) => res.end("cell"));
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;

async function makeRegistry(overrides = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "spawn-identity-")));
  const stub = path.join(root, "stub-cell.mjs");
  await writeFile(stub, STUB);
  const registry = createCellRegistry({
    dataRoot: path.join(root, "cells"),
    secret: "test-secret",
    startTimeoutMs: 5_000,
    idleReapSecs: 0,
    serverEntry: stub,
    env: process.env,
    ...overrides,
  });
  return { root, registry };
}

function occupyPort() {
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.end("foreign");
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

test("a foreign listener on the port is never reported as a running cell", async () => {
  const { server, port } = await occupyPort();
  const { root, registry } = await makeRegistry({ allocatePort: async () => port });
  try {
    const outcome = await registry.ensure({ email: "alice@spawn-identity.test", groups: [] })
      .then((cell) => ({ ok: true, cell }), (err) => ({ ok: false, err }));
    assert.equal(outcome.ok, false, "ensure must fail: the listener is not this cell's child");
    const live = registry.status().filter((c) => c.userId === userIdFor("alice@spawn-identity.test"));
    assert.equal(live.filter((c) => c.state === "running").length, 0, "no cell may be marked running");
  } finally {
    await registry.shutdown();
    await new Promise((r) => server.close(r));
    await rm(root, { recursive: true, force: true });
  }
});

test("a normal spawn still reaches running", async () => {
  const { root, registry } = await makeRegistry();
  try {
    const cell = await registry.ensure({ email: "bob@spawn-identity.test", groups: [] });
    assert.ok(cell.port > 0 && cell.pid > 0);
    assert.equal(registry.status().find((c) => c.userId === cell.userId)?.state, "running");
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
