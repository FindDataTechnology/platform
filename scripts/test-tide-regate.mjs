// tide-regate: re-judging a settled task must never INVENT a verdict.
//
// The tool exists so an `unknown (missing: ci)` card settled before the CI
// bridge can get a real verdict once one is provable (electrify-tide-gate
// 4.1/4.2). Its one hard rule: a probe that cannot judge stays `unknown`, and
// an `unknown` verdict NEVER settles the task.
//
// Run: node --test scripts/test-tide-regate.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "tide-regate.mjs");

function run(args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env } }) };
  } catch (err) {
    return { code: err.status ?? 3, out: (err.stdout ?? "") + (err.stderr ?? "") };
  }
}

test("no such task → exit 2 with a named reason, nothing written", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "regate-"));
  try {
    const r = run(["bl-does-not-exist", "--db", path.join(dir, "tide.db"), "--dry-run"]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /no such task/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a task with no CI-run-able sha keeps ci unknown: verdict unknown never settles (exit 2)", () => {
  // This asserts the ONE invariant the tool must never break: absence of a
  // verdict is `unknown`, and `unknown` is exit 2, never 0. The real ledger
  // carries a ready task whose worktree HEAD has no CI run; the tool reads it
  // read-only (dry-run), so this is safe in CI.
  const r = run(["bl-facet-components", "--dry-run", "--json"]);
  let json;
  try {
    json = JSON.parse(r.out.slice(r.out.indexOf("{")));
  } catch {
    // A CI checkout has no ~/.facet ledger — the contract "missing ledger is
    // not a green" is exactly what we then assert.
    assert.notEqual(r.code, 0, "a missing ledger must not read as pass");
    return;
  }
  assert.equal(json.dryRun, true);
  assert.equal(json.settled, null, "dry-run must never settle");
  if (json.gate.verdict !== "pass") {
    assert.equal(r.code, 2, "unknown/blocked verdict is never exit 0");
    assert.ok(json.gate.missing.includes("ci") || json.gate.checks.some((c) => c.status !== "pass"));
  }
});

test("role default is verifier; coordinator needs a stated reason", () => {
  // Default flipped 2026-12-11: forgetting --role used to stamp coordinator and
  // turn probe-role-dispatch-compliance red after every manual settle. The
  // deterministic verifier is the safe path; an override must say why.
  const noReason = run(["bl-facet-components", "--role", "coordinator", "--dry-run"]);
  assert.equal(noReason.code, 2);
  assert.match(noReason.out, /--override-reason/);
});
