// Supervisor escalation → blocked settle (agent-session-supervisor 5.5)
// Run: node --test server/tide-dispatch-supervisor.test.js
//
// Kept OUT of tide-dispatch.test.js: that suite boots real ACP subprocesses and
// runs long; these two cases are pure ledger+runner logic and belong in a fast
// isolated file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureWaveLedgerDb, createWave, getTask, offerTask, listTaskEvents } from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { registerTideCard, dispatchTask } from "./tide-dispatch.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sup-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}
function wave(n = 1) {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-sup-${n}-${Date.now()}` });
}
function card(w, i = 0, overrides = {}) {
  return buildTideTaskCard({
    taskId: overrides.taskId ?? `task-${i}`,
    title: `切片 ${i}`,
    prompt: `实现切片 ${i}`,
    waveId: w.waveId,
    changeId: "agent-session-supervisor",
    repo: "/Users/chengsishi/finddata/paas-tide",
    baseSha: "3ea3e6f6e",
    branch: "integrate/tide",
    fileWhitelist: ["lib/wave-ledger.js"],
    acceptance: [{ id: "ok", kind: "file-contains", target: "lib/wave-ledger.js", expect: "export" }],
    deadlineSeconds: 1800,
    ...overrides,
  });
}
function fakeRunner(onRun = null) {
  const calls = [];
  return {
    name: "fake",
    calls,
    async runTask(task, { attempt, cwd, prompt }) {
      calls.push({ taskId: task.taskId, attempt, cwd, prompt });
      if (onRun) return onRun(task, { attempt, cwd, prompt });
      return { text: `done:${task.taskId}#${attempt}`, usage: { totalTokens: 1 } };
    },
  };
}

// ── 5.5 supervisor escalation settles blocked, never done/failed ─────────────

test("⑤ TURN_ESCALATED → status blocked, task.recovery event, not a failure", async () => {
  freshDb();
  const w = wave(4);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  const runner = fakeRunner(async () => {
    throw Object.assign(new Error("turn escalated after 3 attempt(s)"), {
      code: "TURN_ESCALATED",
      recovery: { tier: "escalated", attempts: 3, outcomes: [{ tier: "direct", outcome: "stalled_no_pulse" }], skipped: [{ tier: "resume", reason: "no_resume" }] },
    });
  });
  const r = await dispatchTask({ taskId: "task-0", agent: "w1", runner });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "blocked");
  assert.equal(r.stage, "supervisor_escalated");
  const t = getTask("task-0");
  assert.equal(t.status, "blocked", "escalated worker lands blocked — not done, not failed");
  assert.notEqual(t.status, "done");
  assert.equal(t.evidenceRef.supervisor.tier, "escalated");
  const rec = listTaskEvents("task-0").find((e) => e.kind === "task.recovery");
  assert.ok(rec, "task.recovery event recorded");
  assert.deepEqual(rec.detail.skipped, [{ tier: "resume", reason: "no_resume" }]);
});

test("⑤ external cancel still lands cancelled (recovery does not swallow it)", async () => {
  freshDb();
  const w = wave(4);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  const runner = fakeRunner(async () => ({ text: "x", stopReason: "cancelled", cancelled: true }));
  const r = await dispatchTask({ taskId: "task-0", agent: "w1", runner });
  assert.equal(r.reason, "cancelled");
  assert.notEqual(getTask("task-0").status, "blocked");
});
