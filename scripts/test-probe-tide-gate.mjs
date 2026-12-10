// test-probe-tide-gate.mjs — wire-tide-gate-verdict-into-settle 6.1 / 6.3
// Run: node --test scripts/test-probe-tide-gate.mjs
//
// Two layers, because the probe has two jobs:
//   1. PURE: verdict → bucket → exit code (0/1/2), fail outranking unknown.
//   2. REAL: spawn the probe against a real SQLite ledger whose task points at a
//      real git worktree. The file-whitelist check reads REAL changed files
//      (`git diff base` + untracked), acceptance reads a REAL file through the
//      real evaluator, CI reads a REAL verdict file, openspec runs the REAL CLI.
//      No probe verdict is mocked: 6.3's negative self-proof is case `fail` —
//      a deliberately out-of-whitelist change must exit 1, not 0.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { bucketOf, exitCodeFor } from "./probe-tide-gate.mjs";
import { configureWaveLedgerDb, createWave, createTask, offerTask } from "../lib/wave-ledger.js";

const PROBE = path.resolve(path.dirname(new URL(import.meta.url).pathname), "probe-tide-gate.mjs");
const REAL_CHANGE = "wire-tide-gate-verdict-into-settle";

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
test.after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A real git worktree with one committed base and one post-base edit. */
function realWorktree({ changed = "lib/a.js" } = {}) {
  const dir = tmp("tide-probe-wt-");
  mkdirSync(path.join(dir, "lib"), { recursive: true });
  writeFileSync(path.join(dir, "lib/a.js"), "// base\n");
  writeFileSync(path.join(dir, "lib/b.js"), "// b\n");
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "probe@example.com");
  git("config", "user.name", "probe");
  git("add", "-A");
  git("commit", "-qm", "base");
  const baseSha = git("rev-parse", "HEAD").trim();
  // The delivery: a real, uncommitted edit after the base commit.
  mkdirSync(path.dirname(path.join(dir, changed)), { recursive: true });
  appendFileSync(path.join(dir, changed), "// delivered ok\n");
  return { dir, baseSha };
}

/**
 * Seed one open wave with one offered task bound to that worktree.
 * Default acceptance is `exit-code` — a ledger probe has no turn exit code, so
 * it honestly reads `unknown` (an `output-contains` with empty output would
 * read `fail`, which is a different negativity).
 */
function seedTask({ repo, baseSha, fileWhitelist, acceptance = [{ id: "a1", kind: "exit-code", expect: 0 }], changeId = null }) {
  const dbDir = tmp("tide-probe-db-");
  const dbPath = path.join(dbDir, "fleets.db");
  configureWaveLedgerDb(dbPath);
  const wave = createWave({ capacity: 2, customId: `wave-probe-${Date.now()}-${Math.random().toString(16).slice(2)}` });
  createTask({
    taskId: "probe-task",
    waveId: wave.waveId,
    changeId,
    repo,
    baseSha,
    branch: "main",
    fileWhitelist,
    acceptance,
    card: { schema: "run-card/1" },
  });
  offerTask("probe-task");
  return dbPath;
}

