#!/usr/bin/env node
// ── Cross-shard respawn guard (openspec: park-platform-cells-across-nodes 1.4) ─
//
//   node --test scripts/test-cell-respawn-guard.mjs
//
// The defect this pins: the gateway respawns any cell it cannot reach. On one
// node that is right — the process is wedged, the root is right here. Across
// shards it is catastrophic: the cell may be alive on another node, and a
// respawn here creates an empty data root that masquerades as the user's.
//
// Two arms, and the second is the one that makes the first mean anything:
//   A. root exists but this executor cannot reach it ⇒ NO process is spawned.
//   B. root is reachable (the single-shard case) ⇒ respawn still works.
// Without B, "no spawn" would pass for a guard that refuses everything.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCellRegistry, userIdFor } from "../gateway/spawner.js";

const STUB = `
import http from "node:http";
const port = Number(process.env.PORT || 0);
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ pid: process.pid }));
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;

async function makeRegistry(overrides = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "respawn-guard-")));
  const stub = path.join(root, "stub-cell.mjs");
  await writeFile(stub, STUB);
  const registry = createCellRegistry({
    dataRoot: path.join(root, "cells"),
    secret: "test-secret",
    startTimeoutMs: 15_000,
    idleReapSecs: 0,
    serverEntry: stub,
    env: { ...process.env },
    ...overrides,
  });
  return { root, registry };
}

test("arm A: a root this executor cannot reach spawns no process", async () => {
  const { root, registry } = await makeRegistry({
    // The user already has data somewhere else; from here it is not reachable.
    dataRootReachable: () => false,
  });
  const email = "moved@respawn-guard.test";
  try {
    // Give the user a non-empty root so the "first spawn" case is ruled out —
    // the guard must be about reachability, not about directory existence.
    await mkdir(path.join(root, "cells", userIdFor(email), "workspace"), { recursive: true });

    await assert.rejects(
      () => registry.ensure({ email, groups: [] }),
      (err) => err.code === "shard_unreachable",
    );
    const live = registry.status().filter((c) => c.userId === userIdFor(email));
    assert.equal(live.length, 0, `no cell record may be created, got ${live.length}`);
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("arm B: a reachable root still respawns (the guard is not a blanket refusal)", async () => {
  const { root, registry } = await makeRegistry({
    dataRootReachable: () => true,
  });
  const email = "local@respawn-guard.test";
  try {
    const cell = await registry.ensure({ email, groups: [] });
    assert.ok(cell.pid > 0, "cell spawned");
    assert.equal(registry.status().filter((c) => c.userId === userIdFor(email)).length, 1);
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("no guard configured keeps the legacy behaviour byte-for-byte", async () => {
  const { root, registry } = await makeRegistry(); // dataRootReachable omitted
  const email = "legacy@respawn-guard.test";
  try {
    const cell = await registry.ensure({ email, groups: [] });
    assert.ok(cell.pid > 0, "single-shard deployments must be unaffected");
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
