// Execution lease durability (story us-wxr-lease-durability, wanxing-runtime).
// Run: node --test agent-runner/test/lease-durability.test.mjs
//
// Covers the two blueprint acceptance scenarios explicitly:
//   A1  a durable lease event file rebuilds the exact table after a runner
//       restart; redelivering the same lease_id+attempt does not execute twice
//       and returns the existing terminal state; the next attempt is rerun
//       (no checkpoint) or resume (previous attempt checkpointed)
//   A2  a2a metadata lease_id/attempt reaches ChildManager's lease path and a
//       repeated task_id+attempt runs once; a ChildManager with periodic
//       reclaim enabled expires a stale serving lease automatically (attempt+1)
//       without any manual reclaim call
// plus ChildManager persistence wiring across a manager restart.

import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createExecutionLeaseTable } from "../execution-lease.mjs";
import { ChildManager } from "../manager.js";
import { createAgentApp } from "../a2a.js";
import { createHarnessRegistry } from "../harness/registry.js";

const LOG = { log() {}, warn() {}, error() {} };

function managerConfig(dir, extra = {}) {
  return {
    residencyMetering: false,
    homeRoot: path.join(dir, "homes"),
    meterFile: path.join(dir, "meter.jsonl"),
    fleetRunnerId: "runner-dur",
    executionLeaseHeartbeatMs: 60_000,
    maxChildren: 4,
    turnTimeoutMs: 10_000,
    billingParkEnabled: false,
    ...extra,
  };
}

function seedEchoChild(manager, key, calls) {
  manager.children.set(key, {
    draining: false,
    pid: null,
    turn: async (sessionId, text) => {
      calls.push({ sessionId, text });
      return { text: `echo:${text}`, usage: null };
    },
    drainAndStop: async () => {},
    stop: async () => {},
  });
}

// ── A1: durable file → restart rebuild; duplicate returns terminal; next attempt rerun/resume ──

