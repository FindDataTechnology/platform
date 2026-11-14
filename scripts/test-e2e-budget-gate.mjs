#!/usr/bin/env node
// The e2e red-budget gate decides whether a lane's reds are NEWS or known
// noise, so its own failure modes matter more than most (2026-11-15).
//
// Three ways it could lie, all of them the family this repo keeps digging out:
//   * a report from a lane that barely started has zero failed specs → "clean";
//   * a red in a file with no flake history is a regression → must be red here;
//   * a stale allowlist entry silently absorbs a regression forever → the
//     ledger must say, every run, which listed files actually ran clean.
//
// These drive the REAL script against synthetic Playwright reports (its actual
// input shape), so the assertions are on the gate's decisions, not on a
// re-implementation of them.
//
// Run: node scripts/test-e2e-budget-gate.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, "check-e2e-budget.mjs");
const tmp = mkdtempSync(path.join(os.tmpdir(), "e2e-budget-"));

let seq = 0;
function report({ specs, unexpected = 0 }) {
  const file = path.join(tmp, `report-${++seq}.json`);
  const suites = specs.map((s) => ({
    file: s.file,
    specs: [{ file: s.file, title: s.title ?? "case", tests: [{ results: s.results }] }],
  }));
  writeFileSync(file, JSON.stringify({ suites, stats: { expected: specs.length, unexpected } }));
  return file;
}

// `n` files, all passing — enough to clear the lane floor.
function passingLane(n) {
  return Array.from({ length: n }, (_, i) => ({ file: `lane-${i}.spec.js`, results: [{ status: "passed" }] }));
}

function run(file, env = {}) {
  try {
    const out = execFileSync(process.execPath, [GATE, file], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, E2E_MIN_SPEC_FILES: "1", ...env },
    });
    return { status: 0, out };
  } catch (err) {
    return { status: err.status ?? 1, out: `${err.stdout || ""}${err.stderr || ""}` };
  }
}

let passed = 0;
let failed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err?.message || err).split("\n").join("\n       ")}`);
  }
};

check("a clean lane passes and states how many listed files ran clean", () => {
  const r = run(report({ specs: passingLane(3) }));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /e2e lane clean/);
  assert.match(r.out, /known-flaky ledger:/);
});

check("a red in a file with no flake history is a regression", () => {
  const r = run(
    report({
      specs: [...passingLane(2), { file: "brand-new.spec.js", results: [{ status: "failed" }] }],
      unexpected: 1,
    }),
  );
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no flake history: brand-new\.spec\.js/);
});

check("a red in a listed file, inside the budget, passes but says it was hit", () => {
  const r = run(
    report({
      specs: [...passingLane(2), { file: "session-open.spec.js", results: [{ status: "failed" }, { status: "passed" }] }],
      unexpected: 1,
    }),
  );
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /in files with flake history/);
});

// The defect this pins (2026-11-15): `ledger()` used to live inside the
// `unexpected === 0` branch, so the ONE run that produced a red printed no
// ledger at all — the run where knowing "which listed files ran clean" is the
// whole point. It printed on clean runs and stayed silent on the interesting
// ones: the "success says nothing" shape this gate exists to prevent.
check("the ledger also prints on a run that has reds inside the budget", () => {
  const r = run(
    report({
      specs: [
        ...passingLane(2),
        { file: "auth-catalog.spec.js", results: [{ status: "passed" }] },
        { file: "fleets.spec.js", results: [{ status: "passed" }] },
        { file: "session-open.spec.js", results: [{ status: "failed" }] },
      ],
      unexpected: 1,
    }),
  );
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /known-flaky ledger:/, "a red run must still report the ledger");
  const counts = /known-flaky ledger: (\d+) ran clean, (\d+) went red/.exec(r.out);
  assert.ok(counts, `ledger line missing its counts:\n${r.out}`);
  assert.equal(counts[1], "2", "auth-catalog + fleets ran clean and must be counted as such");
  assert.equal(counts[2], "1");
});

// Entries dropped on 2026-11-15 (onboarding, pack-usage) must not creep back in
// by accident: if either reddens it is a regression now, and the gate must say
// so instead of tolerating it.
check("a dropped entry reddening is a regression, not a tolerated flake", () => {
  const r = run(
    report({
      specs: [...passingLane(2), { file: "onboarding.spec.js", results: [{ status: "failed" }] }],
      unexpected: 1,
    }),
  );
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no flake history: onboarding\.spec\.js/);
});

check("a retried-then-passed spec still counts as a red (CI's retries cannot hide a flake)", () => {
  const r = run(
    report({
      specs: [...passingLane(2), { file: "nobody.spec.js", results: [{ status: "failed" }, { status: "passed" }] }],
      unexpected: 0,
    }),
  );
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no flake history: nobody\.spec\.js/);
});

check("a report from a lane that barely ran is red, not clean", () => {
  const r = run(report({ specs: passingLane(2) }), { E2E_MIN_SPEC_FILES: "100" });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /did not run to completion/);
});

check("a missing report is red (the lane never reached the reporter)", () => {
  const r = run(path.join(tmp, "does-not-exist.json"));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no readable e2e report/);
});

console.log(`\ne2e red-budget gate: ${passed}/${passed + failed} cases passed`);
if (failed) process.exit(1);
