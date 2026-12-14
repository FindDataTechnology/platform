#!/usr/bin/env node
// ── Queue watchdog tests (fix-cell-turn-throughput 2.1 - 2.3) ────────────────
//
// The serial chain (`executionQueue.then(...)`) means one turn that never
// settles stops every queued execution behind it. Live 2026-11-08: a turn sat
// in `running` 3.5 minutes with 24 tasks queued and nothing moved, because
// `finishExecution` can only be called by the turn itself.
//
// The watchdog lives OUTSIDE the turn so a turn wedged in an `await` cannot
// defeat it. These tests pin: expiry settles the task and advances the queue;
// an in-budget turn is untouched; the env escape hatch disables it.
//
//   node --test scripts/test-queue-watchdog.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// Isolate task storage: TASK_STORAGE_DIR is frozen at module load from
// CRON_STORAGE_PATH, so the env must be set AFTER the static imports above
// but BEFORE the dynamic engine import below — otherwise the suite reads
// (and rewrites!) the developer machine's real cron store.
process.env.CRON_STORAGE_PATH = fs.mkdtempSync(path.join(os.tmpdir(), "queue-test-"));
const engine = await import(path.join(here, "../task-engine.js"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot(runTurn) {
  await engine.initTaskEngine({
    broadcast: () => {},
    runTurn,
    isBusy: () => false,
    resolveTurnBudget: () => 50, // tiny budget so grace math stays in ms scale
  });
}

function addTask(id) {
  engine.insertTask({ id, name: id, prompt: "p", trigger: "manual", targetType: "persona" });
  return id;
}

async function waitFor(predicate, { timeoutMs = 4000, stepMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(stepMs);
  }
  return false;
}

test("a turn that never settles is settled by the watchdog and the queue advances", async () => {
  const started = [];
  await boot((task) => {
    started.push(task.id);
    if (task.id === "wedge") return new Promise(() => {}); // never settles
    return Promise.resolve({ ok: true, text: "done" });
  });

  process.env.QUEUE_WATCHDOG_MS = "120";
  try {
    addTask("wedge");
    addTask("behind");
    engine.enqueueExecution("wedge");
    engine.enqueueExecution("behind");

    const advanced = await waitFor(() => started.includes("behind"));
    assert.equal(advanced, true, "the task behind the wedged turn must start");

    const wedge = engine.getRecord("wedge");
    assert.notEqual(wedge.state, "running", "the wedged turn must leave running");
    assert.match(wedge.error ?? "", /queue watchdog/, "the cause must name the watchdog");
  } finally {
    delete process.env.QUEUE_WATCHDOG_MS;
  }
});

test("a turn that settles inside its budget is not touched", async () => {
  await boot(() => Promise.resolve({ ok: true, text: "ok" }));
  process.env.QUEUE_WATCHDOG_MS = "5000";
  try {
    addTask("quick");
    engine.enqueueExecution("quick");
    const done = await waitFor(() => engine.getRecord("quick").state === "done");
    assert.equal(done, true);
    assert.equal(engine.getRecord("quick").error, null, "no watchdog error on a clean turn");
  } finally {
    delete process.env.QUEUE_WATCHDOG_MS;
  }
});

test("QUEUE_WATCHDOG_MS=0 disables the watchdog", async () => {
  await boot(() => new Promise(() => {}));
  process.env.QUEUE_WATCHDOG_MS = "0";
  try {
    addTask("forever");
    engine.enqueueExecution("forever");
    await sleep(300);
    assert.equal(engine.getRecord("forever").state, "running", "disabled means no forced settle");
  } finally {
    delete process.env.QUEUE_WATCHDOG_MS;
  }
});

// fix-task-watchdog-double-finish. The watchdog settles the record and the
// queue moves on, but the wedged turn keeps its own promise. When it finally
// returns, its finishExecution used to run again: a second history row, a state
// flip from failed back to done, and the finish subscribers twice.
test("a late turn does not settle the watchdog's execution twice", async () => {
  let resolveLate;
  let finishHookCalls = 0;
  await engine.initTaskEngine({
    broadcast: () => {},
    runTurn: (task) => (task.id === "late" ? new Promise((resolve) => { resolveLate = resolve; }) : Promise.resolve({ ok: true })),
    isBusy: () => false,
    resolveTurnBudget: () => 50,
    onFinished: () => { finishHookCalls += 1; },
  });

  process.env.QUEUE_WATCHDOG_MS = "100";
  try {
    addTask("late");
    engine.enqueueExecution("late");

    const settled = await waitFor(() => engine.getRecord("late").state === "failed");
    assert.equal(settled, true, "the watchdog settles the wedged turn");
    const watchdog = engine.getRecord("late");
    const historyAfterWatchdog = watchdog.history.length;
    const hookCallsAfterWatchdog = finishHookCalls;
    assert.equal(hookCallsAfterWatchdog, 1, "the finish hook ran once for the watchdog settlement");

    // The zombie turn finally comes back — its own settlement must be ignored.
    resolveLate({ ok: true, text: "late but done" });
    await sleep(150);

    const after = engine.getRecord("late");
    assert.equal(after.state, "failed", "a late settlement must not flip the state to done");
    assert.equal(after.history.length, historyAfterWatchdog, "no second history row");
    assert.equal(finishHookCalls, hookCallsAfterWatchdog, "finish subscribers did not run a second time");
  } finally {
    delete process.env.QUEUE_WATCHDOG_MS;
  }
});

test("the queue watchdog aborts the wedged turn, not just settles the record", async () => {
  const aborted = [];
  await engine.initTaskEngine({
    broadcast: () => {},
    runTurn: () => new Promise(() => {}),
    isBusy: () => false,
    resolveTurnBudget: () => 50,
    abortTurn: (id, reason) => { aborted.push({ id, reason }); },
  });

  process.env.QUEUE_WATCHDOG_MS = "80";
  try {
    addTask("wedged");
    engine.enqueueExecution("wedged");
    const settled = await waitFor(() => engine.getRecord("wedged").state === "failed");
    assert.equal(settled, true);
    assert.equal(aborted.length, 1, "the watchdog must abort the turn exactly once");
    assert.equal(aborted[0].id, "wedged", "aborted by task id, so the right round stops");
    assert.match(aborted[0].reason, /queue watchdog/);
  } finally {
    delete process.env.QUEUE_WATCHDOG_MS;
  }
});
