#!/usr/bin/env node
// ── Over-cell admission policy (2026-12-05 incident) ────────────────────────
//
// aloadtree's cell measured 3.9 GiB while DISK_DEFAULTS hard was 2 GiB:
// classifyDisk said `over` and spawner refused to start the cell — every API
// 502, and the user could not clean up because cleaning needs a live cell.
//
// What this pins:
//   a) the defaults are no longer below a real cell (3.9 GiB reads `ok`);
//   b) an over cell still STARTS (warning, not refusal) and a new heavy WRITE
//      is refused at the write gate;
//   c) the per-cell knobs override the defaults.
//
//   node --test --test-force-exit scripts/test-cell-disk-over-startup.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const disk = await import("../gateway/cell-disk.js");

const GiB = 1024 * 1024 * 1024;
const MI = 1024 * 1024;

test("a) defaults leave a 3.9 GiB cell startable (the incident size)", () => {
  assert.equal(disk.DISK_DEFAULTS.hardBytes, 8 * GiB, "hard raised from 2 GiB");
  assert.equal(disk.DISK_DEFAULTS.softBytes, 4 * GiB, "soft raised alongside");
  assert.equal(disk.classifyDisk(Math.round(3.9 * GiB), disk.DISK_DEFAULTS), "ok");
});

test("b1) an over cell starts: the over state yields a readable warning, never a spawn refusal", () => {
  const over = { totalBytes: 8 * GiB, softBytes: 4 * GiB, hardBytes: 8 * GiB, state: "over" };
  const message = disk.overDiskWarningMessage(over, "aloadtree");
  assert.match(message, /aloadtree/, "cell id in the log");
  assert.match(message, /8192 MiB/, "current bytes (MiB)");
  assert.match(message, /4096 MiB/, "soft limit (MiB)");
  assert.match(message, /8192 MiB/, "hard limit (MiB)");
  assert.match(message, /Starting anyway/, "admission allows the spawn");
});

test("b2) a new heavy write is refused only while over", () => {
  const over = { totalBytes: 8 * GiB, softBytes: 4 * GiB, hardBytes: 8 * GiB, state: "over" };
  assert.throws(() => disk.refuseDiskOverWrite(over, "aloadtree"), (err) => {
    assert.equal(err.code, "cell_disk_over_limit");
    assert.equal(err.status, 429);
    assert.match(err.friendly, /磁盘上限/);
    return true;
  });
  const ok = { totalBytes: 100 * MI, softBytes: 4 * GiB, hardBytes: 8 * GiB, state: "ok" };
  assert.doesNotThrow(() => disk.refuseDiskOverWrite(ok, "aloadtree"), "an ok cell keeps writing");
});

test("c) env overrides win over the defaults", () => {
  const b = disk.diskBudgets({ CELL_DISK_SOFT_MB: "512", CELL_DISK_HARD_MB: "2048" });
  assert.deepEqual(b, { softBytes: 512 * MI, hardBytes: 2 * GiB });
  assert.equal(disk.classifyDisk(2 * GiB, b), "over", "the override is what classifies");
});