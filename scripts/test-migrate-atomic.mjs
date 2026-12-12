#!/usr/bin/env node
// fix-migration-atomic: a failed copy must not leave a half-migrated target
// that every retry then refuses ("target not empty"). This runs the real
// migration script twice: once with an unreadable source (copy fails part-way)
// and once after fixing it (same cell root, must succeed).
//
//   node --test scripts/test-migrate-atomic.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts/migrate-single-to-cell.mjs");
const EMAIL = "owner@atomic.test";
const userId = createHash("sha256").update(EMAIL.trim().toLowerCase()).digest("hex").slice(0, 16);

const run = (args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, encoding: "utf8" });

test("a failed copy leaves final targets untouched and the retry succeeds", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-atomic-"));
  const srcData = path.join(scratch, "src-data");
  const srcDsh = path.join(scratch, "src-dsh");
  const cellRoot = path.join(scratch, "cells");
  fs.mkdirSync(path.join(srcData, "workspace"), { recursive: true });
  fs.mkdirSync(path.join(srcData, "data"), { recursive: true });
  fs.mkdirSync(srcDsh, { recursive: true });
  fs.writeFileSync(path.join(srcData, "workspace", "a.txt"), "workspace");
  fs.writeFileSync(path.join(srcData, "data", "other.json"), "{}");
  fs.writeFileSync(path.join(srcData, "data", "packs.db"), "pack");
  fs.writeFileSync(path.join(srcData, "data", "mp-bindings.json"), "{}");
  fs.writeFileSync(path.join(srcData, "mcp.json"), "{}");
  fs.writeFileSync(path.join(srcDsh, "f.txt"), "dsh");

  const args = ["--email", EMAIL, "--data-dir", srcData, "--dsh-home", srcDsh, "--cell-root", cellRoot];

  // Fail part-way: the dsh home is copied after the user tree, so a workspace
  // copy succeeds into staging and the dsh copy throws.
  fs.chmodSync(srcDsh, 0o000);
  let first;
  try {
    first = run(args);
  } finally {
    fs.chmodSync(srcDsh, 0o755);
  }
  assert.notEqual(first.status, 0, `the failed run must exit non-zero:\n${first.stdout}\n${first.stderr}`);
  assert.match(first.stderr, /copy failed part-way/);
  assert.ok(!fs.existsSync(path.join(cellRoot, userId)), "no half-migrated user tree");
  assert.ok(!fs.existsSync(path.join(cellRoot, "packs.db")), "no half-migrated gateway file");
  assert.deepEqual(
    fs.readdirSync(cellRoot).filter((p) => p.startsWith(".migrate-")),
    [],
    "staging tree cleaned up",
  );

  // The same cell root must now accept the migration (the defect was that it
  // refused with "target not empty" forever). A stale staging tree left by the
  // failed copy (no `.ready`) must be cleaned, not committed.
  fs.mkdirSync(path.join(cellRoot, `.migrate-${userId}-777-1`, "junk"), { recursive: true });
  const second = run(args);
  assert.equal(second.status, 0, `retry must succeed:\n${second.stdout}\n${second.stderr}`);
  assert.deepEqual(
    fs.readdirSync(cellRoot).filter((p) => p.startsWith(".migrate-")),
    [],
    "stale staging tree without .ready is removed",
  );
  const userRoot = path.join(cellRoot, userId);
  assert.equal(fs.readFileSync(path.join(userRoot, "workspace", "a.txt"), "utf8"), "workspace");
  assert.equal(fs.readFileSync(path.join(userRoot, "data", "data", "other.json"), "utf8"), "{}");
  assert.equal(fs.readFileSync(path.join(userRoot, "mcp.json"), "utf8"), "{}", "mcp.json lands beside data/");
  assert.equal(fs.readFileSync(path.join(userRoot, "dsh", "f.txt"), "utf8"), "dsh");
  assert.ok(fs.statSync(path.join(userRoot, "runtime")).isDirectory());
  assert.equal(fs.readFileSync(path.join(cellRoot, "packs.db"), "utf8"), "pack");
  assert.equal(fs.readFileSync(path.join(cellRoot, "mp-bindings.json"), "utf8"), "{}");

  // A second successful run is still refused — the guard is not weakened.
  const third = run(args);
  assert.notEqual(third.status, 0);
  assert.match(third.stderr, /target not empty/);

  fs.rmSync(scratch, { recursive: true, force: true });
});

test("an interrupted commit (SIGKILL between renames) is resumed, not refused", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-resume-"));
  const srcData = path.join(scratch, "src-data");
  const srcDsh = path.join(scratch, "src-dsh");
  const cellRoot = path.join(scratch, "cells");
  fs.mkdirSync(path.join(srcData, "workspace"), { recursive: true });
  fs.mkdirSync(path.join(srcData, "data"), { recursive: true });
  fs.mkdirSync(srcDsh, { recursive: true });
  fs.writeFileSync(path.join(srcData, "workspace", "a.txt"), "workspace");

  // Simulate a run killed mid-commit: verification finished (.ready), one
  // gateway entry already moved, the user tree still in staging.
  const stage = path.join(cellRoot, `.migrate-${userId}-999-1`);
  fs.mkdirSync(path.join(stage, userId), { recursive: true });
  fs.writeFileSync(path.join(stage, ".ready"), "1");
  fs.writeFileSync(path.join(stage, userId, "leftover.txt"), "leftover");
  fs.writeFileSync(path.join(cellRoot, "packs.db"), "already-moved");

  const args = ["--email", EMAIL, "--data-dir", srcData, "--dsh-home", srcDsh, "--cell-root", cellRoot];
  const r = run(args);
  assert.equal(r.status, 0, `resume must succeed:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /resumed an interrupted commit/);
  assert.equal(fs.readFileSync(path.join(cellRoot, userId, "leftover.txt"), "utf8"), "leftover");
  assert.ok(!fs.existsSync(stage), "staging tree removed after resume");

  fs.rmSync(scratch, { recursive: true, force: true });
});
