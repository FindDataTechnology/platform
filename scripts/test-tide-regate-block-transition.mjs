// tide-regate-block-transition (1.1): regate block must transition ready→blocked.
//
// The gap: tide-regate wrote task.gate events for block verdicts but never
// called completeTask, so 19 ready cards carried block verdicts without ever
// entering blocked state (rework never saw them).
//
// Run: node --test scripts/test-tide-regate-block-transition.mjs

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import * as ledger from "../lib/wave-ledger.js";
import { TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";
import { blockTransitionEligible } from "./tide-regate.mjs";
import { healRegateBlockCards, planRegateBlockHeal, resolveInspectDb } from "./tide-inspect.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGATE = path.join(REPO, "scripts", "tide-regate.mjs");
const INSPECT = path.join(REPO, "scripts", "tide-inspect.mjs");

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function freshLedger() {
  const dir = mkdtempSync(path.join(tmpdir(), "regate-block-"));
  tmpDirs.push(dir);
  const db = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(db);
  return { dir, db };
}

function passingGate() {
  return {
    verdict: "pass",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "pass", reason: null, evidence: {} })),
    missing: [],
  };
}

function failingGate() {
  return {
    verdict: "fail",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "fail", reason: `check ${id} failed` })),
    missing: [],
  };
}

function newTask(waveId, { taskId, kind = "implement", changeId = "test-block" }) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId,
    kind,
    repo: REPO,
    baseSha: "bcccb831eae305e7c85406c8c64a69df966e0500",
    branch: "tide/dogfood",
    fileWhitelist: ["scripts/tide-regate.mjs"],
    acceptance: [{ id: "a1", kind: "command-succeeds" }],
    deliverable: kind === "implement" ? "required" : "none",
  });
}

// A pre-1.1 regate's block gate: verdict "block" with full check evidence
// (the real SQL snapshot carries the same detail).
function blockGate() {
  return {
    verdict: "block",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "fail", reason: `check ${id} failed` })),
    missing: [],
  };
}

function toReady(taskId, agent = "w1") {
  ledger.offerTask(taskId);
  ledger.claimTask(taskId, { agent });
  ledger.startTask(taskId, { agent });
  const settled = ledger.settleTask(taskId, { agent, reason: "ok" });
  assert.equal(settled.ok, true, `settleTask(${taskId}): ${settled.code ?? settled.error ?? ""}`);
  assert.equal(ledger.getTask(taskId).status, "ready");
}

// ── 1. Positive: regate block on ready → blocked ─────────────────────────────

test("completeTask with fail gate transitions ready→blocked (positive)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-pos" });
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");
  assert.equal(blockTransitionEligible(ledger.getTask("bl-x--1.1"), failingGate()), true, "ready non-merge card must be eligible");

  const result = ledger.completeTask("bl-x--1.1", { gate: failingGate() });
  assert.equal(result.ok, true, `completeTask should succeed: ${result.code ?? result.error}`);
  assert.equal(result.target, "blocked");
  assert.equal(ledger.getTask("bl-x--1.1").status, "blocked");
});

// ── 1b. Positive: real regate verdict is "block" (wave-ledger normalizes it) ──

test("completeTask with real block verdict transitions ready→blocked (positive)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-real" });
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");
  assert.equal(blockTransitionEligible(ledger.getTask("bl-x--1.1"), blockGate()), true, "real block verdict must be eligible");

  const result = ledger.completeTask("bl-x--1.1", { gate: blockGate() });
  assert.equal(result.ok, true, `completeTask should accept block verdict: ${result.code ?? result.error}`);
  assert.equal(result.target, "blocked");
  assert.equal(ledger.getTask("bl-x--1.1").status, "blocked");
});

// ── 2. Positive: gate_settled event is written with verdict=fail ─────────────

test("completeTask with fail gate writes task.gate_settled(verdict=fail)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-event" });
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");

  ledger.completeTask("bl-x--1.1", { gate: failingGate() });

  const events = ledger.listTaskEvents("bl-x--1.1");
  const settled = events.find((e) => e.kind === "task.gate_settled");
  assert.ok(settled, "expected task.gate_settled event");
  assert.equal(settled.detail.verdict, "fail");
});

// ── 3. Negative: unknown verdict → stays ready ───────────────────────────────

