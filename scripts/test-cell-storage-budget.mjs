#!/usr/bin/env node
// ── Workspace cap + /data budget (park-platform-cells-across-nodes 0.2/0.3) ──
//
// Measured live 2026-12-03: cells/ 7.7G, largest workspace 1060 MB, on a 30G
// disk shared with containerd that hit kubelet's eviction line three times in
// one day. workspace/ is the only regenerable part (platform-cell-state-
// protection), so it is the only thing eviction may delete.
//
//   node --test --test-force-exit scripts/test-cell-storage-budget.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "cell-storage-"));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const disk = await import("../gateway/cell-disk.js");

function makeCell(userId, workspaceBytes, lastActiveMs) {
  const root = path.join(TMP, userId);
  const ws = path.join(root, "workspace");
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, "f"), Buffer.alloc(workspaceBytes, 0x61));
  return { userId, root, workspaceBytes, lastActiveMs };
}

test("workspace limit: default is 2× the measured max, env overrides", () => {
  assert.equal(disk.workspaceLimitBytes({}), 2120 * 1024 * 1024);
  assert.equal(disk.workspaceLimitBytes({ CELL_WORKSPACE_LIMIT_MB: "50" }), 50 * 1024 * 1024);
  // A hostile/zero value falls back rather than deleting everything.
  assert.equal(disk.workspaceLimitBytes({ CELL_WORKSPACE_LIMIT_MB: "0" }), 2120 * 1024 * 1024);
});

test("under the limit nothing is evicted", async () => {
  const a = makeCell("a", 100, 1);
  const r = await disk.evictLeastRecentlyUsed([a], 1000);
  assert.deepEqual(r.evicted, []);
  assert.ok(fs.existsSync(path.join(a.root, "workspace")));
});

test("over the limit: oldest workspace deleted first, newest kept", async () => {
  const old = makeCell("old", 400, 1000);
  const mid = makeCell("mid", 400, 2000);
  const fresh = makeCell("fresh", 400, 3000);
  const r = await disk.evictLeastRecentlyUsed([old, mid, fresh], 1000);
  assert.deepEqual(r.evicted, ["old"], `only enough to get under 1200→800, got ${r.evicted}`);
  assert.ok(!fs.existsSync(path.join(old.root, "workspace")), "oldest removed");
  assert.ok(fs.existsSync(path.join(fresh.root, "workspace")), "newest kept");
});

test("the waking cell is never evicted, even if it is the oldest", async () => {
  const waking = makeCell("waking", 400, 1);
  const other = makeCell("other", 400, 2000);
  const r = await disk.evictLeastRecentlyUsed([waking, other], 500, { protectUserId: "waking" });
  assert.deepEqual(r.evicted, ["other"]);
  assert.ok(fs.existsSync(path.join(waking.root, "workspace")), "the waking cell keeps its workspace");
});

test("an undeletable workspace is reported, not fatal; the rest still free", async () => {
  const bad = makeCell("bad", 400, 1000);
  const good = makeCell("good", 400, 2000);
  const removeDir = async (p) => {
    if (p.includes("bad")) throw new Error("EBUSY");
    fs.rmSync(p, { recursive: true, force: true });
  };
  const r = await disk.evictLeastRecentlyUsed([bad, good], 500, { removeDir });
  assert.deepEqual(r.failed.map((f) => f.userId), ["bad"]);
  assert.deepEqual(r.evicted, ["good"]);
});

test("data budget: reserve is available bytes, not a fixed count", async () => {
  const reserve = 1000;
  const okStat = async () => ({ bavail: 2, bsize: 1000 }); // 2000 available
  const lowStat = async () => ({ bavail: 1, bsize: 500 }); // 500 available
  assert.equal((await disk.dataBudget(TMP, { reserveBytes: reserve, statfs: okStat })).ok, true);
  const low = await disk.dataBudget(TMP, { reserveBytes: reserve, statfs: lowStat });
  assert.equal(low.ok, false);
  assert.equal(low.availableBytes, 500);
});

test("data budget: a failed statfs is unknown, not a refusal", async () => {
  const r = await disk.dataBudget(TMP, { statfs: async () => { throw new Error("ENOSYS"); } });
  assert.equal(r.ok, true);
  assert.equal(r.unknown, true);
});

test("DataBudgetError names the available budget and the reserve", () => {
  const e = new disk.DataBudgetError({ availableBytes: 500 * 1048576, reserveBytes: 4096 * 1048576 });
  assert.equal(e.code, "insufficient_disk_budget");
  assert.match(e.message, /500 MB available/);
  assert.match(e.message, /4096 MB reserved/);
});
