// Lock semantics of scripts/facet-runtime.mjs (the one writer that syncs the
// facet runtime). Run: node --test --test-force-exit scripts/test-facet-runtime-lock.mjs
//
// The regression this pins: a sync that died mid-run left `sync.lock/` with the
// pid of a process that no longer existed, and every later sync printed
// "another sync holds the lock" for half an hour (until the 30-minute mtime
// staleness kicked in) while nothing held it at all (2026-12-30).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquireLock } from "./facet-runtime.mjs";

function freshDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "facet-runtime-lock-"));
  test.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a free lock is acquired and released", () => {
  const dir = freshDir();
  const lock = acquireLock(dir);
  assert.ok(lock, "a free runtime dir must hand out the lock");
  lock.release();
  const again = acquireLock(dir);
  assert.ok(again, "after release the lock is free again");
  again.release();
});

test("a lock held by a LIVE pid is respected", () => {
  const dir = freshDir();
  const held = acquireLock(dir);
  assert.ok(held);
  assert.equal(acquireLock(dir), null, "a second writer must be refused while the holder is alive");
  held.release();
});

test("a lock whose holder pid is gone is stolen immediately, not after staleMs", () => {
  const dir = freshDir();
  mkdirSync(path.join(dir, "sync.lock"));
  // Above both Linux pid_max (4194304) and macOS pid_max (99998), so this pid
  // cannot name a live process: process.kill(pid, 0) → ESRCH. (999999 can still
  // collide with a host pid inside CI containers and flake.)
  const deadPid = 2 ** 31 - 2;
  writeFileSync(path.join(dir, "sync.lock", "pid"), `${deadPid}\n`);
  const stolen = acquireLock(dir, { staleMs: 30 * 60 * 1000 });
  assert.ok(stolen, "a dead holder must not block the next sync for 30 minutes");
  const pid = Number.parseInt(readFileSync(path.join(stolen.path, "pid"), "utf8"), 10);
  assert.equal(pid, process.pid, "the stolen lock now belongs to this process");
  stolen.release();
});

test("a lock without a pid file falls back to the mtime rule", () => {
  const dir = freshDir();
  mkdirSync(path.join(dir, "sync.lock"));
  assert.equal(acquireLock(dir, { staleMs: 60_000 }), null, "fresh lock without pid: refused");
  const old = new Date(Date.now() - 120_000);
  utimesSync(path.join(dir, "sync.lock"), old, old);
  const stolen = acquireLock(dir, { staleMs: 60_000 });
  assert.ok(stolen, "past staleMs the lock is taken over");
  stolen.release();
});