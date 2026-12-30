// Execution lease semantics (story us-wxr-lease-semantics, wanxing-runtime).
// Run: node --test agent-runner/test/execution-lease.test.mjs
//
// Covers the three blueprint acceptance scenarios explicitly:
//   A1  serving lease whose heartbeat stopped → reclaim expires it and
//       attempt+1; other leases on the same runner are untouched
//   A2  duplicate delivery of lease_id+attempt → no second execution, returns
//       the existing terminal state
//   A3  rebuilding the lease table from the event stream is idempotent and
//       matches the online table (no duplicate / missing)
// plus the rerun-vs-resume distinction and the ChildManager wiring.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  EXECUTION_LEASE_EVENT_TYPES,
  EXECUTION_LEASE_MODES,
  EXECUTION_LEASE_STATUSES,
  createExecutionLeaseTable,
  rebuildLeaseTable,
} from "../execution-lease.mjs";
import { ChildManager } from "../manager.js";
import { createHarnessRegistry } from "../harness/registry.js";

const LOG = { log() {}, warn() {}, error() {} };

test("vocabulary: statuses, terminal outcomes and modes are the declared closed sets", () => {
  assert.deepEqual(EXECUTION_LEASE_STATUSES, ["serving", "expired", "completed", "failed", "cancelled"]);
  assert.deepEqual(EXECUTION_LEASE_MODES, ["initial", "rerun", "resume"]);
  assert.deepEqual(EXECUTION_LEASE_EVENT_TYPES, [
    "lease.acquired",
    "lease.heartbeat",
    "lease.expired",
    "lease.attempt_started",
    "lease.checkpoint",
    "lease.settled",
  ]);
});

// ── A1: heartbeat timeout → expired + attempt+1, other leases untouched ─────

test("A1: serving lease whose heartbeat stopped is reclaimed to expired + attempt+1; other leases untouched", () => {
  let now = 1_000_000;
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 30_000, now: () => now });

  // lease-stale sits on runner-a and its heartbeat stops at t0.
  const stale = table.acquire({ leaseId: "lease-stale", runnerId: "runner-a", at: 1_000_000 });
  assert.equal(stale.ok, true);
  assert.equal(stale.lease.status, "serving");
  assert.equal(stale.lease.attempt, 1);
  // lease-fresh is on the same runner and keeps beating.
  table.acquire({ leaseId: "lease-fresh", runnerId: "runner-a", at: 1_000_000 });
  // lease-other is stale too, but lives on another runner.
  table.acquire({ leaseId: "lease-other", runnerId: "runner-b", at: 1_000_000 });

  now = 1_010_000;
  const beat = table.heartbeat({ leaseId: "lease-fresh", attempt: 1, at: now });
  assert.equal(beat.ok, true);
  assert.equal(beat.lease.heartbeatAt, 1_010_000);
  assert.equal(beat.lease.expiresAt, 1_040_000);

  // Exactly at the timeout boundary is NOT "超过" the timeout.
  now = 1_030_000;
  const atBoundary = table.reclaim({ runnerId: "runner-a", at: now });
  assert.deepEqual(atBoundary.reclaimed, [], "age == timeoutMs is not past the timeout");
  assert.equal(table.get("lease-stale").status, "serving");

  // One ms past the timeout: lease-stale expires and attempt+1; fresh & other runner untouched.
  now = 1_030_001;
  const res = table.reclaim({ runnerId: "runner-a", at: now });
  assert.equal(res.ok, true);
  assert.deepEqual(
    res.reclaimed.map((r) => ({ leaseId: r.leaseId, previousAttempt: r.previousAttempt, attempt: r.attempt })),
    [{ leaseId: "lease-stale", previousAttempt: 1, attempt: 2 }],
  );

  const expired = table.get("lease-stale");
  assert.equal(expired.status, "expired");
  assert.equal(expired.attempt, 2, "reclaim sets attempt+1");
  assert.equal(expired.expiredAt, 1_030_001);
  assert.equal(expired.attempts[0].state, "expired");

  const fresh = table.get("lease-fresh");
  assert.equal(fresh.status, "serving", "another lease on the same runner was not touched");
  assert.equal(fresh.attempt, 1);
  assert.equal(fresh.heartbeatAt, 1_010_000);

  const other = table.get("lease-other");
  assert.equal(other.status, "serving", "a stale lease on ANOTHER runner is not touched by a runner-scoped reclaim");
  assert.equal(other.attempt, 1);

  // Reclaim is idempotent: a second run does not increment again.
  const again = table.reclaim({ runnerId: "runner-a", at: 1_030_002 });
  assert.deepEqual(again.reclaimed, [], "an expired lease is no longer serving and is never double-incremented");
  assert.equal(table.get("lease-stale").attempt, 2);

  // A late heartbeat from the dead holder is refused: the attempt moved on.
  const late = table.heartbeat({ leaseId: "lease-stale", attempt: 1, at: 1_030_002 });
  assert.equal(late.ok, false);
  assert.equal(late.code, "lease_expired");
});

