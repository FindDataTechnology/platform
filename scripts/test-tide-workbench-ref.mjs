// scripts/test-tide-workbench-ref.mjs
// ── tide-workbench-ref-lane-bound 1.1: the claim occupies the EXECUTION tree ──
//
// The regression this pins (2026-12-18): `dispatchTask` wrote
// `workbenchRef: task.repo` (the repo root) into `task_claims`, so every lane
// running the same repo out of a different `--cwd` worktree collided on
// `uniq_task_claims_active_workbench`; the loser surfaced as `workbench_busy`
// and was mis-booked as `ledger_contended`.
//
// Green half (real ledger): two cards, same repo, different cwds -> two
// concurrent active claims with each cwd as its workbench_ref; a legacy claim
// holding the repo ROOT does not block a lane in its own worktree.
// Red half (negative control): the same workbench twice through the REAL
// claimTask still answers `workbench_busy` — the unique index is load-bearing,
// so the green half above is not vacuously true.
//
// Run: node --test scripts/test-tide-workbench-ref.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  configureWaveLedgerDb,
  createWave,
  offerTask,
  claimTask,
  settleTask,
  getTask,
  listTaskEvents,
} from "../lib/wave-ledger.js";
import { dispatchTask, registerTideCard, workbenchOf } from "../server/tide-dispatch.js";
import { buildTideTaskCard } from "../server/tide-task-card.js";
import { claimFailureEventOf } from "./tide-run-backlog.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-workbench-db-"));
  const file = path.join(dir, "fleets.db");
  configureWaveLedgerDb(file);
  return { dir, file };
}

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tide-workbench-${tag}-`));
}

let waveSeq = 0;
function wave() {
  waveSeq += 1;
  return createWave({ capacity: 4, customId: `wave-workbench-${Date.now()}-${waveSeq}` });
}

function cardFor(w, repo, taskId) {
  const card = buildTideTaskCard({
    taskId,
    title: taskId,
    prompt: "noop",
    waveId: w.waveId,
    repo,
    baseSha: "0000000000000000000000000000000000000000",
    branch: "tide/workbench-test",
    fileWhitelist: ["noop.txt"],
    acceptance: [{ id: "a", kind: "file-contains", target: "noop.txt", expect: "x" }],
    deadlineSeconds: 600,
  });
  const task = registerTideCard(card);
  offerTask(task.taskId);
  return task;
}

// A turn that parks until the test releases it: while it is in flight, its
// claim is ACTIVE, which is exactly the state the second lane must survive.
function parkedRunner() {
  let release;
  const gate = new Promise((r) => { release = r; });
  return {
    name: "workbench-park-runner",
    // Idempotent so a failing assertion can still unblock the in-flight
    // dispatch in `finally` — otherwise the test file hangs instead of going red.
    release: () => release(),
    async runTask() {
      await gate;
      return { text: "", stopReason: "end_turn" };
    },
  };
}

function activeClaims(dbFile) {
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare("SELECT task_id, workbench_ref, status FROM task_claims WHERE status = 'active'").all();
  } finally {
    db.close();
  }
}

test("workbenchOf: cwd wins, explicit wins over cwd, repo only as a NAMED fallback", () => {
  const repo = "/tmp/repo-root";
  const cwd = "/tmp/lane-worktree";
  assert.deepEqual(workbenchOf({ cwd, repo }), { workbenchRef: path.resolve(cwd), degraded: null });
  assert.deepEqual(workbenchOf({ workbenchRef: "/tmp/explicit", cwd, repo }), { workbenchRef: "/tmp/explicit", degraded: null });
  assert.deepEqual(workbenchOf({ cwd: null, repo }), { workbenchRef: path.resolve(repo), degraded: "no_cwd_repo_fallback" });
  assert.deepEqual(workbenchOf({ cwd: null, repo: null }), { workbenchRef: null, degraded: "no_workbench" });
});

test("two worktrees of one repo claim concurrently (real ledger + real dispatch)", async () => {
  const { dir, file } = freshDb();
  const repo = tempDir("repo");
  const cwdA = tempDir("lane-a");
  const cwdB = tempDir("lane-b");
  const w = wave();
  const a = cardFor(w, repo, "wb-a");
  const b = cardFor(w, repo, "wb-b");
  const runner = parkedRunner();
  let pa = null;
  let pb = null;
  try {
    // Both dispatches are in flight at once: each claim is active while the
    // other is attempted — the exact production collision.
    pa = dispatchTask({ taskId: a.taskId, agent: "lane-a", runner, cwd: cwdA, heartbeatMs: 0 });
    const active = activeClaims(file);
    assert.equal(active.length, 1, `only lane A claimed yet: ${JSON.stringify(active)}`);
    assert.equal(active[0].workbench_ref, path.resolve(cwdA), "lane A's claim must be ITS worktree, not the repo root");

    pb = dispatchTask({ taskId: b.taskId, agent: "lane-b", runner, cwd: cwdB, heartbeatMs: 0 });
    const both = activeClaims(file);
    assert.equal(both.length, 2, `both lanes must hold active claims: ${JSON.stringify(both)}`);
    const refs = both.map((r) => r.workbench_ref).sort();
    assert.deepEqual(refs, [path.resolve(cwdA), path.resolve(cwdB)].sort());

    runner.release();
    const [ra, rb] = await Promise.all([pa, pb]);
    assert.notEqual(ra.stage, "claim", `lane A must not fail at claim: ${JSON.stringify(ra)}`);
    assert.notEqual(rb.stage, "claim", `lane B must not fail at claim: ${JSON.stringify(rb)}`);
    assert.equal(rb.code ?? null, null, `lane B claim failure code must be absent: ${JSON.stringify(rb)}`);
  } finally {
    // A failed assertion leaves a dispatch parked on the gate; release it or the
    // whole file hangs instead of reporting the failure.
    runner.release();
    await Promise.allSettled([pa, pb].filter(Boolean));
    fs.rmSync(dir, { recursive: true, force: true });
    for (const d of [repo, cwdA, cwdB]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("a legacy claim holding the repo ROOT does not block a lane worktree", async () => {
  const { dir } = freshDb();
  const repo = tempDir("repo");
  const cwd = tempDir("lane");
  const w = wave();
  const legacy = cardFor(w, repo, "wb-legacy");
  const lane = cardFor(w, repo, "wb-lane");
  // The pre-change shape: an active claim whose workbench_ref IS the repo root.
  const held = claimTask(legacy.taskId, { agent: "legacy", workbenchRef: repo });
  assert.equal(held.ok, true, JSON.stringify(held));
  const runner = parkedRunner();
  let p = null;
  try {
    p = dispatchTask({ taskId: lane.taskId, agent: "lane", runner, cwd, heartbeatMs: 0 });
    runner.release();
    const r = await p;
    assert.notEqual(r.stage, "claim", `repo-root holder must not block a worktree lane: ${JSON.stringify(r)}`);
    assert.equal(r.code ?? null, null, `no claim failure code expected: ${JSON.stringify(r)}`);
    // The legacy holder is still the active claim on the root.
    const lease = getTask(legacy.taskId);
    assert.equal(getTask(lane.taskId).status !== "offered", true, "the lane card actually moved past offered");
    assert.ok(lease, "legacy row still readable");
  } finally {
    runner.release();
    await Promise.allSettled([p].filter(Boolean));
    settleTask(legacy.taskId, { agent: "legacy", reason: "interrupted" });
    fs.rmSync(dir, { recursive: true, force: true });
    for (const d of [repo, cwd]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("RED WITNESS: the same workbench twice through the real claimTask still answers workbench_busy", () => {
  const { dir } = freshDb();
  const repo = tempDir("repo");
  const w = wave();
  const a = cardFor(w, repo, "wb-red-a");
  const b = cardFor(w, repo, "wb-red-b");
  try {
    assert.equal(claimTask(a.taskId, { agent: "x", workbenchRef: repo }).ok, true);
    const second = claimTask(b.taskId, { agent: "y", workbenchRef: repo });
    assert.equal(second.ok, false);
    assert.equal(second.code, "workbench_busy", `unique index must fire on one workbench: ${JSON.stringify(second)}`);
    assert.equal(second.holder?.taskId, a.taskId);
    settleTask(a.taskId, { agent: "x", reason: "interrupted" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("no cwd: repo fallback still claims, and the degradation is NAMED in the ledger", async () => {
  const { dir } = freshDb();
  const repo = tempDir("repo");
  const w = wave();
  const t = cardFor(w, repo, "wb-degraded");
  const runner = { name: "fast", async runTask() { return { text: "", stopReason: "end_turn" }; } };
  try {
    const r = await dispatchTask({ taskId: t.taskId, agent: "w", runner, heartbeatMs: 0, convergenceRounds: 1 });
    assert.notEqual(r.stage, "claim", JSON.stringify(r));
    const events = listTaskEvents(t.taskId).filter((e) => e.kind === "task.workbench_degraded");
    assert.equal(events.length, 1, "one degradation event per dispatch");
    assert.equal(events[0].detail.degraded, "no_cwd_repo_fallback");
    assert.equal(events[0].detail.workbenchRef, path.resolve(repo));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("claimFailureEventOf: real codes are named; only lock timeouts are contention", () => {
  const wb = claimFailureEventOf({ stage: "claim", ok: false, code: "workbench_busy", holder: { agent: "h", taskId: "t9" } });
  assert.equal(wb.event, "task.claim_workbench_busy");
  assert.equal(wb.contention, false);
  assert.equal(wb.code, "workbench_busy");
  // The spec requires the event detail to NAME the holder — the classifier
  // must carry it through, not just emit the event.
  assert.deepEqual(wb.holder, { agent: "h", taskId: "t9" }, "holder must survive classification");
  for (const code of ["not_offered", "assigned_elsewhere", "busy", "cluster_conflict"]) {
    const named = claimFailureEventOf({ stage: "claim", ok: false, code });
    assert.equal(named.event, `task.claim_${code}`, code);
    assert.equal(named.contention, false, code);
  }
  for (const code of ["LEDGER_LOCK_TIMEOUT", "SQLITE_BUSY", "SQLITE_LOCKED"]) {
    const lock = claimFailureEventOf({ stage: "claim", ok: false, code });
    assert.equal(lock.event, "task.ledger_contended", code);
    assert.equal(lock.contention, true, code);
  }
  // A non-claim stage is not this classifier's business; an uncoded failure
  // keeps the old contention bookkeeping (fail-closed).
  assert.equal(claimFailureEventOf({ stage: "run", ok: false, code: "x" }), null);
  assert.equal(claimFailureEventOf({ stage: "claim", ok: false }).contention, true);
});

test("wiring pin: the backlog collector derives the workbench and names claim failures", () => {
  const src = fs.readFileSync(path.join(SCRIPT_DIR, "tide-run-backlog.mjs"), "utf8");
  assert.equal(/workbenchRef:\s*task\.repo/.test(src), false, "the repo-root workbench pin must be gone");
  const uses = src.match(/claimFailureEventOf\(/g) ?? [];
  assert.ok(uses.length >= 2, `both claim-failure blocks must classify (found ${uses.length})`);
  const dispatchSrc = fs.readFileSync(path.join(REPO_ROOT, "packages", "facet-runtime", "src", "dispatch.js"), "utf8");
  assert.equal(/workbenchRef:\s*task\.repo/.test(dispatchSrc), false, "dispatchOffered must not pin the repo root either");
  assert.match(dispatchSrc, /workbenchOf\(\{ workbenchRef, cwd, repo:/, "dispatchTask must resolve the workbench from the execution tree");
});