test("completeTask with unknown gate stays ready (negative)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-unknown" });
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");

  const unknownGate = {
    verdict: "unknown",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "unknown", reason: "cannot judge" })),
    missing: ["ci"],
  };
  const result = ledger.completeTask("bl-x--1.1", { gate: unknownGate });
  assert.equal(result.ok, true);
  assert.equal(result.target, "ready");
  assert.equal(ledger.getTask("bl-x--1.1").status, "ready");
  assert.equal(blockTransitionEligible(ledger.getTask("bl-x--1.1"), unknownGate), false, "unknown verdict has no block edge");
});

// ── 3b. Negative: pass verdict has no block edge (verdict is the only variable) ─

test("pass verdict: no block edge on a ready card (negative)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-pass" });
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");

  // Same ready non-merge card the positive cases use; only the verdict differs.
  assert.equal(blockTransitionEligible(ledger.getTask("bl-x--1.1"), passingGate()), false, "pass verdict has no block edge");
  assert.equal(ledger.getTask("bl-x--1.1").status, "ready", "pass must leave the card ready");
});

// ── 4. Negative: merge card exempt (regate decision, not just identification) ─

test("merge card: block verdict is not eligible for transition (negative)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-merge" });
  // Merge card is identified by kind=merge
  newTask(w.waveId, { taskId: "bl-x--merge", kind: "merge" });
  toReady("bl-x--merge");

  const mergeTask = ledger.getTask("bl-x--merge");
  assert.equal(ledger.isMergeAdmissionCard(mergeTask), true, "merge card must be identified as merge");
  assert.equal(blockTransitionEligible(mergeTask, failingGate()), false, "merge card must be exempt from ready→blocked");

  // Control: an identical ready non-merge card IS eligible — the assertion
  // above cannot pass vacuously.
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");
  assert.equal(blockTransitionEligible(ledger.getTask("bl-x--1.1"), failingGate()), true);
});

// ── 5. Idempotent: already-blocked → no re-transition ─────────────────────────

test("already-blocked card: completeTask returns not_ready (idempotent)", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-block-idem" });
  newTask(w.waveId, { taskId: "bl-x--1.1" });
  toReady("bl-x--1.1");

  // First block
  ledger.completeTask("bl-x--1.1", { gate: failingGate() });
  assert.equal(ledger.getTask("bl-x--1.1").status, "blocked");

  // Second block: should return not_ready, not crash
  const result = ledger.completeTask("bl-x--1.1", { gate: failingGate() });
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_ready");
  assert.equal(ledger.getTask("bl-x--1.1").status, "blocked", "status must remain blocked");
  assert.equal(blockTransitionEligible(ledger.getTask("bl-x--1.1"), failingGate()), false, "blocked card has no second edge");
});

// ── 6. Wiring: tide-regate.mjs calls completeTask for block verdicts ─────────

test("tide-regate.mjs sources block→blocked transition (wiring)", () => {
  const src = execFileSync("node", ["-e", `const fs=require('fs');process.stdout.write(fs.readFileSync('${REGATE}','utf8'))`], { encoding: "utf8" });
  // The block/fail vocabulary and the merge guard live in the exported decision.
  assert.ok(src.includes("export function blockTransitionEligible"), "tide-regate must export the block decision");
  // Call-site needle: the decision must be wired to completeTask. Searching the
  // pass branch's own `completeTask(taskId, { gate })` would let a deleted call
  // site stay green.
  const at = src.indexOf("if (!dryRun && blockTransitionEligible(task, gate))");
  assert.ok(at > 0, "tide-regate must call blockTransitionEligible at the block call site");
  assert.ok(
    src.slice(at, at + 120).includes("completeTask(taskId, { gate })"),
    "block decision must be wired to completeTask",
  );
});

// ── 1.2: --db precedence (a silently ignored --db heals the wrong ledger) ─────

test("resolveInspectDb honours --db=<path> before env/default", () => {
  const p = path.join(tmpdir(), "explicit-equals.db");
  assert.equal(resolveInspectDb(["--db=" + p], { TIDE_DB: "/should/not/win.db" }), p);
});

test("resolveInspectDb honours --db <path> before env/default", () => {
  const p = path.join(tmpdir(), "explicit-space.db");
  assert.equal(resolveInspectDb(["--db", p], { TIDE_DB: "/should/not/win.db" }), p);
});

test("resolveInspectDb falls back to TIDE_DB when no --db flag", () => {
  const p = path.join(tmpdir(), "from-env.db");
  assert.equal(resolveInspectDb(["--apply"], { TIDE_DB: p }), p);
});

test("resolveInspectDb defaults to ~/.facet/tide.db when nothing given", () => {
  const expected = path.join(os.homedir(), ".facet", "tide.db");
  assert.equal(resolveInspectDb([], {}), expected);
});