function runProbe(dbPath, extra = [], env = {}) {
  return new Promise((resolve) => {
    const childEnv = { ...process.env, ...env };
    // Under node --test these leak into the child and change its behaviour.
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_OPTIONS;
    delete childEnv.NODE_V8_COVERAGE;
    const child = spawn(process.execPath, [PROBE, "--db", dbPath, ...extra], {
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => resolve({ code: 3, stdout, stderr: String(e?.message ?? e) }));
    child.on("exit", (code) => resolve({ code: code ?? 3, stdout, stderr }));
  });
}

// ── 6.1 pure mapping ────────────────────────────────────────────────────────
test("6.1 pure: verdict → bucket covers pass / block / unknown / env_gated_pending", () => {
  assert.equal(bucketOf("pass"), "pass");
  assert.equal(bucketOf("block"), "fail");
  assert.equal(bucketOf("env_gated_pending"), "envGatedPending");
  assert.equal(bucketOf("unknown"), "unknown");
  assert.equal(bucketOf(undefined), "unknown");
});

test("6.1 pure: exit code 0/1/2, fail outranks unknown, env-gated tail is never green", () => {
  assert.equal(exitCodeFor({ pass: 3 }), 0);
  assert.equal(exitCodeFor({ pass: 1, fail: 1, unknown: 5 }), 1);
  assert.equal(exitCodeFor({ pass: 1, unknown: 1 }), 2);
  assert.equal(exitCodeFor({ pass: 1, envGatedPending: 1 }), 2);
  assert.equal(exitCodeFor({}), 0);
});

// ── 6.1 / 6.3 real end-to-end ───────────────────────────────────────────────
test("6.1 exit 0: all four checks pass on real evidence (git + file + CI file + openspec CLI)", async () => {
  const { dir, baseSha } = realWorktree({ changed: "lib/a.js" });
  const ciFile = path.join(tmp("tide-probe-ci-"), "verdict.json");
  writeFileSync(ciFile, JSON.stringify({ status: "pass", runId: "ci-42" }));
  const dbPath = seedTask({
    repo: dir,
    baseSha,
    fileWhitelist: ["lib/a.js"],
    acceptance: [{ id: "a1", kind: "file-contains", target: "lib/a.js", expect: "delivered ok" }],
    // A real change id → the real `openspec validate --strict` path runs.
    changeId: REAL_CHANGE,
  });

  const r = await runProbe(dbPath, ["--json", "--ci-verdict", ciFile]);
  const report = JSON.parse(r.stdout.trim());
  const checks = report.results[0]?.checks ?? [];
  const openspecCheck = checks.find((c) => c.id === "openspec");
  // The public snapshot prunes openspec/changes/ by design and carries no
  // `openspec` CLI; there "all four pass" is unachievable BY CONSTRUCTION, and
  // the honest contract is exit 2 with openspec unknown — never a fabricated
  // pass. The full exit-0 contract runs wherever the change tree exists.
  const pruned = openspecCheck && openspecCheck.status !== "pass";
  if (pruned) {
    assert.equal(r.code, 2, `pruned change tree must read unknown (exit 2), got ${r.code}\n${r.stdout}`);
    assert.match(openspecCheck.reason ?? "", /not found|not installed|could not run/i);
    assert.equal(report.distribution.unknown, 1);
    for (const id of ["file-whitelist", "ci", "acceptance"]) {
      assert.equal(checks.find((c) => c.id === id)?.status, "pass", `${id} must be a real pass`);
    }
    return;
  }
  assert.equal(r.code, 0, `expected exit 0, got ${r.code}\n${r.stdout}\n${r.stderr}`);
  assert.deepEqual(report.distribution, { pass: 1, fail: 0, unknown: 0, envGatedPending: 0 });
  for (const id of ["file-whitelist", "ci", "acceptance", "openspec"]) {
    assert.equal(checks.find((c) => c.id === id)?.status, "pass", `${id} must be a real pass`);
  }
  // Real evidence, not the whitelist echoed back.
  assert.deepEqual(report.results[0].changedFiles, ["lib/a.js"]);
});

test("6.3 exit 1 (negative self-proof): a real out-of-whitelist change fails the probe", async () => {
  const { dir, baseSha } = realWorktree({ changed: "lib/secret.js" });
  const dbPath = seedTask({
    repo: dir,
    baseSha,
    fileWhitelist: ["lib/a.js"],
    // Not change-bound: a plain card, so an outside file is a hard fail (a
    // change-bound card would downgrade "outside the derived scope" to unknown).
    changeId: null,
  });

  const r = await runProbe(dbPath);
  assert.equal(r.code, 1, `a deliberately out-of-whitelist task MUST exit 1, got ${r.code}\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /lib\/secret\.js/, "the failed whitelist check names the offending file");
  assert.match(r.stdout, /file-whitelist/);
});

test("6.1 exit 2: unjudged checks stay unknown, never a green", async () => {
  const { dir, baseSha } = realWorktree({ changed: "lib/a.js" });
  const dbPath = seedTask({
    repo: dir,
    baseSha,
    fileWhitelist: ["lib/a.js"],
    acceptance: [{ id: "a1", kind: "file-contains", target: "lib/a.js", expect: "delivered ok" }],
    changeId: null,
  });

  const r = await runProbe(dbPath, ["--json"]); // no CI verdict file, no changeId
  const report = JSON.parse(r.stdout.trim());
  assert.equal(r.code, 2, `expected exit 2, got ${r.code}\n${r.stdout}\n${r.stderr}`);
  assert.equal(report.distribution.unknown, 1);
  assert.equal(report.distribution.pass, 0);
  const checks = report.results[0].checks;
  assert.equal(checks.find((c) => c.id === "ci").status, "unknown");
  assert.equal(checks.find((c) => c.id === "openspec").status, "unknown");
});

test("6.1 exit 3: probe error (db does not exist)", async () => {
  const r = await runProbe(path.join(tmp("tide-probe-nodb-"), "nope.db"));
  assert.equal(r.code, 3);
});

test("6.1 exit 2: unreadable worktree makes the whitelist unknown, not pass", async () => {
  const missingRepo = path.join(tmp("tide-probe-missing-"), "does-not-exist");
  const dbPath = seedTask({
    repo: missingRepo,
    baseSha: "a".repeat(40),
    fileWhitelist: ["lib/a.js"],
    changeId: null,
  });
  const r = await runProbe(dbPath, ["--json"]);
  const report = JSON.parse(r.stdout.trim());
  assert.equal(r.code, 2);
  assert.equal(report.results[0].changedFiles, null, "an unread worktree supplies no changedFiles");
  assert.equal(report.results[0].checks.find((c) => c.id === "file-whitelist").status, "unknown");
});

// The fixture shape must be a real fleet db, not "whatever the probe tolerates".
test("fixture sanity: seeded db is a real fleet db", () => {
  const { dir, baseSha } = realWorktree();
  const dbPath = seedTask({ repo: dir, baseSha, fileWhitelist: ["lib/a.js"] });
  assert.ok(existsSync(dbPath));
});