test("A1: a heartbeat before the timeout keeps the lease serving across reclaim", () => {
  let now = 5_000;
  const table = createExecutionLeaseTable({ runnerId: "r1", heartbeatTimeoutMs: 10_000, now: () => now });
  table.acquire({ leaseId: "lease-beat", at: 5_000 });
  now = 12_000;
  assert.equal(table.heartbeat({ leaseId: "lease-beat", at: now }).ok, true);
  now = 20_000;
  assert.deepEqual(table.reclaim({ at: now }).reclaimed, [], "only 8s since the last heartbeat");
  assert.equal(table.get("lease-beat").status, "serving");
  now = 22_001;
  const out = table.reclaim({ at: now });
  assert.equal(out.reclaimed.length, 1);
  assert.equal(table.get("lease-beat").status, "expired");
  assert.equal(table.get("lease-beat").attempt, 2);
});

// ── A2: duplicate lease_id+attempt delivery → no second execution ───────────

test("A2: repeated delivery of the same lease_id+attempt does not execute twice and returns the terminal state", async () => {
  let now = 10_000;
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 30_000, now: () => now });
  const runs = [];
  const first = await table.deliver({
    leaseId: "lease-dup",
    attempt: 1,
    runnerId: "runner-a",
    at: now,
    run: async () => {
      runs.push("first");
      now = 10_500;
      return { text: "answer", tokens: 7 };
    },
  });
  assert.equal(first.ok, true);
  assert.equal(first.executed, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.state, "completed");
  assert.deepEqual(first.result, { text: "answer", tokens: 7 });
  assert.equal(table.get("lease-dup").status, "completed");
  assert.equal(table.get("lease-dup").attempt, 1);

  // Second delivery of the SAME lease_id+attempt: must not run again.
  const second = await table.deliver({
    leaseId: "lease-dup",
    attempt: 1,
    runnerId: "runner-a",
    at: now,
    run: async () => {
      runs.push("second");
      return { text: "must not run" };
    },
  });
  assert.deepEqual(runs, ["first"], "the run callback is invoked exactly once");
  assert.equal(second.duplicate, true);
  assert.equal(second.executed, false);
  assert.equal(second.state, "completed");
  assert.deepEqual(second.result, { text: "answer", tokens: 7 }, "returns the existing terminal state");
  assert.equal(table.get("lease-dup").attempts.length, 1, "no duplicate attempt record");
});

test("A2: concurrent duplicate delivery awaits the first run instead of starting a second", async () => {
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 30_000, now: () => 1_000 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let runs = 0;
  const run = async () => {
    runs += 1;
    await gate;
    return { text: "once" };
  };
  const p1 = table.deliver({ leaseId: "lease-race", attempt: 1, run });
  const p2 = table.deliver({ leaseId: "lease-race", attempt: 1, run });
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(runs, 1, "two concurrent deliveries share one execution");
  const executed = [r1, r2].filter((r) => r.executed);
  const duplicates = [r1, r2].filter((r) => r.duplicate);
  assert.equal(executed.length, 1);
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].state, "completed");
  assert.deepEqual(duplicates[0].result, { text: "once" });
});