test("resolveInspectDb --db as last arg (no value) falls back to env/default", () => {
  // A truncated argv like `--db` at the end must not crash or pick up
  // an unrelated next arg — it should silently fall through to env/default.
  const env = { TIDE_DB: "/env-win.db" };
  assert.equal(resolveInspectDb(["--db"], env), path.resolve("/env-win.db"));
  assert.equal(resolveInspectDb(["--db"], {}), path.join(os.homedir(), ".facet", "tide.db"));
});

// ── 1.2: planner — same vocabulary as 1.1, merge snapshot is only a hint ─────

function readyCard(overrides = {}) {
  return {
    taskId: "bl-heal--1.1",
    isMerge: false,
    latestGateVerdict: "block",
    checks: blockGate().checks,
    missing: [],
    ...overrides,
  };
}

test("planRegateBlockHeal selects ready+block/fail non-merge cards with evidence", () => {
  const [block, fail] = planRegateBlockHeal({
    readyCards: [readyCard(), readyCard({ taskId: "bl-heal--1.2", latestGateVerdict: "fail" })],
  });
  assert.deepEqual(
    [block.taskId, block.verdict, fail.taskId, fail.verdict],
    ["bl-heal--1.1", "block", "bl-heal--1.2", "fail"],
  );
  assert.equal(block.checks.length, TIDE_GATE_CHECKS.length, "gate evidence must survive the plan for block");
  assert.equal(fail.checks.length, TIDE_GATE_CHECKS.length, "gate evidence must survive the plan for fail");
  assert.deepEqual(block.missing, []);
  assert.deepEqual(fail.missing, []);
});

test("planRegateBlockHeal skips unknown/no verdict, merge, and control stays selected", () => {
  const candidates = planRegateBlockHeal({
    readyCards: [
      readyCard({ taskId: "unknown-card", latestGateVerdict: "unknown" }),
      readyCard({ taskId: "no-verdict", latestGateVerdict: undefined }),
      readyCard({ taskId: "merge-card", isMerge: true }),
      readyCard({ taskId: "block-card" }),
    ],
  });
  assert.deepEqual(candidates.map((c) => c.taskId), ["block-card"], "only ready+block/fail non-merge heals");
});

test("planRegateBlockHeal tolerates null checks (malformed gate detail) without crash", () => {
  // A gate event detail with `checks: null` (malformed but parseable) must not
  // crash the planner — the executor will skip it with COMPLETE_TASK_EVIDENCE_INCOMPLETE.
  const candidates = planRegateBlockHeal({
    readyCards: [readyCard({ taskId: "null-checks-card", checks: null })],
  });
  assert.equal(candidates.length, 1, "planner must not crash on null checks");
  assert.equal(candidates[0].taskId, "null-checks-card");
  assert.equal(candidates[0].checks, undefined, "null checks must become undefined, not [{}]");
});

// ── 1.2: executor — ledger-authoritative recheck, same transition as 1.1 ─────

test("healRegateBlockCards dryRun reports but leaves status ready", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-dry" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  toReady("bl-heal--1.1");

  const out = await healRegateBlockCards({ db, candidates: planRegateBlockHeal({ readyCards: [readyCard()] }), dryRun: true });
  assert.deepEqual(out.healed, [{ taskId: "bl-heal--1.1", verdict: "block", to: "blocked" }]);
  assert.deepEqual(out.skipped, []);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "ready", "report-only must not write");
});

test("healRegateBlockCards apply transitions ready→blocked and writes gate_settled", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-apply" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  toReady("bl-heal--1.1");

  const out = await healRegateBlockCards({ db, candidates: planRegateBlockHeal({ readyCards: [readyCard()] }) });
  assert.deepEqual(out.healed, [{ taskId: "bl-heal--1.1", verdict: "block", to: "blocked" }]);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "blocked");
  const settled = ledger.listTaskEvents("bl-heal--1.1").find((e) => e.kind === "task.gate_settled");
  assert.ok(settled, "heal must emit the same gate_settled event as completeTask");
  assert.equal(settled.detail.verdict, "fail", "block verdict normalizes to fail like 1.1");
});

