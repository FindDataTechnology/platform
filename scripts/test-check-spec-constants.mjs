// Negative test for scripts/check-spec-constants.mjs (audit 2026-12-04).
//
// The gate used to pin only 5 constants, all in cron-runner.js, while calling
// itself "spec constants". This proves the widening actually fires: a constant
// that the old 5-row gate did NOT cover (RETRY_FAST_DEFAULT_MS) is mutated in
// a staged copy of the tree and must turn the gate red.
//
// Run: node --test scripts/test-check-spec-constants.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PAIRS } from "./check-spec-constants.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function stage() {
  const root = mkdtempSync(join(tmpdir(), "spec-constants-"));
  for (const p of PAIRS) {
    for (const rel of [p.spec, p.code]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      copyFileSync(join(ROOT, rel), join(root, rel));
    }
  }
  return root;
}

function run(root) {
  return spawnSync(process.execPath, ["scripts/check-spec-constants.mjs"], {
    cwd: ROOT,
    env: { ...process.env, SPEC_CONSTANTS_ROOT: root },
    encoding: "utf8",
  });
}

test("staged copy of the real tree is green", () => {
  const root = stage();
  try {
    const r = run(root);
    assert.equal(r.status, 0, `unexpected drift:\n${r.stderr}${r.stdout}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mutating a constant the old gate did not cover turns the gate red", () => {
  const root = stage();
  try {
    assert.ok(
      PAIRS.some((p) => String(p.codeRe).includes("RETRY_FAST_DEFAULT_MS")),
      "RETRY_FAST_DEFAULT_MS must be a covered row",
    );
    const file = join(root, "server/cron-decisions.js");
    const before = readFileSync(file, "utf8");
    const after = before.replace(
      /export const RETRY_FAST_DEFAULT_MS = 60_000;/,
      "export const RETRY_FAST_DEFAULT_MS = 90_000;",
    );
    assert.notEqual(after, before, "mutation anchor not found");
    writeFileSync(file, after);

    const r = run(root);
    assert.equal(r.status, 1, "mutated constant must fail the gate");
    assert.match(r.stderr, /快速失败降级重试窗/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
