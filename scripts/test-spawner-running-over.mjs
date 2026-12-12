#!/usr/bin/env node
// fix-workspace-eviction-not-wired + 2026-12-05 disk-over incident: an over-limit
// cell still STARTS (refusing spawn locked the user out of their own cell with
// every API 502) — growth is stopped at the write gate instead. The one thing
// that must never happen is deleting a RUNNING cell's live workspace underneath
// it; eviction only applies to non-running cells (which wake fresh anyway).
//
//   node --test scripts/test-spawner-running-over.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "spawner-running-over-"));
process.env.CELL_DISK_SOFT_MB = "0.001";
process.env.CELL_DISK_HARD_MB = "0.001";
process.env.CELL_WORKSPACE_EVICT = "on";

const { createCellRegistry, userIdFor } = await import("../gateway/spawner.js");

test("a running over-cap cell starts (not refused) and its workspace is NOT evicted", async (t) => {
  const email = "running@over.test";
  const userId = userIdFor(email);
  const dataRoot = path.join(TMP, "cells");
  const root = path.join(dataRoot, userId);
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "live.txt"), Buffer.alloc(5000, 0x61));

  const registry = createCellRegistry({
    dataRoot,
    secret: "test-secret",
    startTimeoutMs: 1000,
    idleReapSecs: 0,
  });
  // A live cell: the spawner must not delete its workspace.
  registry.cells.set(userId, {
    userId,
    email,
    state: "running",
    pid: 12345,
    port: 4321,
    lastTraffic: Date.now(),
    startedAt: Date.now(),
    child: { exitCode: null },
  });

  // Over the cap admits the running cell (it is already up; growing it stops at
  // the write gate) rather than rejecting — the 2026-12-05 lockout fix.
  const cell = await registry.ensure({ email });
  assert.equal(cell.state, "running", "an over-cap running cell keeps serving");
  assert.ok(fs.existsSync(path.join(workspace, "live.txt")), "live workspace must survive");
  assert.ok(fs.existsSync(workspace), "workspace dir must survive");

  t.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
});