// ── 1.2: real stock shape — the verdict detail carries missing=[...] ─────────
// Every stock candidate measured on the production ledger (2026-12-15: 21/21,
// e.g. ["acceptance"], ["ci","acceptance"]) carries a NON-empty `missing`
// array; every other fixture in this file uses missing=[]. `missing` names the
// checks the verdict could not run, not a reason to leave the card ready —
// a heal that skipped it would stay green here and do nothing on real data.
test("healRegateBlockCards transitions the real stock shape (verdict detail with missing=[...])", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-stock-shape" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  toReady("bl-heal--1.1");

  const candidates = planRegateBlockHeal({ readyCards: [readyCard({ missing: ["acceptance"] })] });
  assert.deepEqual(candidates[0].missing, ["acceptance"], "the snapshot's missing list must survive planning");

  const out = await healRegateBlockCards({ db, candidates });
  assert.deepEqual(out.healed, [{ taskId: "bl-heal--1.1", verdict: "block", to: "blocked" }]);
  assert.deepEqual(out.skipped, []);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "blocked", "missing-only candidates must still reach blocked");
});

test("healRegateBlockCards transitions fail verdict cards end to end", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-fail" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  toReady("bl-heal--1.1");

  const candidates = planRegateBlockHeal({ readyCards: [readyCard({ taskId: "bl-heal--1.1", latestGateVerdict: "fail" })] });
  assert.equal(candidates[0].verdict, "fail", "planner must surface fail verdicts too");

  const out = await healRegateBlockCards({ db, candidates });
  assert.deepEqual(out.healed, [{ taskId: "bl-heal--1.1", verdict: "fail", to: "blocked" }]);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "blocked", "fail verdict must transition to blocked");
});

test("healRegateBlockCards is idempotent: second pass skips not_ready", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-idem" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  toReady("bl-heal--1.1");
  const candidates = planRegateBlockHeal({ readyCards: [readyCard()] });

  const first = await healRegateBlockCards({ db, candidates });
  const second = await healRegateBlockCards({ db, candidates });
  assert.equal(first.healed.length, 1);
  assert.deepEqual(second.healed, []);
  assert.deepEqual(second.skipped, [{ taskId: "bl-heal--1.1", why: "not_ready" }]);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "blocked");
});

test("healRegateBlockCards rechecks merge with the ledger, ignoring a lying snapshot", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-merge" });
  newTask(w.waveId, { taskId: "bl-heal--merge", kind: "merge" });
  toReady("bl-heal--merge");
  // Snapshot says non-merge; ledger says merge. Ledger must win.
  const out = await healRegateBlockCards({ db, candidates: planRegateBlockHeal({ readyCards: [readyCard({ taskId: "bl-heal--merge" })] }) });
  assert.deepEqual(out.healed, []);
  assert.deepEqual(out.skipped, [{ taskId: "bl-heal--merge", why: "merge_admission" }]);
  assert.equal(ledger.getTask("bl-heal--merge").status, "ready", "merge cards belong to the steward face");
});

test("healRegateBlockCards refuses incomplete gate evidence instead of fabricating it", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-noevidence" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  toReady("bl-heal--1.1");

  const out = await healRegateBlockCards({ db, candidates: planRegateBlockHeal({ readyCards: [readyCard({ checks: [] })] }) });
  assert.deepEqual(out.healed, []);
  assert.deepEqual(out.skipped, [{ taskId: "bl-heal--1.1", why: "COMPLETE_TASK_EVIDENCE_INCOMPLETE" }]);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "ready");
});

// report-only is the DEFAULT `tide inspect` mode; if it promises a heal that
// apply then refuses (incomplete evidence), the operator's report lies.
test("healRegateBlockCards dryRun refuses incomplete evidence too, matching apply", async () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-heal-dry-noevidence" });
  newTask(w.waveId, { taskId: "bl-heal--1.1" });
  newTask(w.waveId, { taskId: "bl-heal--1.2" });
  toReady("bl-heal--1.1");
  toReady("bl-heal--1.2");

  const candidates = planRegateBlockHeal({
    readyCards: [
      readyCard({ checks: [] }),
      readyCard({ taskId: "bl-heal--1.2", checks: [{ id: "file-whitelist", status: "pass" }] }),
    ],
  });
  const dry = await healRegateBlockCards({ db, candidates, dryRun: true });
  const applied = await healRegateBlockCards({ db, candidates });
  assert.deepEqual(dry, applied, "the report-only promise must equal what apply does");
  assert.deepEqual(dry.healed, []);
  assert.deepEqual(dry.skipped.map((s) => s.why), [
    "COMPLETE_TASK_EVIDENCE_INCOMPLETE",
    "COMPLETE_TASK_EVIDENCE_INCOMPLETE",
  ]);
  assert.equal(ledger.getTask("bl-heal--1.1").status, "ready");
  assert.equal(ledger.getTask("bl-heal--1.2").status, "ready");
});