test("A1: durable lease event file rebuilds across runner restart; duplicate returns terminal state, new attempt is rerun/resume", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lease-durability-a1-"));
  const eventLogPath = path.join(dir, "execution-leases.jsonl");
  try {
    let now = 100_000;
    const opts = { runnerId: "runner-d", heartbeatTimeoutMs: 10_000, eventLogPath, now: () => now };
    const table = createExecutionLeaseTable(opts);

    // Full event stream: acquire + settle (completed) for lease-done.
    const done = await table.deliver({
      leaseId: "lease-done",
      attempt: 1,
      runnerId: "runner-d",
      at: now,
      run: async () => ({ text: "finished", n: 7 }),
    });
    assert.equal(done.ok, true);
    assert.equal(done.state, "completed");

    // One lease expires with no checkpoint → rerun; one checkpoints → resume.
    table.acquire({ leaseId: "lease-rerun", runnerId: "runner-d", at: now });
    table.acquire({ leaseId: "lease-resume", runnerId: "runner-d", at: now });
    assert.equal(table.checkpoint({ leaseId: "lease-resume", attempt: 1, checkpoint: { cursor: 42 }, at: now }).ok, true);

    now += 15_000;
    const reclaimed = table.reclaim({ runnerId: "runner-d", at: now });
    assert.equal(reclaimed.reclaimed.length, 2);
    assert.equal(table.get("lease-rerun").status, "expired");
    assert.equal(table.get("lease-rerun").attempt, 2);
    assert.equal(table.get("lease-resume").status, "expired");
    assert.equal(table.get("lease-resume").attempt, 2);

    assert.equal(existsSync(eventLogPath), true, "lease events are persisted to the configured file");
    const beforeRestartLines = readFileSync(eventLogPath, "utf8").trim().split("\n").filter(Boolean);
    assert.equal(beforeRestartLines.length, table.events().length);
    assert.ok(beforeRestartLines.length >= 7, `full event stream expected, got ${beforeRestartLines.length}`);

    // Simulated runner restart: a brand new table constructed from the SAME file.
    const restarted = createExecutionLeaseTable(opts);
    assert.equal(restarted.eventLogPath, eventLogPath);
    assert.deepEqual(restarted.export(), table.export(), "new table rebuilt from the file equals the pre-restart table");

    // Re-deliver the same lease_id+attempt: must not execute again, returns the recorded terminal state.
    let reruns = 0;
    const duplicate = await restarted.deliver({
      leaseId: "lease-done",
      attempt: 1,
      runnerId: "runner-d",
      at: now,
      run: async () => {
        reruns += 1;
        return { text: "must not run" };
      },
    });
    assert.equal(reruns, 0, "duplicate delivery after restart must not execute");
    assert.equal(duplicate.executed, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.state, "completed");
    assert.deepEqual(duplicate.result, { text: "finished", n: 7 });

    // Deliver the new attempt (attempt 2) after restart: rerun vs resume by checkpoint.
    const seen = {};
    const rerun = await restarted.deliver({
      leaseId: "lease-rerun",
      attempt: 2,
      runnerId: "runner-d",
      at: now,
      run: async (info) => {
        seen.rerun = info;
        return { text: "fresh start" };
      },
    });
    assert.equal(rerun.ok, true);
    assert.equal(rerun.mode, "rerun");
    assert.equal(rerun.state, "completed");
    assert.equal(seen.rerun.mode, "rerun");
    assert.equal(seen.rerun.resumeFrom, null);

    const resumed = await restarted.deliver({
      leaseId: "lease-resume",
      attempt: 2,
      runnerId: "runner-d",
      at: now,
      run: async (info) => {
        seen.resume = info;
        return { text: "continued" };
      },
    });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.mode, "resume");
    assert.equal(resumed.state, "completed");
    assert.equal(seen.resume.mode, "resume");
    assert.deepEqual(seen.resume.resumeFrom, { cursor: 42 }, "resume receives the checkpoint recorded before restart");

    // Events appended after restart continue the same seq and survive another restart.
    const afterRestart = readFileSync(eventLogPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.equal(afterRestart.length, restarted.events().length);
    assert.deepEqual(afterRestart.map((e) => e.seq), afterRestart.map((_, i) => i + 1), "seq stays monotonic across restarts");

    const restartedAgain = createExecutionLeaseTable(opts);
    assert.deepEqual(restartedAgain.export(), restarted.export());
    assert.equal(restartedAgain.get("lease-rerun").attempts[1].mode, "rerun");
    assert.equal(restartedAgain.get("lease-resume").attempts[1].mode, "resume");

    // A torn trailing line (crash mid-append) is ignored on reload, not fatal.
    appendFileSync(eventLogPath, "{\"seq\":999,\"type\":\"lease.settled\"", "utf8");
    const afterTornTail = createExecutionLeaseTable(opts);
    assert.deepEqual(afterTornTail.export(), restartedAgain.export());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── A2: a2a metadata lease path + background reclaim loop ────────────────────

test("A2: a2a metadata lease_id/attempt dedupes repeated task_id+attempt and background reclaim expires stale lease automatically", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lease-durability-a2-"));
  let manager = null;
  let server = null;
  try {
    const eventLogPath = path.join(dir, "execution-leases.jsonl");
    manager = new ChildManager({
      config: managerConfig(dir, {
        executionLeaseHeartbeatMs: 80,
        executionLeaseReclaimMs: 20,
        executionLeaseLogPath: eventLogPath,
      }),
      registryClient: {},
      clientFactory: null,
      harnessRegistry: createHarnessRegistry({ acpCommands: {} }),
      log: LOG,
    });
    assert.ok(manager.executionLeaseReclaimTimer, "periodic reclaim is enabled by config.executionLeaseReclaimMs");
    const entry = { path: "/packs/p/analyst", metadata: { packId: "p", agentId: "analyst" } };
    const calls = [];
    seedEchoChild(manager, "packs-p-analyst", calls);

    const app = createAgentApp({
      entry,
      getEntry: () => entry,
      manager,
      config: {},
      log: LOG,
    });
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (id) => fetch(`${base}/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "message/send",
        params: {
          task_id: "task-a2a-lease-1",
          message: {
            role: "user",
            context_id: "ctx-a2a-lease",
            parts: [{ kind: "text", text: "hello" }],
            metadata: { lease_id: "lease-a2a-1", attempt: 1 },
          },
        },
      }),
    });

    const first = await post(1);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.error, undefined);
    assert.equal(firstBody.result.task_id, "task-a2a-lease-1");
    assert.equal(firstBody.result.parts[0].text, "echo:hello");
    assert.equal(calls.length, 1);
    const leaseAfterFirst = manager.executionLeases.get("lease-a2a-1");
    assert.equal(leaseAfterFirst.status, "completed");
    assert.equal(leaseAfterFirst.attempt, 1);
    assert.equal(leaseAfterFirst.attempts[0].result.text, "echo:hello");
    assert.equal(existsSync(eventLogPath), true, "a2a lease events are persisted by ChildManager");

    // Same task_id + attempt + lease metadata redelivered: no second execution, same terminal result.
    const second = await post(2);
    const secondBody = await second.json();
    assert.equal(secondBody.error, undefined);
    assert.equal(secondBody.result.parts[0].text, "echo:hello");
    assert.equal(calls.length, 1, "duplicate task_id+attempt must not execute twice");
    assert.equal(manager.executionLeases.get("lease-a2a-1").attempts.length, 1, "no duplicate attempt record");

    // A serving lease whose heartbeat stops past the timeout is expired by the
    // background loop alone — this test never calls reclaimExecutionLeases().
    const acquired = manager.executionLeases.acquire({ leaseId: "lease-stale-bg", runnerId: "runner-dur" });
    assert.equal(acquired.ok, true);
    assert.equal(acquired.lease.status, "serving");
    assert.equal(acquired.lease.attempt, 1);

    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline && manager.executionLeases.get("lease-stale-bg")?.status === "serving") {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const expired = manager.executionLeases.get("lease-stale-bg");
    assert.equal(expired.status, "expired", "background loop expires stale serving lease without manual trigger");
    assert.equal(expired.attempt, 2, "reclaim advances attempt to old+1");
    assert.ok(expired.expiredAt - expired.heartbeatAt > 80, "expired only after heartbeat age exceeds timeout");
    assert.ok(
      manager.executionLeases.events().some((e) => e.type === "lease.expired" && e.leaseId === "lease-stale-bg" && e.previousAttempt === 1 && e.attempt === 2),
      "background reclaim emits lease.expired into the durable event log",
    );
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (manager) await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── ChildManager persistence wiring ──────────────────────────────────────────

test("manager wiring: executionLeaseLogPath persists events and a restarted manager rebuilds the lease table", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lease-durability-mgr-"));
  const eventLogPath = path.join(dir, "execution-leases.jsonl");
  const entry = { path: "/packs/p/analyst", metadata: { packId: "p", agentId: "analyst" } };
  try {
    const makeManager = () => new ChildManager({
      config: managerConfig(dir, { executionLeaseLogPath: eventLogPath }),
      registryClient: {},
      clientFactory: null,
      harnessRegistry: createHarnessRegistry({ acpCommands: {} }),
      log: LOG,
    });

    const firstCalls = [];
    const manager1 = makeManager();
    seedEchoChild(manager1, "packs-p-analyst", firstCalls);
    const first = await manager1.turn(entry, "sess-durable", "hello", { leaseId: "lease-mgr-durable", attempt: 1 });
    assert.equal(first.text, "echo:hello");
    assert.equal(firstCalls.length, 1);
    assert.equal(manager1.executionLeases.get("lease-mgr-durable").status, "completed");
    assert.equal(existsSync(eventLogPath), true);

    // A restarted manager (new ChildManager, same lease log) rebuilds the table.
    const secondCalls = [];
    const manager2 = makeManager();
    seedEchoChild(manager2, "packs-p-analyst", secondCalls);
    assert.equal(manager2.executionLeases.get("lease-mgr-durable").status, "completed");
    const duplicate = await manager2.turn(entry, "sess-durable", "hello", { leaseId: "lease-mgr-durable", attempt: 1 });
    assert.equal(duplicate.text, "echo:hello", "restarted manager returns the recorded terminal result");
    assert.equal(secondCalls.length, 0, "restarted manager does not execute the duplicate lease attempt");
    await manager1.stopAll();
    await manager2.stopAll();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
