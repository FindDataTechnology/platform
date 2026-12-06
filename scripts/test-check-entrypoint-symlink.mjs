// Proof that the direct-run guard survives a symlinked entry path.
//
// The old guard compared `path.resolve(argv[1])` against
// `new URL(import.meta.url).pathname`; when the entry is reached through a
// symlink (macOS /tmp -> /private/tmp, or a shim), the two never match and the
// script exits 0 without running main. The fixture below spawns a real check
// script through a symlink and asserts its main() actually ran.
//
// Run: node --test scripts/test-check-entrypoint-symlink.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), "..");

test("isEntrypoint matches through a symlink", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "entrypoint-"));
  try {
    const link = path.join(dir, "link.mjs");
    symlinkSync(SELF, link);
    assert.equal(isEntrypoint(import.meta.url, link), true);
    assert.equal(isEntrypoint(import.meta.url, path.join(dir, "other.mjs")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("symlinked entry still executes main", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "entrypoint-"));
  try {
    const link = path.join(dir, "check-rebuild-parity.mjs");
    symlinkSync(path.join(REPO, "scripts", "check-rebuild-parity.mjs"), link);
    const res = spawnSync(process.execPath, [link, "--help"], { cwd: REPO, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Compare rebuild output/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renamed symlink entry still executes main", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "entrypoint-"));
  try {
    // Deliberately a different basename: a guard keyed on the invoked filename
    // (endsWith / path.resolve) would treat this as an import and print nothing.
    const link = path.join(dir, "queue-check-shim.mjs");
    symlinkSync(path.join(REPO, "scripts", "check-trading-queue-starved.mjs"), link);
    const res = spawnSync(process.execPath, [link, "--selftest"], { cwd: REPO, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /selftest 通过/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