test("healRegateBlockCards skips a vanished task without crashing", async () => {
  const { db } = freshLedger();
  const out = await healRegateBlockCards({ db, candidates: [{ taskId: "gone--1.1", verdict: "block", checks: [], missing: [] }] });
  assert.deepEqual(out.healed, []);
  assert.deepEqual(out.skipped, [{ taskId: "gone--1.1", why: "not_ready" }]);
});

// ── 1.2: Wiring — `tide inspect` must actually run the healer ─────────────────
// The spec scenario "存量由 inspect 转换" is judged by the CLI, not by the
// exported fns. Every heal test above calls planRegateBlockHeal /
// healRegateBlockCards directly, so deleting the call site from main() stayed
// green while `--apply` silently stopped healing (same hole 1.1's wiring test
// pins for tide-regate; --apply was once a no-op for the wrong db too). The
// string pins below catch a deleted call site; the spawned-CLI test after them
// catches drift in the SQL snapshot and the --db / dryRun=!apply wiring that a
// grep cannot see.

test("tide-inspect.mjs wires the stock heal into main (wiring)", () => {
  const src = readFileSync(INSPECT, "utf8");
  assert.ok(src.includes("export function planRegateBlockHeal"), "tide-inspect must export the planner");
  assert.ok(src.includes("export async function healRegateBlockCards"), "tide-inspect must export the healer");
  const planAt = src.indexOf("planRegateBlockHeal({ readyCards: readyGateCards })");
  assert.ok(planAt > 0, "main() must build candidates from the ready-card snapshot");
  // Exact needle: `dryRun: !apply` is the report/apply switch — flipping or
  // dropping it makes --apply never write (or --apply-less mode write), which
  // is exactly the silently-ignored-flag shape.
  const healAt = src.indexOf("healRegateBlockCards({ db: DB, candidates: blockCandidates, dryRun: !apply })");
  assert.ok(healAt > planAt, "main() must run the healer with dryRun=!apply after planning");
});

// ── 1.2: end-to-end — spec scenario through the real CLI ─────────────────────
// The ready-card snapshot (sqlite3 JSON query over task_ledger/task_events) and
// the argv->DB plumbing are unreachable from the exported fns: a renamed column
// or a broken --db read would leave every test above green while `--apply`
// crashes or heals the wrong ledger on the real inspection path. Spawn the
// actual CLI against a scratch ledger, the same shape tide-drive's CLI tests
// use. The board probe and node-lease read are pinned inert: neither is what
// this scenario judges, and both reach outside the scratch ledger.
const SQLITE3_CLI = spawnSync("sqlite3", ["-version"], { encoding: "utf8" });
const hasSqlite3Cli = SQLITE3_CLI.status === 0;

function runInspect(db, stateFile, dir, args) {
  try {
    return {
      status: 0,
      stdout: execFileSync(process.execPath, [INSPECT, "--db", db, ...args], {
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 10 * 1024 * 1024,
        env: {
          ...process.env,
          TIDE_BOARD_PROBE_STATE: stateFile,
          TIDE_BOARD_PROBE_EVERY_MS: String(24 * 3600_000),
          KUBECONFIG: path.join(dir, "no-kubeconfig"),
        },
      }),
      stderr: "",
    };
  } catch (e) {
    return {
      status: e.status ?? 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? String(e),
    };
  }
}

