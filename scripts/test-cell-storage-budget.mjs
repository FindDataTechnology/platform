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

test("default is a dry run: reports what would go, deletes nothing", async () => {
  const old = makeCell("old", 400, 1000);
  const fresh = makeCell("fresh", 400, 3000);
  const r = await disk.evictLeastRecentlyUsed([old, fresh], 500);
  assert.deepEqual(r.wouldEvict, ["old"]);
  assert.deepEqual(r.evicted, [], "no-evict call must not report an eviction");
  assert.ok(fs.existsSync(path.join(old.root, "workspace")), "and must not delete");
  assert.ok(fs.existsSync(path.join(fresh.root, "workspace")));
});

test("the gate is off unless CELL_WORKSPACE_EVICT is exactly on", () => {
  assert.equal(disk.workspaceEvictEnabled({}), false);
  assert.equal(disk.workspaceEvictEnabled({ CELL_WORKSPACE_EVICT: "off" }), false);
  assert.equal(disk.workspaceEvictEnabled({ CELL_WORKSPACE_EVICT: "1" }), false);
  assert.equal(disk.workspaceEvictEnabled({ CELL_WORKSPACE_EVICT: "on" }), true);
  assert.equal(disk.workspaceEvictEnabled({ CELL_WORKSPACE_EVICT: " ON " }), true);
});

test("with evict: true, oldest workspace deleted first, newest kept", async () => {
  const old = makeCell("old", 400, 1000);
  const mid = makeCell("mid", 400, 2000);
  const fresh = makeCell("fresh", 400, 3000);
  const r = await disk.evictLeastRecentlyUsed([old, mid, fresh], 1000, { evict: true });
  assert.deepEqual(r.evicted, ["old"], `only enough to get under 1200→800, got ${r.evicted}`);
  assert.ok(!fs.existsSync(path.join(old.root, "workspace")), "oldest removed");
  assert.ok(fs.existsSync(path.join(fresh.root, "workspace")), "newest kept");
});

test("the waking cell is never evicted, even if it is the oldest", async () => {
  const waking = makeCell("waking", 400, 1);
  const other = makeCell("other", 400, 2000);
  const r = await disk.evictLeastRecentlyUsed([waking, other], 500, { protectUserId: "waking", evict: true });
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
  const r = await disk.evictLeastRecentlyUsed([bad, good], 500, { removeDir, evict: true });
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

// 0.2.4 negative arm: with the flag off, a call that would evict must delete
// nothing. This is the arm that keeps "deletion is allowed" from silently
// becoming "deletion happens by default".
test("0.2.4 with the flag off, no directory is deleted even when over the limit", async () => {
  const a = makeCell("a", 400, 1000);
  const b = makeCell("b", 400, 2000);
  const r = await disk.evictLeastRecentlyUsed([a, b], 100, { evict: disk.workspaceEvictEnabled({}) });
  assert.equal(disk.workspaceEvictEnabled({}), false, "the default must be off");
  assert.deepEqual(r.evicted, [], "no eviction reported");
  assert.ok(fs.existsSync(path.join(a.root, "workspace")), "a still on disk");
  assert.ok(fs.existsSync(path.join(b.root, "workspace")), "b still on disk");
  assert.equal(r.wouldEvict.length, 2, "but the dry run names both");
});

test("0.2.4 with the flag on, the same call deletes", async () => {
  const a = makeCell("a", 400, 1000);
  const b = makeCell("b", 400, 2000);
  const r = await disk.evictLeastRecentlyUsed([a, b], 100, { evict: disk.workspaceEvictEnabled({ CELL_WORKSPACE_EVICT: "on" }) });
  assert.ok(r.evicted.length > 0, "flag on ⇒ it actually evicts");
  assert.ok(!fs.existsSync(path.join(a.root, "workspace")), "oldest gone");
});

// fix-workspace-eviction-not-wired: the spawner used to refuse an over-limit
// cell forever because nothing ever freed its own regenerable workspace.
test("over cell: its own workspace is evicted, then it can wake", async () => {
  const cell = makeCell("over-cell", 400, 1000);
  const reading = { state: "over", workspaceBytes: 400 };
  const r = await disk.evictOverCellWorkspace({ root: cell.root, userId: cell.userId, reading, evict: true });
  assert.equal(r.evicted, true);
  assert.ok(!fs.existsSync(path.join(cell.root, "workspace")), "workspace freed");
});

test("over cell with the eviction switch off: dry run, nothing deleted", async () => {
  const cell = makeCell("over-dry", 400, 1000);
  const reading = { state: "over", workspaceBytes: 400 };
  const r = await disk.evictOverCellWorkspace({ root: cell.root, userId: cell.userId, reading, evict: false });
  assert.equal(r.evicted, false);
  assert.deepEqual(r.wouldEvict, ["over-dry"]);
  assert.ok(fs.existsSync(path.join(cell.root, "workspace")), "no deletion without the switch");
});

test("not-over cell: no eviction even with the switch on", async () => {
  const cell = makeCell("ok-cell", 400, 1000);
  const r = await disk.evictOverCellWorkspace({ root: cell.root, userId: cell.userId, reading: { state: "near", workspaceBytes: 400 }, evict: true });
  assert.equal(r.evicted, false);
  assert.ok(fs.existsSync(path.join(cell.root, "workspace")));
});
