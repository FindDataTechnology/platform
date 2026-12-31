// Node registry lifecycle (fleet, 2026-12-31):
//   · a stale row can be retired; an online one is left alone unless named
//   · retirement refuses a node that still holds a live lease (deleting that
//     row would strand the task the placement gate reads it for)
//   · dryRun reports the same answer and changes nothing

import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-31T02:00:00.000Z");
const MIN = 60_000;
const TTL = 60_000;

function engineWith(store) {
  return createWorkEngine({
    store,
    space: "tide",
    nodeId: "mac-test",
    capabilities: [],
    projects: {},
    spaces: ["tide"],
    tickTtlMs: TTL,
    now: T0,
    executors: [],
  });
}

function seed(store, nodeId, { ageMs = 10 * MIN, staleAfterMs = TTL } = {}) {
  store.putNode({ nodeId, heartbeatAt: T0 - ageMs, staleAfterMs, capabilities: [], projects: [], spaces: ["tide"] });
}

test("retireNodes: a stale row goes, an online row survives, dryRun changes nothing", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = engineWith(store);
  seed(store, "win-dead", { ageMs: 10 * MIN });
  seed(store, "win-live", { ageMs: 1_000 });

  const preview = engine.retireNodes({ now: T0, dryRun: true });
  assert.deepEqual(preview.retired.map((n) => n.nodeId), ["win-dead"]);
  assert.ok(engine.nodes({ now: T0 }).some((n) => n.nodeId === "win-dead"), "dryRun must not delete");

  const done = engine.retireNodes({ now: T0 });
  assert.deepEqual(done.retired.map((n) => n.nodeId), ["win-dead"]);
  assert.deepEqual(done.nodes.map((n) => n.nodeId), ["win-live"]);

  const again = engine.retireNodes({ now: T0 });
  assert.equal(again.retired.length, 0, "nothing stale left to retire");

  const named = engine.retireNodes({ now: T0, nodeId: "win-live" });
  assert.deepEqual(named.retired.map((n) => n.nodeId), ["win-live"], "naming an online node retires exactly it");
});

test("retireNodes: a node holding a live lease is skipped, not deleted", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = engineWith(store);
  seed(store, "win-busy", { ageMs: 10 * MIN });
  const lease = store.acquireLease({ kind: "task", key: "t-shared", holder: "win-busy", ttlMs: 5 * MIN, now: T0 });
  assert.equal(lease.ok, true);

  const out = engine.retireNodes({ now: T0 });
  assert.equal(out.retired.length, 0);
  assert.equal(out.skipped.length, 1);
  assert.equal(out.skipped[0].reason, "holds_lease");
  assert.deepEqual(out.skipped[0].leases, ["task:t-shared"]);
  assert.equal(store.getNode("win-busy").nodeId, "win-busy", "the row the lease points at stays");

  // Once the lease is gone the same call retires it.
  store.releaseLease({ kind: "task", key: "t-shared", holder: "win-busy" });
  assert.deepEqual(engine.retireNodes({ now: T0 }).retired.map((n) => n.nodeId), ["win-busy"]);
});

test("deleteNode: memory, sqlite and jsonl all drop the row and keep the rest", () => {
  for (const backend of ["memory", "sqlite", "jsonl"]) {
    const dir = backend === "memory" ? undefined : fsTmp(backend);
    const store = createWorkStore({ backend, ...(dir ? { dir } : {}) });
    seed(store, "a", { ageMs: 10 * MIN });
    seed(store, "b", { ageMs: 1_000 });
    assert.equal(store.deleteNode("a"), true);
    assert.equal(store.getNode("a"), null);
    assert.equal(store.deleteNode("a"), false);
    assert.deepEqual(store.listNodes().map((n) => n.nodeId), ["b"]);
    store.close();
  }
});

function fsTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `facet-retire-${prefix}-`));
}