test("tide inspect --apply heals a stock block card end to end (scratch ledger)", { skip: hasSqlite3Cli ? false : "sqlite3 CLI unavailable — tide inspect cannot run without it" }, () => {
  const { dir, db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-cli-heal" });
  newTask(w.waveId, { taskId: "bl-cli-heal-change--1.1", changeId: "cli-heal-change" });
  toReady("bl-cli-heal-change--1.1");
  // The pre-1.1 regate shape on the real ledger: a task.gate event, no transition.
  ledger.recordTaskEvent("bl-cli-heal-change--1.1", "task.gate", {
    attempt: 1,
    detail: { ...blockGate(), byRole: "verifier" },
  });

  const stateFile = path.join(dir, "probe.state.json");
  writeFileSync(stateFile, JSON.stringify({ lastAt: Date.now(), ok: true, rc: 0 }));

  // Report-only: names the card, leaves it ready (exit 1 = issues found).
  const report = runInspect(db, stateFile, dir, ["--json", "--no-story-scan"]);
  assert.equal(report.status, 1, `report-only must report the issue\n${report.stderr}`);
  assert.deepEqual(
    JSON.parse(report.stdout).regateBlockHeal.map((h) => h.taskId),
    ["bl-cli-heal-change--1.1"],
    "the SQL snapshot must surface the stock block card",
  );
  assert.equal(ledger.getTask("bl-cli-heal-change--1.1").status, "ready", "report-only must not write");

  // Apply: the same transition 1.1 makes, through completeTask's fail branch.
  const apply = runInspect(db, stateFile, dir, ["--apply", "--json"]);
  assert.equal(apply.status, 0, `apply must succeed\n${apply.stderr}`);
  assert.deepEqual(
    JSON.parse(apply.stdout).regateBlockHeal,
    [{ taskId: "bl-cli-heal-change--1.1", verdict: "block", to: "blocked" }],
  );
  assert.equal(ledger.getTask("bl-cli-heal-change--1.1").status, "blocked");
  assert.equal(
    ledger.listTaskEvents("bl-cli-heal-change--1.1").find((e) => e.kind === "task.gate_settled")?.detail.verdict,
    "fail",
    "the heal must settle through the same gate_settled event as 1.1",
  );

  // Idempotent: the next scheduled run is clean and the card stays blocked.
  const again = runInspect(db, stateFile, dir, ["--apply", "--json", "--no-story-scan"]);
  assert.equal(again.status, 0, `re-run must be clean\n${again.stderr}`);
  assert.deepEqual(JSON.parse(again.stdout).regateBlockHeal, []);
  assert.equal(ledger.getTask("bl-cli-heal-change--1.1").status, "blocked");
});

test("tide inspect skips a review-kind admit card end to end (merge exemption via ledger)", { skip: hasSqlite3Cli ? false : "sqlite3 CLI unavailable — tide inspect cannot run without it" }, () => {
  const { dir, db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-cli-merge" });
  // A merge admission card spelled the OTHER way: kind=review carries an
  // `admit` acceptance item, so isMergeAdmissionCard recognises it by its
  // acceptance, not by its kind spelling. The SQL planner only sees
  // kind='review', so it DOES surface this card as a candidate — the ledger
  // recheck in the executor is what exempts it. Without this test, deleting
  // that recheck stays green while --apply steals a steward card.
  ledger.createTask({
    taskId: "bl-cli-merge-change--review",
    waveId: w.waveId,
    changeId: "cli-merge-change",
    kind: "review",
    repo: REPO,
    baseSha: "bcccb831eae305e7c85406c8c64a69df966e0500",
    branch: "tide/dogfood",
    fileWhitelist: ["scripts/tide-inspect.mjs"],
    acceptance: [{ id: "admit", command: "tide admit --change cli-merge-change --db <db>" }],
    deliverable: "none",
  });
  toReady("bl-cli-merge-change--review");
  ledger.recordTaskEvent("bl-cli-merge-change--review", "task.gate", {
    attempt: 1,
    detail: { ...blockGate(), byRole: "verifier" },
  });

  const stateFile = path.join(dir, "probe.state.json");
  writeFileSync(stateFile, JSON.stringify({ lastAt: Date.now(), ok: true, rc: 0 }));

  const report = runInspect(db, stateFile, dir, ["--json", "--no-story-scan"]);
  assert.equal(report.status, 0, `report-only must not flag a merge card as an issue\n${report.stderr}`);
  const parsed = JSON.parse(report.stdout);
  assert.deepEqual(parsed.regateBlockHeal, [], "no merge admission card is healed");
  assert.deepEqual(parsed.regateBlockSkipped, [{ taskId: "bl-cli-merge-change--review", why: "merge_admission" }], "the ledger recheck exempts it");
  assert.equal(ledger.getTask("bl-cli-merge-change--review").status, "ready", "merge cards belong to the steward face");

  const apply = runInspect(db, stateFile, dir, ["--apply", "--json"]);
  assert.equal(apply.status, 0, `apply must succeed\n${apply.stderr}`);
  assert.deepEqual(JSON.parse(apply.stdout).regateBlockHeal, []);
  assert.equal(ledger.getTask("bl-cli-merge-change--review").status, "ready", "merge card must stay ready");
  assert.equal(
    ledger.listTaskEvents("bl-cli-merge-change--review").find((e) => e.kind === "task.gate_settled"),
    undefined,
    "no settle event: the card was never transitioned",
  );
});
