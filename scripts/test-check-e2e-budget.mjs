// check-e2e-budget: retry-recovered flakes must NOT be treated as regressions;
// only a spec whose EVERY attempt failed (Playwright's ok===false) is a hard red.
//
// The 2026-12-11 fix: under runner famine a different LARGE spec retry-clears
// each round (attempt 1 fails, retry passes, job green). The old rule counted
// any-failed-attempt as a "no flake history" regression and demanded per-file
// allowlisting — whack-a-mole. Now a recovered spec is tolerated via the budget;
// a true all-attempts-failed spec still hard-fails. This test pins both.
//
// The gate reads real Playwright JSON reports. We synthesize minimal reports
// (enough dummy specs to clear the completeness floor) with the two shapes and
// assert the exit code + message.
//
// Run: node --test scripts/test-check-e2e-budget.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-e2e-budget.mjs");
const PASS = { status: "passed" };
const FAIL = { status: "failed" };

// Enough dummy green specs to clear the ~140-file completeness floor.
function report(extra) {
  const specs = [];
  for (let i = 0; i < 140; i += 1) {
    specs.push({ file: `e2e/dummy${i}.spec.js`, title: "t", ok: true, tests: [{ results: [PASS] }] });
  }
  specs.push(...extra);
  return { suites: [{ specs, suites: [] }], stats: { expected: specs.length } };
}

function runGate(rep) {
  const dir = mkdtempSync(path.join(tmpdir(), "e2e-budget-"));
  const file = path.join(dir, "report.json");
  writeFileSync(file, JSON.stringify(rep));
  try {
    execFileSync(process.execPath, [SCRIPT, file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out: "" };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("retry-recovered flake (attempt failed, final passed) is NOT a regression — exit 0", () => {
  const r = runGate(
    report([{ file: "e2e/recovered.spec.js", title: "rec", ok: true, tests: [{ results: [FAIL, PASS] }] }]),
  );
  assert.equal(r.code, 0, `recovered-only must pass\n${r.out}`);
});

test("HARD red (every attempt failed, ok:false) in an unlisted file IS a regression — exit 1", () => {
  const r = runGate(
    report([{ file: "e2e/hard.spec.js", title: "hard", ok: false, tests: [{ results: [FAIL, FAIL] }] }]),
  );
  assert.notEqual(r.code, 0, "an all-attempts-failed spec must hard-fail");
  assert.match(r.out, /HARD red.*hard\.spec\.js/);
});

test("the distinction holds in one report: recovered tolerated, hard red still caught", () => {
  const r = runGate(
    report([
      { file: "e2e/recovered.spec.js", title: "rec", ok: true, tests: [{ results: [FAIL, PASS] }] },
      { file: "e2e/hard.spec.js", title: "hard", ok: false, tests: [{ results: [FAIL, FAIL] }] },
    ]),
  );
  assert.notEqual(r.code, 0, "the hard red must still fail the gate even beside a recovered flake");
  assert.match(r.out, /HARD red.*hard\.spec\.js/);
  assert.doesNotMatch(r.out, /HARD red.*recovered\.spec\.js/, "the recovered one must not be called a hard red");
});
