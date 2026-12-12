// test-tide-gate-settle.mjs
// Tests for OpenSpec wire-tide-gate-verdict-into-settle tasks 2.1 and 2.2
// Run: node --test scripts/test-tide-gate-settle.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
import os from "node:os";
import path from "node:path";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  offerTask,
  claimTask,
  startTask,
  settleTask,
  completeTask,
  getTask,
  listTaskEvents,
} from "../lib/wave-ledger.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-gate-settle-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}

function wave() {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-${Date.now()}-${Math.random().toString(16).slice(2)}` });
}

function task(w, overrides = {}) {
  return createTask({
    taskId: overrides.taskId ?? `task-${Math.random().toString(16).slice(2)}`,
    waveId: w.waveId,
    changeId: "tide-v2-task-lease-acp-workers",
    repo: REPO_ROOT, // workspace 绝对路径不得混入测试数据（同族第三次实证）
    baseSha: "3ea3e6f6e",
    branch: "integrate/tide",
    fileWhitelist: ["lib/wave-ledger.js"],
    acceptance: ["node --test lib/task-ledger.test.js 全绿"],
    card: { schema: "run-card/1" },
    ...overrides,
  });
}

function makeGate(verdict, checks = []) {
  const baseChecks = [
    { id: "file-whitelist", status: "pass", reason: null, evidence: { changed: ["lib/a.js"] } },
    { id: "ci", status: "pass", reason: null, evidence: { runId: "ci-1" } },
    { id: "acceptance", status: "pass", reason: null, evidence: { items: [{ id: "a1", status: "pass" }] } },
    { id: "openspec", status: "pass", reason: null, evidence: { output: "valid" } },
  ];
  const gateChecks = checks.length > 0 ? checks : baseChecks;
  return {
    verdict,
    checks: gateChecks,
    missing: gateChecks.filter((c) => c.status !== "pass").map((c) => c.id),
    ok: verdict === "pass",
    taskId: "test-task",
  };
}

test("2.1: dispatchTask normal return leaves status 'ready' (not done) and a closed claim", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    offerTask(t.taskId);
    const claimed = claimTask(t.taskId, { agent: "w1" });
    assert.equal(claimed.ok, true);
    assert.equal(claimed.task.status, "leased");
    startTask(t.taskId, { agent: "w1" });
    const settled = settleTask(t.taskId, { agent: "w1", reason: "ok" });
    assert.equal(settled.ok, true);
    assert.equal(settled.task.status, "ready", "worker normal return should land in ready, not done");
    assert.equal(settled.claim.status, "closed", "claim should be closed");
    assert.equal(settled.claim.closeReason, "ok");
    const events = listTaskEvents(t.taskId);
    const settledEvent = events.find((e) => e.kind === "task.settled");
    assert.ok(settledEvent, "task.settled event should exist");
    assert.equal(settledEvent.detail.reason, "ok");
    assert.equal(settledEvent.detail.target, "ready");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.2 (b): completeTask pass -> done", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    offerTask(t.taskId);
    claimTask(t.taskId, { agent: "w1" });
    startTask(t.taskId, { agent: "w1" });
    settleTask(t.taskId, { agent: "w1", reason: "ok" });
    // Task is now in ready state
    let current = getTask(t.taskId);
    assert.equal(current.status, "ready");

    // Run gate with pass verdict
    const gate = makeGate("pass");
    const result = completeTask(t.taskId, { gate });
    assert.equal(result.ok, true);
    assert.equal(result.verdict, "pass");
    assert.equal(result.target, "done");

    current = getTask(t.taskId);
    assert.equal(current.status, "done", "pass verdict should move ready -> done");

    // Check evidence_ref has gate summary
    assert.ok(current.evidenceRef, "evidence_ref should be set");
    assert.equal(current.evidenceRef.verdict, "pass");
    assert.ok(Array.isArray(current.evidenceRef.checks));
    assert.equal(current.evidenceRef.checks.length, 4);

    // Check task_events has gate_settled event
    const events = listTaskEvents(t.taskId);
    const gateEvent = events.find((e) => e.kind === "task.gate_settled");
    assert.ok(gateEvent, "task.gate_settled event should exist");
    assert.equal(gateEvent.detail.verdict, "pass");
    assert.ok(Array.isArray(gateEvent.detail.checks));
    assert.equal(gateEvent.detail.checks.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.2 (c): completeTask fail -> blocked", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    offerTask(t.taskId);
    claimTask(t.taskId, { agent: "w1" });
    startTask(t.taskId, { agent: "w1" });
    settleTask(t.taskId, { agent: "w1", reason: "ok" });
    let current = getTask(t.taskId);
    assert.equal(current.status, "ready");

    // Run gate with fail verdict
    const gate = makeGate("fail", [
      { id: "file-whitelist", status: "fail", reason: "files outside whitelist: lib/secret.js", evidence: { outside: ["lib/secret.js"] } },
      { id: "ci", status: "pass", reason: null, evidence: { runId: "ci-1" } },
      { id: "acceptance", status: "pass", reason: null, evidence: { items: [{ id: "a1", status: "pass" }] } },
      { id: "openspec", status: "pass", reason: null, evidence: { output: "valid" } },
    ]);
    const result = completeTask(t.taskId, { gate });
    assert.equal(result.ok, true);
    assert.equal(result.verdict, "fail");
    assert.equal(result.target, "blocked");

    current = getTask(t.taskId);
    assert.equal(current.status, "blocked", "fail verdict should move ready -> blocked");

    // Check evidence_ref has gate summary
    assert.ok(current.evidenceRef, "evidence_ref should be set");
    assert.equal(current.evidenceRef.verdict, "fail");

    // Check task_events has gate_settled event with fail verdict
    const events = listTaskEvents(t.taskId);
    const gateEvent = events.find((e) => e.kind === "task.gate_settled");
    assert.ok(gateEvent, "task.gate_settled event should exist");
    assert.equal(gateEvent.detail.verdict, "fail");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.2 (d): completeTask unknown -> ready + event", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    offerTask(t.taskId);
    claimTask(t.taskId, { agent: "w1" });
    startTask(t.taskId, { agent: "w1" });
    settleTask(t.taskId, { agent: "w1", reason: "ok" });
    let current = getTask(t.taskId);
    assert.equal(current.status, "ready");

    // Run gate with unknown verdict
    const gate = makeGate("unknown", [
      { id: "file-whitelist", status: "pass", reason: null, evidence: { changed: ["lib/a.js"] } },
      { id: "ci", status: "unknown", reason: "CI probe not wired", evidence: null },
      { id: "acceptance", status: "pass", reason: null, evidence: { items: [{ id: "a1", status: "pass" }] } },
      { id: "openspec", status: "pass", reason: null, evidence: { output: "valid" } },
    ]);
    const result = completeTask(t.taskId, { gate });
    assert.equal(result.ok, true);
    assert.equal(result.verdict, "unknown");
    assert.equal(result.target, "ready");

    current = getTask(t.taskId);
    assert.equal(current.status, "ready", "unknown verdict should stay in ready");

    // Check evidence_ref has gate summary
    assert.ok(current.evidenceRef, "evidence_ref should be set");
    assert.equal(current.evidenceRef.verdict, "unknown");

    // Check task_events has gate_unknown event
    const events = listTaskEvents(t.taskId);
    const gateEvent = events.find((e) => e.kind === "task.gate_unknown");
    assert.ok(gateEvent, "task.gate_unknown event should exist for unknown verdict");
    assert.equal(gateEvent.detail.verdict, "unknown");
    assert.ok(Array.isArray(gateEvent.detail.checks));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.2: completeTask rejects non-ready task", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    // Task is in queued state, not ready
    const gate = makeGate("pass");
    const result = completeTask(t.taskId, { gate });
    assert.equal(result.ok, false);
    assert.equal(result.code, "not_ready");
    assert.equal(result.status, "queued");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.2: completeTask validates gate structure", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    offerTask(t.taskId);
    claimTask(t.taskId, { agent: "w1" });
    startTask(t.taskId, { agent: "w1" });
    settleTask(t.taskId, { agent: "w1", reason: "ok" });

    // Missing gate
    let result = completeTask(t.taskId, {});
    assert.equal(result.ok, false);
    assert.match(result.code ?? "", /GATE_REQUIRED/);

    // Invalid verdict
    result = completeTask(t.taskId, { gate: { verdict: "invalid", checks: [] } });
    assert.equal(result.ok, false);
    assert.match(result.code ?? "", /INVALID_VERDICT/);

    // Missing checks
    result = completeTask(t.taskId, { gate: { verdict: "pass" } });
    assert.equal(result.ok, false);
    assert.match(result.code ?? "", /GATE_CHECKS_REQUIRED/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.2: completeTask pass with non-pass checks stays ready", async () => {
  const dir = freshDb();
  try {
    const w = wave();
    const t = task(w);
    offerTask(t.taskId);
    claimTask(t.taskId, { agent: "w1" });
    startTask(t.taskId, { agent: "w1" });
    settleTask(t.taskId, { agent: "w1", reason: "ok" });

    // Gate verdict is "pass" but one check is "fail" - this should not move to done
    const gate = makeGate("pass", [
      { id: "file-whitelist", status: "pass", reason: null, evidence: { changed: ["lib/a.js"] } },
      { id: "ci", status: "fail", reason: "CI failed", evidence: { runId: "ci-1" } },
      { id: "acceptance", status: "pass", reason: null, evidence: { items: [{ id: "a1", status: "pass" }] } },
      { id: "openspec", status: "pass", reason: null, evidence: { output: "valid" } },
    ]);
    const result = completeTask(t.taskId, { gate });
    assert.equal(result.ok, true);
    assert.equal(result.verdict, "pass");
    // Should stay ready because not all checks pass
    assert.equal(result.target, "ready");

    const current = getTask(t.taskId);
    assert.equal(current.status, "ready", "pass verdict with failing checks should stay ready");

    // Should write gate_unknown event (since not all checks pass)
    const events = listTaskEvents(t.taskId);
    const gateEvent = events.find((e) => e.kind === "task.gate_unknown");
    assert.ok(gateEvent, "task.gate_unknown event should exist when not all checks pass");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 2.4: `done` must carry gate evidence, on BOTH lanes ─────────────────────
// The negative these pin: a `{verdict:"pass"}` with no checks (or three of
// four) used to reach `done` through completeTask (empty Array.every === true)
// and through assertMergeAllowed (checks absent → no failing check). Both are
// claims that skipped the gate; both must be refused and named.

async function readyTask() {
  const w = wave();
  const t = task(w);
  offerTask(t.taskId);
  claimTask(t.taskId, { agent: "w1" });
  startTask(t.taskId, { agent: "w1" });
  settleTask(t.taskId, { agent: "w1", reason: "ok" });
  assert.equal(getTask(t.taskId).status, "ready");
  return t;
}

test("2.4: completeTask refuses a pass with NO checks (done path without gate evidence)", async () => {
  const dir = freshDb();
  try {
    const t = await readyTask();
    const result = completeTask(t.taskId, { gate: { verdict: "pass", checks: [] } });
    assert.equal(result.ok, false);
    assert.equal(result.code, "COMPLETE_TASK_EVIDENCE_INCOMPLETE");
    assert.deepEqual(result.missing, ["file-whitelist", "ci", "acceptance", "openspec"]);
    assert.equal(getTask(t.taskId).status, "ready", "no evidence must never write done");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.4: completeTask refuses a pass naming three of four checks", async () => {
  const dir = freshDb();
  try {
    const t = await readyTask();
    const gate = makeGate("pass").valueOf();
    gate.checks = gate.checks.filter((c) => c.id !== "ci");
    const result = completeTask(t.taskId, { gate });
    assert.equal(result.ok, false);
    assert.equal(result.code, "COMPLETE_TASK_EVIDENCE_INCOMPLETE");
    assert.deepEqual(result.missing, ["ci"]);
    assert.equal(getTask(t.taskId).status, "ready");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.4: assertMergeAllowed refuses a pass with no checks; accepts a complete one", async () => {
  const { assertMergeAllowed } = await import("../server/tide-gate.js");
  const bare = assertMergeAllowed({ gate: { verdict: "pass" }, runtimePreset: "conductor" });
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "MERGE_GATE_NOT_PASS");
  assert.deepEqual(bare.missing, ["file-whitelist", "ci", "acceptance", "openspec"]);

  const partial = assertMergeAllowed({
    gate: { verdict: "pass", checks: makeGate("pass").checks.slice(0, 3) },
    runtimePreset: "conductor",
  });
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.missing, ["openspec"]);

  const complete = assertMergeAllowed({ gate: makeGate("pass"), runtimePreset: "conductor" });
  assert.equal(complete.ok, true);
});