test("A2: a failed run's terminal state is also returned on redelivery — never retried silently", async () => {
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 30_000, now: () => 1_000 });
  let runs = 0;
  const first = await table.deliver({
    leaseId: "lease-fail",
    attempt: 1,
    run: async () => {
      runs += 1;
      throw new Error("boom");
    },
  });
  assert.equal(first.state, "failed");
  assert.equal(first.error, "boom");
  assert.equal(table.get("lease-fail").status, "failed");
  const second = await table.deliver({
    leaseId: "lease-fail",
    attempt: 1,
    run: async () => {
      runs += 1;
      return { text: "retry" };
    },
  });
  assert.equal(runs, 1, "a duplicate delivery never re-runs a failed attempt");
  assert.equal(second.duplicate, true);
  assert.equal(second.executed, false);
  assert.equal(second.state, "failed");
  assert.equal(second.error, "boom");
});

test("A2: redelivering the expired attempt after reclaim returns expired without a second execution", async () => {
  let now = 1_000;
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 10_000, now: () => now });
  // A run that never settles within the heartbeat window (the killed-process shape).
  let finishRun;
  const zombie = table.deliver({
    leaseId: "lease-killed",
    attempt: 1,
    run: () => new Promise((resolve) => {
      finishRun = resolve;
    }),
  });
  now = 12_000;
  const reclaimed = table.reclaim({ at: now });
  assert.equal(reclaimed.reclaimed.length, 1);
  assert.equal(table.get("lease-killed").status, "expired");
  assert.equal(table.get("lease-killed").attempt, 2);

  let reran = 0;
  const oldAttempt = await table.deliver({
    leaseId: "lease-killed",
    attempt: 1,
    run: async () => {
      reran += 1;
      return { text: "should not run" };
    },
  });
  assert.equal(reran, 0, "the expired attempt is not executed again");
  assert.equal(oldAttempt.ok, false);
  assert.equal(oldAttempt.code, "lease_expired");
  assert.equal(oldAttempt.state, "expired");
  assert.equal(oldAttempt.duplicate, true);

  // The zombie's late result is fenced: settle is refused, the expired state stands.
  finishRun({ text: "too late" });
  const zombieOutcome = await zombie;
  assert.equal(zombieOutcome.state, "stale");
  assert.equal(zombieOutcome.code, "lease_expired");
  assert.equal(table.get("lease-killed").status, "expired");
  assert.equal(table.get("lease-killed").attempt, 2);
});

// ── rerun vs resume ─────────────────────────────────────────────────────────

