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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(scriptDir, "tide-regate.mjs");
const RUNNER = path.join(scriptDir, "tide-run-backlog.mjs");

// The repo pins `engines.node >= 22` (package.json), and better-sqlite3 13 —
// which every ledger read goes through — SEGFAULTs instead of throwing on
// node 20 (measured on this machine: v20.20.2 + better-sqlite3@13.2.0,
// `new Database(":memory:")` → signal 11). The shell a card is judged in
// sometimes carries an older node, so resolve an interpreter the repo actually
// supports rather than dying inside a native module: the tool gets judged
// instead of the shell. Loud when no supported node exists.
function nodeMajor(bin) {
  try {
    return Number(execFileSync(bin, ["-v"], { encoding: "utf8" }).trim().replace(/^v/, "").split(".")[0]);
  } catch {
    return 0;
  }
}

function supportedNode() {
  if (nodeMajor(process.execPath) >= 22) return process.execPath;
  const candidates = [];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, "node"));
  }
  candidates.push("/opt/homebrew/bin/node", "/usr/local/bin/node");
  for (const bin of candidates) {
    if (nodeMajor(bin) >= 22) return bin;
  }
  throw new Error(
    `tide-regate needs node >= 22 (repo engines); current ${process.version}, no supported node on PATH`,
  );
}

const NODE = supportedNode();

function run(args) {
  try {
    return { code: 0, out: execFileSync(NODE, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env } }) };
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

// ── the runner's settle hook (tide-auto-regate-on-settle 1.1) ────────────────
//
// The switch / role / argv / never-throw units and the real-child test live in
// `scripts/test-auto-regate.mjs` (one place, and that one crosses a real process
// boundary). What this file must still prove is that the runner WIRES them: a
// hook that exists but is never reached is the "probe nobody reads" failure —
// the three-role chain would keep waiting for a verdict while every unit test
// stays green.

test("the runner wires the hook inside the settle branch, after the delivery commit", () => {
  const src = readFileSync(RUNNER, "utf8");
  const branch = src.indexOf('"settled" in outcome');
  assert.ok(branch > 0, "the settle hook must exist in the runner");
  const call = src.indexOf("runAutoRegate({ taskId: task.taskId", branch);
  assert.ok(call > branch, "regate must run from inside the settle branch");
  const commit = src.indexOf(": commitDelivery({");
  assert.ok(commit > 0 && commit < call, "the re-judge reads the tree the card delivered");
  // The child runs in runCwd; a relative --db would resolve to a DIFFERENT file
  // there ("no such task" on every card). The path must be pinned first.
  assert.match(src, /dbPath: path\.resolve\(dbPath\)/);
});

// ── verifier notes land in the repo, never at the process's cwd ─────────────
test("note anchor: the regate source builds openspec paths from its own repo, not process.cwd()", () => {
  // 2026-12-22: launchd runs the CI reader with cwd=/, so every verifier note
  // targeted /openspec/... and died ENOENT — the whole batch wrote zero notes.
  // A cwd-anchored path passes every unit test and fails only under launchd,
  // which is why this is a source-level pin, not a runtime assertion.
  const src = readFileSync(SCRIPT, "utf8");
  assert.ok(!/path\.join\(process\.cwd\(\), "openspec"/.test(src), "openspec note paths must not be cwd-anchored");
  assert.match(src, /path\.resolve\(path\.dirname\(new URL\(import\.meta\.url\)\.pathname\), "\.\."\)/);
});
