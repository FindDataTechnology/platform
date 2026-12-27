// Node lease reclaimer tests (us-mm-lease-reclaim).
//
// Pins the two blueprint scenarios on a REAL task ledger (sqlite) and a REAL
// shared work node registry (work-store):
//   A1 given a node whose heartbeat lapsed past its lease while its card is
//      still `running`, the reclaimer scan moves the card to `offered`, records
//      `node_lease_expired`, and the recovered original machine cannot deliver
//      a second time (late settle/heartbeat refused; re-dispatch is a new,
//      fenced attempt);
//   A2 given a node heartbeating normally and a card continuously producing
//      task_events, the scan keeps the card `running` — the negative case is a
//      fixed-time reaper killing a long-running verification card.
//
// Run: node --test lib/node-lease-reclaim.test.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  NODE_LEASE_MS,
  assignTask,
  claimTask,
  configureWaveLedgerDb,
  createTask,
  createWave,
  getActiveTaskClaim,
  getTask,
  heartbeatTask,
  listTaskEvents,
  offerTask,
  planNodeLeaseReclaim,
  reclaimNodeLeases,
  recordTaskEvent,
  settleTask,
  startTask,
} from "./wave-ledger.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const T0 = Date.parse("2026-12-27T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const dirs = [];

test.after(() => {
  for (const dir of dirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

function freshLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-node-lease-"));
  dirs.push(dir);
  const file = path.join(dir, "fleets.db");
  configureWaveLedgerDb(file, { explicit: true });
  const wave = createWave({ capacity: 3, customId: `wave-lease-${Date.now()}-${Math.random().toString(16).slice(2, 6)}` });
  return { dir, file, wave };
}

function newCard(w, taskId) {
  return createTask({
    taskId,
    waveId: w.waveId,
    changeId: "us-mm-lease-reclaim",
    repo: "/Users/chengsishi/finddata/paas-tide",
    baseSha: "2d51be5fe8",
    branch: "integrate/tide",
    fileWhitelist: ["lib/wave-ledger.js"],
    acceptance: ["long verification card stays running while alive"],
    card: { schema: "run-card/1" },
  });
}

function registry() {
  const store = createWorkStore({ backend: "memory" });
  const xinru2 = createWorkEngine({
    store,
    space: "tide",
    node: "xinru2-win",
    capabilities: ["windows", "doubao-cdp"],
    harness: "doubao-cdp",
  });
  const chengsi = createWorkEngine({
    store,
    space: "tide",
    node: "win-chengsi",
    capabilities: ["windows", "marvis-cdp"],
    harness: "marvis-cdp",
  });
  return { store, xinru2, chengsi };
}

// ── pure planner ────────────────────────────────────────────────────────────

test("pure: reclaim only when node heartbeat, claim beat and task_events are all expired", () => {
  const baseNode = { nodeId: "dead-node", heartbeatAt: T0, staleAfterMs: 1_000 };
  const task = { taskId: "t1", status: "running", attempt: 1, leaseOwner: "dead-node", heartbeatAt: T0, leaseExpiresAt: T0 + 1_000 };
  const claim = { claimId: 7, taskId: "t1", attempt: 1, agent: "dead-node", status: "active", heartbeatAt: T0, leaseExpiresAt: T0 + 1_000 };
  const now = T0 + 1_001;

  // All three signals lapsed → reclaim.
  const dead = planNodeLeaseReclaim({ tasks: [task], claims: [claim], nodes: [baseNode], lastEventAt: { t1: T0 }, now });
  assert.equal(dead.reclaim.length, 1);
  assert.deepEqual(
    {
      taskId: dead.reclaim[0].taskId,
      nodeId: dead.reclaim[0].nodeId,
      claimId: dead.reclaim[0].claimId,
      attempt: dead.reclaim[0].attempt,
      from: dead.reclaim[0].from,
      to: dead.reclaim[0].to,
      reason: dead.reclaim[0].reason,
      leaseMs: dead.reclaim[0].leaseMs,
      heartbeatAt: dead.reclaim[0].heartbeatAt,
      heartbeatAgeMs: dead.reclaim[0].heartbeatAgeMs,
    },
    {
      taskId: "t1",
      nodeId: "dead-node",
      claimId: 7,
      attempt: 1,
      from: "running",
      to: "offered",
      reason: "node_lease_expired",
      leaseMs: 1_000,
      heartbeatAt: T0,
      heartbeatAgeMs: 1_001,
    },
  );
  assert.equal(dead.keep.length, 0);

  // Online node heartbeat → keep (an online machine is never touched).
  const online = planNodeLeaseReclaim({
    tasks: [task],
    claims: [claim],
    nodes: [{ ...baseNode, heartbeatAt: now - 500 }],
    lastEventAt: { t1: T0 },
    now,
  });
  assert.equal(online.reclaim.length, 0);
  assert.equal(online.keep[0].reason, "node_heartbeat_ok");

  // Node stale but the claim heartbeat is still fresh → keep (executor alive).
  const claimAlive = planNodeLeaseReclaim({
    tasks: [task],
    claims: [{ ...claim, heartbeatAt: now - 10, leaseExpiresAt: now + 500 }],
    nodes: [baseNode],
    lastEventAt: { t1: T0 },
    now,
  });
  assert.equal(claimAlive.reclaim.length, 0);
  assert.equal(claimAlive.keep[0].reason, "claim_heartbeat_ok");

  // Node stale, claim stale, but the card keeps producing task_events → keep.
  const eventsAlive = planNodeLeaseReclaim({
    tasks: [task],
    claims: [claim],
    nodes: [baseNode],
    lastEventAt: { t1: now - 10 },
    now,
  });
  assert.equal(eventsAlive.reclaim.length, 0);
  assert.equal(eventsAlive.keep[0].reason, "task_events_active");

  // Negative: elapsed running time alone never reclaims. The card started 10h
  // ago (far past every lease) yet its heartbeats and events are fresh.
  const longRunning = planNodeLeaseReclaim({
    tasks: [{ ...task, createdAt: T0 - 10 * HOUR }],
    claims: [{ ...claim, startedAt: T0 - 10 * HOUR, heartbeatAt: now - 5, leaseExpiresAt: now + 500 }],
    nodes: [{ ...baseNode, heartbeatAt: now - 5 }],
    lastEventAt: { t1: now - 5 },
    now,
  });
  assert.equal(longRunning.reclaim.length, 0, "a long-running alive card must not be killed by a fixed time");
  assert.equal(longRunning.keep[0].reason, "node_heartbeat_ok");

  // Registry is authoritative: a local/unregistered agent is never reclaimed.
  const local = planNodeLeaseReclaim({
    tasks: [{ ...task, leaseOwner: "local-worker" }],
    claims: [{ ...claim, agent: "local-worker" }],
    nodes: [baseNode],
    lastEventAt: { t1: T0 },
    now,
  });
  assert.equal(local.reclaim.length, 0);
  assert.equal(local.keep[0].reason, "node_not_registered");

  // No registry supplied: the claim lease is the node heartbeat.
  const noRegistry = planNodeLeaseReclaim({ tasks: [task], claims: [claim], nodes: null, lastEventAt: { t1: T0 }, now });
  assert.equal(noRegistry.reclaim.length, 1);
  const noRegistryAlive = planNodeLeaseReclaim({
    tasks: [task],
    claims: [claim],
    nodes: null,
    lastEventAt: { t1: now - 10 },
    now,
  });
  assert.equal(noRegistryAlive.reclaim.length, 0);
  assert.equal(noRegistryAlive.keep[0].reason, "task_events_active");

  // No heartbeat data at all is not proof of death.
  const unknown = planNodeLeaseReclaim({
    tasks: [task],
    claims: [{ claimId: 7, taskId: "t1", attempt: 1, agent: "dead-node", status: "active" }],
    nodes: null,
    lastEventAt: {},
    now,
  });
  assert.equal(unknown.reclaim.length, 0);
  assert.ok(NODE_LEASE_MS > 0);
});

// ── A1: ledger reclaim with real work node registry ─────────────────────────

test("A1: dead node's running card → offered + node_lease_expired; online node's card untouched", () => {
  const { file, wave } = freshLedger();
  const reg = registry();
  reg.xinru2.heartbeat(T0);
  const now = T0 + 180_001; // > 3 × 60s node stale window (real registry)
  reg.chengsi.heartbeat(now - 30_000); // online at scan time

  const deadId = "card-dead-node";
  newCard(wave, deadId);
  offerTask(deadId, { now: T0 });
  const deadClaim = claimTask(deadId, { agent: "xinru2-win", now: T0 });
  assert.equal(deadClaim.ok, true);
  startTask(deadId, { agent: "xinru2-win", now: T0 });

  const liveId = "card-live-node";
  newCard(wave, liveId);
  offerTask(liveId, { now: now - 60_000 });
  const liveClaim = claimTask(liveId, { agent: "win-chengsi", now: now - 60_000 });
  assert.equal(liveClaim.ok, true);
  startTask(liveId, { agent: "win-chengsi", now: now - 59_000 });

  const nodes = reg.xinru2.nodes({ now });
  assert.deepEqual(
    nodes.map((n) => [n.nodeId, n.status]).sort(),
    [["win-chengsi", "online"], ["xinru2-win", "stale"]],
    "the shared work registry says xinru2-win is stale and win-chengsi online",
  );

  const scan = reclaimNodeLeases({ now, nodes });
  assert.equal(scan.ok, true);
  assert.equal(scan.scanned, 2);
  assert.equal(scan.count, 1);
  assert.deepEqual(
    scan.reclaimed.map((r) => [r.taskId, r.nodeId, r.attempt, r.from, r.to, r.reason]),
    [[deadId, "xinru2-win", 1, "running", "offered", "node_lease_expired"]],
  );
  assert.deepEqual(scan.kept.map((k) => [k.taskId, k.nodeId, k.reason]), [[liveId, "win-chengsi", "node_heartbeat_ok"]]);

  // Card is back in the offered pool, unassigned, ready for re-dispatch.
  const deadTask = getTask(deadId);
  assert.equal(deadTask.status, "offered");
  assert.equal(deadTask.leaseOwner, null);
  assert.equal(deadTask.leaseExpiresAt, null);
  assert.equal(deadTask.heartbeatAt, null);
  assert.equal(deadTask.assignTo, null);
  assert.equal(getActiveTaskClaim(deadId), null, "the old claim is closed");

  // Claim row carries the named close reason.
  const raw = new Database(file, { readonly: true });
  const claimRow = raw.prepare("SELECT * FROM task_claims WHERE task_id = ? ORDER BY id DESC LIMIT 1").get(deadId);
  raw.close();
  assert.equal(claimRow.status, "closed");
  assert.equal(claimRow.close_reason, "node_lease_expired");
  assert.equal(claimRow.closed_at, now);

  // Exactly one event named node_lease_expired with the node evidence.
  const expiredEvents = listTaskEvents(deadId, { kinds: ["node_lease_expired"] });
  assert.equal(expiredEvents.length, 1);
  assert.equal(expiredEvents[0].detail.nodeId, "xinru2-win");
  assert.equal(expiredEvents[0].detail.heartbeatAt, T0);
  assert.equal(expiredEvents[0].detail.leaseMs, 180_000);
  assert.equal(expiredEvents[0].detail.claimId, deadClaim.claim.claimId);
  const transition = listTaskEvents(deadId).filter((e) => e.kind === "task.transition").pop();
  assert.deepEqual(
    { from: transition.detail.from, to: transition.detail.to, reason: transition.detail.reason },
    { from: "running", to: "offered", reason: "node_lease_expired" },
  );

  // The online card is untouched: still running, no reclaim event.
  assert.equal(getTask(liveId).status, "running");
  assert.equal(listTaskEvents(liveId, { kinds: ["node_lease_expired"] }).length, 0);

  // Idempotent: a second scan records nothing new.
  const again = reclaimNodeLeases({ now: now + 1_000, nodes: reg.xinru2.nodes({ now: now + 1_000 }) });
  assert.equal(again.count, 0);
  assert.equal(listTaskEvents(deadId, { kinds: ["node_lease_expired"] }).length, 1);
});

test("A1: recovered original machine cannot deliver twice — late writes refused, re-dispatch is a new attempt", () => {
  const { wave } = freshLedger();
  const reg = registry();
  reg.xinru2.heartbeat(T0);
  const now = T0 + 180_001;

  const taskId = "card-fence";
  newCard(wave, taskId);
  offerTask(taskId, { now: T0 });
  const first = claimTask(taskId, { agent: "xinru2-win", now: T0 });
  assert.equal(first.ok, true);
  assert.equal(first.claim.attempt, 1);
  startTask(taskId, { agent: "xinru2-win", now: T0 });

  assert.equal(reclaimNodeLeases({ now, nodes: reg.xinru2.nodes({ now }) }).count, 1);

  // Machine recovers: its late settle / heartbeat lose against the closed claim.
  const lateSettle = settleTask(taskId, { agent: "xinru2-win", reason: "ok", evidenceRef: { late: true }, now: now + 1_000 });
  assert.equal(lateSettle.ok, false);
  assert.equal(lateSettle.code, "claim_not_active");
  const lateBeat = heartbeatTask(taskId, { agent: "xinru2-win", now: now + 1_000 });
  assert.equal(lateBeat.ok, false);
  assert.equal(lateBeat.code, "not_active");
  assert.equal(getTask(taskId).status, "offered");
  assert.equal(listTaskEvents(taskId, { kinds: ["node_lease_expired"] }).length, 1);

  // Re-dispatch to another live node is a fresh attempt (attempt 2).
  const assigned = assignTask(taskId, { agent: "win-chengsi", reason: "node_lease_reclaimed", now: now + 2_000 });
  assert.equal(assigned.ok, true);
  const second = claimTask(taskId, { agent: "win-chengsi", now: now + 2_000 });
  assert.equal(second.ok, true);
  assert.equal(second.claim.attempt, 2, "re-dispatch advances the attempt counter");
  startTask(taskId, { agent: "win-chengsi", now: now + 2_000 });

  // Original machine comes back and tries again: not the holder any more.
  const staleSettle = settleTask(taskId, { agent: "xinru2-win", reason: "ok", now: now + 3_000 });
  assert.equal(staleSettle.ok, false);
  assert.equal(staleSettle.code, "not_holder");
  assert.equal(staleSettle.holder, "win-chengsi");
  const staleBeat = heartbeatTask(taskId, { agent: "xinru2-win", now: now + 3_000 });
  assert.equal(staleBeat.ok, false);
  assert.equal(staleBeat.code, "not_holder");
  assert.equal(getTask(taskId).status, "running");

  // The live node's settlement is the only one accepted.
  const settled = settleTask(taskId, { agent: "win-chengsi", reason: "ok", evidenceRef: { by: "win-chengsi" }, now: now + 4_000 });
  assert.equal(settled.ok, true);
  assert.equal(getTask(taskId).status, "ready");
  assert.equal(listTaskEvents(taskId, { kinds: ["task.claimed"] }).length, 2, "one claim per attempt, no duplicate delivery");
  assert.equal(listTaskEvents(taskId, { kinds: ["node_lease_expired"] }).length, 1);
});

// ── A2: long-running card stays alive while heartbeat + task_events flow ─────

test("A2: heartbeat normal + continuous task_events keeps long-running verification card running (no fixed-time kill)", () => {
  const { wave } = freshLedger();
  const reg = registry();
  reg.xinru2.heartbeat(T0);
  const now = T0 + 2 * HOUR;

  const verifyId = "card-long-verify";
  newCard(wave, verifyId);
  offerTask(verifyId, { now: T0 });
  const claimed = claimTask(verifyId, { agent: "xinru2-win", now: T0 });
  assert.equal(claimed.ok, true);
  startTask(verifyId, { agent: "xinru2-win", now: T0 });

  // Two hours of real execution: the node beats, the claim beats, and the card
  // keeps producing task_events (a long verification turn).
  let steps = 0;
  for (let ts = T0 + MIN; ts <= now - MIN; ts += MIN) {
    reg.xinru2.heartbeat(ts);
    const beat = heartbeatTask(verifyId, { agent: "xinru2-win", now: ts });
    assert.equal(beat.ok, true);
    recordTaskEvent(verifyId, "task.convergence", { attempt: 1, detail: { round: steps + 1 }, now: ts });
    steps += 1;
  }
  assert.equal(steps, 119);
  const claim = getActiveTaskClaim(verifyId);
  assert.equal(claim.startedAt, T0);
  assert.ok(now - claim.startedAt === 2 * HOUR, "the card has been running for 2h — far past every lease");
  assert.equal(reg.xinru2.nodes({ now })[0].status, "online");

  const scan = reclaimNodeLeases({ now, nodes: reg.xinru2.nodes({ now }) });
  assert.equal(scan.count, 0, "a live, event-producing card is never reclaimed by fixed time");
  assert.equal(getTask(verifyId).status, "running");
  assert.equal(listTaskEvents(verifyId, { kinds: ["node_lease_expired"] }).length, 0);
  const kept = scan.kept.find((k) => k.taskId === verifyId);
  assert.equal(kept.reason, "node_heartbeat_ok");

  // Liveness signal 3 alone also protects the card: even with the claim's own
  // heartbeat lapsed, fresh task_events keep it running.
  const eventsOnlyId = "card-events-only";
  newCard(wave, eventsOnlyId);
  offerTask(eventsOnlyId, { now: T0 });
  claimTask(eventsOnlyId, { agent: "xinru2-win", now: T0 });
  startTask(eventsOnlyId, { agent: "xinru2-win", now: T0 });
  recordTaskEvent(eventsOnlyId, "task.gate", { attempt: 1, detail: { check: "acceptance" }, now: now - 5_000 });
  const noRegistry = reclaimNodeLeases({ now, nodes: null });
  assert.equal(noRegistry.count, 0);
  assert.equal(
    noRegistry.kept.find((k) => k.taskId === eventsOnlyId).reason,
    "task_events_active",
    "fresh task_events alone keep a card alive even when the claim lease lapsed",
  );
  assert.equal(
    noRegistry.kept.find((k) => k.taskId === verifyId).reason,
    "claim_heartbeat_ok",
  );
  // With the node registry supplied, the fresh node heartbeat protects it too.
  const withRegistry = reclaimNodeLeases({ now, nodes: reg.xinru2.nodes({ now }) });
  assert.equal(withRegistry.count, 0);
  assert.equal(getTask(eventsOnlyId).status, "running");
});