test("rerun vs resume: attempt+1 after reclaim is a rerun unless the previous attempt checkpointed", async () => {
  let now = 20_000;
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 10_000, now: () => now });

  // Lease 1: expires with NO checkpoint → rerun.
  table.acquire({ leaseId: "lease-rerun", at: now });
  // Lease 2: records a checkpoint while serving, then expires → resume.
  table.acquire({ leaseId: "lease-resume", at: now });
  const cp = table.checkpoint({ leaseId: "lease-resume", attempt: 1, checkpoint: { cursor: 42 }, at: now });
  assert.equal(cp.ok, true);

  now = 35_000;
  const reclaimed = table.reclaim({ at: now });
  assert.equal(reclaimed.reclaimed.length, 2);

  const seen = {};
  const rerun = await table.deliver({
    leaseId: "lease-rerun",
    attempt: 2,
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

  const resumed = await table.deliver({
    leaseId: "lease-resume",
    attempt: 2,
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
  assert.deepEqual(seen.resume.resumeFrom, { cursor: 42 }, "resume receives the previous attempt's checkpoint");
  assert.equal(table.get("lease-resume").mode, "resume");
  assert.equal(table.get("lease-rerun").mode, "rerun");

  // Attempt records preserve the distinction across attempts.
  const lease = table.get("lease-resume");
  assert.deepEqual(
    lease.attempts.map((a) => ({ attempt: a.attempt, mode: a.mode, state: a.state })),
    [
      { attempt: 1, mode: "initial", state: "expired" },
      { attempt: 2, mode: "resume", state: "completed" },
    ],
  );
});

// ── A3: event-sourced rebuild is idempotent and equals the online table ─────

test("A3: rebuilding from the full event stream equals the online table, idempotently and without duplicates", async () => {
  let now = 100_000;
  const table = createExecutionLeaseTable({ runnerId: "runner-a", heartbeatTimeoutMs: 10_000, now: () => now });

  // Lease 1: acquire → heartbeat → deliver completed.
  table.acquire({ leaseId: "lease-a", runnerId: "runner-a", at: now });
  now += 4_000;
  table.heartbeat({ leaseId: "lease-a", attempt: 1, at: now });
  now += 1_000;
  await table.deliver({
    leaseId: "lease-a",
    attempt: 1,
    runnerId: "runner-a",
    at: now,
    run: async () => ({ text: "a-done", n: 1 }),
  });

  // Lease 2: acquire → checkpoint → heartbeat → stale → reclaim → rerun fails → attempt 3 cancelled.
  now = 200_000;
  table.acquire({ leaseId: "lease-b", runnerId: "runner-a", at: now });
  table.checkpoint({ leaseId: "lease-b", attempt: 1, checkpoint: { cursor: 3 }, at: now });
  now += 2_000;
  table.heartbeat({ leaseId: "lease-b", attempt: 1, at: now });
  now += 20_000;
  const rec = table.reclaim({ runnerId: "runner-a", at: now });
  assert.equal(rec.reclaimed.length, 1);
  await table.deliver({
    leaseId: "lease-b",
    attempt: 2,
    runnerId: "runner-a",
    at: now,
    run: async () => {
      throw new Error("attempt-2 failed");
    },
  });
  // Lease 2 is failed (terminal) — settle state is in the table.
  assert.equal(table.get("lease-b").status, "failed");
  assert.equal(table.get("lease-b").mode, "resume");

  // Lease 3: on runner-b, serving with a stale heartbeat but never reclaimed.
  now += 1_000;
  table.acquire({ leaseId: "lease-c", runnerId: "runner-b", at: now });
  now += 5_000;
  table.heartbeat({ leaseId: "lease-c", attempt: 1, at: now });

  // Lease 4: acquire on runner-c → stale → reclaim → rerun cancelled by caller.
  now = 300_000;
  table.acquire({ leaseId: "lease-d", runnerId: "runner-c", at: now });
  now += 15_000;
  table.reclaim({ runnerId: "runner-c", at: now });
  await table.deliver({
    leaseId: "lease-d",
    attempt: 2,
    runnerId: "runner-c",
    at: now,
    run: async () => ({ cancelled: true }),
  });
  assert.equal(table.get("lease-d").status, "cancelled");

  const events = table.events();
  const live = table.export();
  assert.equal(live.leases.length, 4);
  assert.ok(events.length >= 10, `expected a rich event stream, got ${events.length}`);

  // 1. rebuild from scratch equals the online table (terminal states included).
  const rebuilt = rebuildLeaseTable(events);
  assert.deepEqual(rebuilt, live, "rebuilt table must equal the online table");

  // 2. rebuilding the same stream again is idempotent.
  assert.deepEqual(rebuildLeaseTable(events), rebuilt);

  // 3. duplicate events (same seq) and out-of-order delivery are idempotent:
  //    the rebuilt table is unchanged and has no duplicate/missing lease or attempt.
  const duplicated = [...events, ...events.slice(0, 5), ...events.slice(2, 4)];
  assert.deepEqual(rebuildLeaseTable(duplicated), live, "duplicate events must not duplicate state");
  assert.deepEqual(rebuildLeaseTable([...events].reverse()), live, "events are replayed in seq order");

  const leaseIds = rebuilt.leases.map((l) => l.leaseId);
  assert.deepEqual(leaseIds, ["lease-a", "lease-b", "lease-c", "lease-d"], "no duplicate or missing lease rows");
  assert.deepEqual(
    rebuilt.leases.map((l) => ({ leaseId: l.leaseId, status: l.status, attempt: l.attempt })),
    [
      { leaseId: "lease-a", status: "completed", attempt: 1 },
      { leaseId: "lease-b", status: "failed", attempt: 2 },
      { leaseId: "lease-c", status: "serving", attempt: 1 },
      { leaseId: "lease-d", status: "cancelled", attempt: 2 },
    ],
  );
  for (const lease of rebuilt.leases) {
    const attempts = lease.attempts.map((a) => a.attempt);
    assert.deepEqual(attempts, [...new Set(attempts)].sort((x, y) => x - y), `${lease.leaseId} attempts are unique and ordered`);
  }
  assert.deepEqual(
    rebuilt.leases.find((l) => l.leaseId === "lease-a").attempts[0].result,
    { text: "a-done", n: 1 },
    "terminal result survives replay",
  );
  assert.equal(rebuilt.leases.find((l) => l.leaseId === "lease-b").attempts[0].checkpoint?.cursor, 3);

  // 4. replaying the event log onto the table from scratch is also idempotent.
  const replayedOnce = table.replay(events);
  const replayedTwice = table.replay(events);
  assert.deepEqual(replayedOnce, live);
  assert.deepEqual(replayedTwice, live);
});

// ── ChildManager wiring ─────────────────────────────────────────────────────

test("manager wiring: leased turn dedupes duplicate lease_id+attempt and settles the lease", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "execution-lease-mgr-"));
  try {
    const manager = new ChildManager({
      config: {
        residencyMetering: false,
        homeRoot: path.join(dir, "homes"),
        meterFile: path.join(dir, "meter.jsonl"),
        fleetRunnerId: "runner-mgr",
        executionLeaseHeartbeatMs: 60_000,
        maxChildren: 4,
        turnTimeoutMs: 10_000,
        billingParkEnabled: false,
      },
      registryClient: {},
      clientFactory: null,
      harnessRegistry: createHarnessRegistry({ acpCommands: {} }),
      log: LOG,
    });
    const entry = { path: "/packs/p/analyst", metadata: { packId: "p", agentId: "analyst" } };
    const calls = [];
    manager.children.set("packs-p-analyst", {
      draining: false,
      pid: null,
      turn: async (sessionId, text) => {
        calls.push({ sessionId, text });
        return { text: `echo:${text}`, usage: null };
      },
    });

    const first = await manager.turn(entry, "sess-1", "hello", { leaseId: "lease-turn-1", attempt: 1 });
    assert.equal(first.text, "echo:hello");
    assert.equal(calls.length, 1);
    const lease = manager.executionLeases.get("lease-turn-1");
    assert.equal(lease.status, "completed");
    assert.equal(lease.attempt, 1);
    assert.equal(lease.runnerId, "runner-mgr");
    assert.equal(lease.attempts[0].result.text, "echo:hello");

    const second = await manager.turn(entry, "sess-1", "hello", { leaseId: "lease-turn-1", attempt: 1 });
    assert.equal(calls.length, 1, "duplicate delivery must not run a second turn");
    assert.equal(second.text, "echo:hello", "returns the existing terminal result");

    // Reclaim wiring is runner-scoped and turns a stale serving lease into expired + attempt+1.
    manager.executionLeases.acquire({ leaseId: "lease-turn-stale", at: 1_000 });
    const rec = manager.reclaimExecutionLeases({ at: 1_000 + 60_001 });
    assert.equal(rec.reclaimed.length, 1);
    assert.equal(rec.reclaimed[0].leaseId, "lease-turn-stale");
    assert.equal(manager.executionLeases.get("lease-turn-stale").status, "expired");
    assert.equal(manager.executionLeases.get("lease-turn-stale").attempt, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});