#!/usr/bin/env node
// ── Demo pool capacity is reserved synchronously (fix-demo-capacity-race) ────
//
// The old guard counted only records already in `cells`; a record appears only
// after spawnCell's freePort/mkdirs. Concurrent first visits therefore all read
// zero and every one of them spawned, blowing past demoMaxCells.
//
// The stub holds its startup window open (START_DELAY_MS) so the race is
// deterministic rather than timing-dependent.

import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCellRegistry } from "../gateway/spawner.js";

// A cell stub that binds PORT after an optional delay. A user whose email
// contains "fail" exits instead, which exercises reservation release.
const STUB = `
import http from "node:http";
const port = Number(process.env.PORT || 0);
const email = String(process.env.CELL_USER_EMAIL || "");
if (email.includes("fail")) process.exit(3);
setTimeout(() => {
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ pid: process.pid, port }));
  });
  server.listen(port, "127.0.0.1");
}, Number(process.env.START_DELAY_MS || 0));
process.on("SIGTERM", () => process.exit(0));
`;

async function makeRegistry(overrides = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "demo-capacity-")));
  const stub = path.join(root, "stub-cell.mjs");
  await writeFile(stub, STUB);
  const registry = createCellRegistry({
    dataRoot: path.join(root, "cells"),
    secret: "test-secret",
    startTimeoutMs: 15_000,
    idleReapSecs: 0,
    demoMaxCells: 3,
    serverEntry: stub,
    env: { ...process.env, START_DELAY_MS: "800" },
    ...overrides,
  });
  return { root, registry };
}

const demoUser = (n) => ({ email: `demo-${n}@demo.invalid`, groups: ["demo"] });

test("6 concurrent first visits under a cap of 3 start at most 3 cells", async () => {
  const { root, registry } = await makeRegistry();
  try {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => registry.ensure(demoUser(i))),
    );
    const started = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter(
      (r) => r.status === "rejected" && r.reason?.code === "demo_capacity",
    );
    assert.equal(started.length, 3, `exactly 3 spawns may pass, got ${started.length}`);
    assert.equal(refused.length, 3, `the other 3 must be refused as demo_capacity, got ${refused.length}`);
    const liveDemos = registry.status().filter((c) => c.demo && ["running", "starting"].includes(c.state));
    assert.equal(liveDemos.length, 3, "the registry must agree: 3 demo cells at most");
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed demo spawn releases its reservation", async () => {
  const { root, registry } = await makeRegistry({ demoMaxCells: 1 });
  try {
    await assert.rejects(registry.ensure(demoUser("fail")), /exited|startup|listened/);
    const cell = await registry.ensure(demoUser("ok"));
    assert.ok(cell.pid > 0, "the slot freed by the failure must admit the next demo");
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("sequential demo behaviour is unchanged", async () => {
  const { root, registry } = await makeRegistry({ demoMaxCells: 2, env: { ...process.env, START_DELAY_MS: "0" } });
  try {
    const a = await registry.ensure(demoUser("a"));
    const b = await registry.ensure(demoUser("b"));
    assert.ok(a.pid > 0 && b.pid > 0);
    await assert.rejects(registry.ensure(demoUser("c")), (err) => err.code === "demo_capacity");
  } finally {
    await registry.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
