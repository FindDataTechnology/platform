// flotilla lease events: the bus bridge drives the four-state machine, once.
// Run: node --test agent-runner/test/flotilla-lease-events.test.mjs
//
// The fake bus is a real EventEmitter — the listener's subscribe() contract is
// the thing under test, not a mock of it. Every transition lands through the
// SAME createLeaseBinding used by the pool (task 3.1), so this file proves the
// wiring; the state rules themselves stay covered by flotilla-lease.test.mjs.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { createLeaseBinding } from "../flotilla/lease-binding.mjs";
import {
  LEASE_EVENT_KINDS,
  createLeaseEventListener,
  leaseEventKindOf,
  sessionKeyOfEvent,
  taskAddressOfEvent,
} from "../flotilla/lease-events.mjs";
import { createMemoryStore, flotillaSessionIdFor } from "../flotilla/store.mjs";

const ADDR = "platform|cell:0123456789abcdef|wave:events|task#1";
const KEY = { tenantId: "tenant-ev", cellId: "0123456789abcdef", taskAddress: ADDR };

test("the lease event vocabulary is the declared five, aliases included", () => {
  assert.deepEqual(LEASE_EVENT_KINDS, ["bound", "heartbeat", "expired", "taken_over", "closed"]);
  assert.equal(leaseEventKindOf({ kind: "lease.expired" }), "expired");
  assert.equal(leaseEventKindOf({ kind: "expired" }), "expired");
  assert.equal(leaseEventKindOf({ kind: "claim.expired" }), "expired");
  assert.equal(leaseEventKindOf({ type: "fleet_claim", kind: "lease.taken_over" }), "taken_over");
  assert.equal(leaseEventKindOf({ type: "lease.closed" }), "closed");
  assert.equal(leaseEventKindOf({ kind: "task.claimed" }), "bound");
  assert.equal(leaseEventKindOf({ kind: "lease.unknown" }), null);
  assert.equal(leaseEventKindOf({ type: "fleet_claim" }), null);
});

test("an event resolves the same (tenant, cell, address) the worker pool opened", () => {
  assert.equal(taskAddressOfEvent({ turn_ref: ADDR }), ADDR);
  assert.equal(
    taskAddressOfEvent({ driver: "platform", source: "cell:0123456789abcdef", run_id: "wave:events", turn_id: "task#1" }),
    ADDR,
  );

  const fromRef = sessionKeyOfEvent({ turn_ref: ADDR, tenant_id: "tenant-x", cell_id: "c1" });
  assert.equal(fromRef.ok, true);
  assert.deepEqual(fromRef.key, { tenantId: "tenant-x", cellId: "c1", taskAddress: ADDR });

  // The turn-claim store's shape: source is the carrier, tenant defaults to it
  // (one cell per customer), and the cell is the hex inside `cell:<hex>`.
  const fromStore = sessionKeyOfEvent({ turn_ref: ADDR, source: "cell:0123456789abcdef" });
  assert.equal(fromStore.ok, true);
  assert.equal(fromStore.key.tenantId, "cell:0123456789abcdef");
  assert.equal(fromStore.key.cellId, "0123456789abcdef");

  const noAddress = sessionKeyOfEvent({ source: "cell:0123456789abcdef" });
  assert.equal(noAddress.ok, false);
  assert.equal(noAddress.code, "no_task_address");
});

test("fake bus: bound → heartbeat → expired → takeover → closed, one store write each", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  const listener = createLeaseEventListener({ lease, tenantId: KEY.tenantId, cellId: KEY.cellId });
  const bus = new EventEmitter();
  const unsubscribe = listener.subscribe(bus);

  bus.emit("lease.bound", {
    turn_ref: ADDR,
    claimId: "lease-1",
    attempt: 1,
    record: { acpSessionId: "acp-ev", eventLogPointer: "flotilla-events/ev.jsonl" },
  });
  await listener.drain();
  let record = await store.getSession(KEY);
  assert.equal(record.status, "active");
  assert.equal(record.acpSessionId, "acp-ev");
  assert.equal(record.flotillaSessionId, flotillaSessionIdFor(KEY));

  now = 2_000;
  bus.emit("lease.heartbeat", { turn_ref: ADDR, claimId: "lease-1", leaseVersion: 1 });
  await listener.drain();
  record = await store.getSession(KEY);
  assert.equal(record.heartbeatTs, 2_000);
  assert.equal(record.status, "active");

  now = 3_000;
  bus.emit("lease.expired", { turn_ref: ADDR, claimId: "lease-1", attempt: 1 });
  await listener.drain();
  record = await store.getSession(KEY);
  assert.equal(record.status, "interrupted");
  assert.equal(record.acpSessionId, "acp-ev", "expiry must keep the resume facts");

  now = 4_000;
  bus.emit("lease.taken_over", { turn_ref: ADDR, claimId: "lease-2", attempt: 2, host: "host-b" });
  await listener.drain();
  record = await store.getSession(KEY);
  assert.equal(record.status, "resumed");
  assert.equal(record.host, "host-b");
  assert.equal(record.leaseVersion, 2);
  assert.equal(record.acpSessionId, "acp-ev");

  now = 5_000;
  bus.emit("lease.closed", { turn_ref: ADDR, claimId: "lease-2", reason: "turn_merged" });
  await listener.drain();
  record = await store.getSession(KEY);
  assert.equal(record.status, "closed");
  assert.equal(record.closeReason, "turn_merged");

  // Detach is real: a later expiry must not resurrect a closed session.
  unsubscribe();
  bus.emit("lease.expired", { turn_ref: ADDR, claimId: "lease-2", attempt: 2 });
  await listener.drain();
  assert.equal((await store.getSession(KEY)).status, "closed");
});

test("a claim heartbeat event projects task_claims.heartbeat_at, one clock two readers (14.5)", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  const listener = createLeaseEventListener({ lease, tenantId: KEY.tenantId, cellId: KEY.cellId });

  await listener.handle({ kind: "lease.bound", turn_ref: ADDR, claimId: "lease-1", attempt: 1 });

  // The claim row owns the heartbeat clock: when the event carries its value,
  // the session stores THAT, not this process's observation time.
  const beat = await listener.handle({
    kind: "lease.heartbeat",
    turn_ref: ADDR,
    claimId: "lease-1",
    attempt: 1,
    heartbeat_at: 1_750,
  });
  assert.equal(beat.ok, true);
  assert.equal((await store.getSession(KEY)).heartbeatTs, 1_750, "session heartbeat is the claim's heartbeat");

  // No claim heartbeat → observation time is the honest fallback, not a
  // fabricated projection.
  now = 2_000;
  await listener.handle({ kind: "lease.heartbeat", turn_ref: ADDR, claimId: "lease-1", attempt: 1 });
  assert.equal((await store.getSession(KEY)).heartbeatTs, 2_000);
});

test("after takeover the old owner's events are refused by the existing fence", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  const listener = createLeaseEventListener({ lease, tenantId: KEY.tenantId, cellId: KEY.cellId });

  await listener.handle({ kind: "lease.bound", turn_ref: ADDR, claimId: "lease-1", attempt: 1 });
  now = 2_000;
  const taken = await listener.handle({ kind: "lease.taken_over", turn_ref: ADDR, claimId: "lease-2", attempt: 2, host: "host-b" });
  assert.equal(taken.ok, true);
  assert.equal(taken.event, "taken_over");

  const late = await listener.handle({ kind: "lease.heartbeat", turn_ref: ADDR, claimId: "lease-1", leaseVersion: 1 });
  assert.equal(late.ok, false);
  assert.equal(late.code, "not_holder");

  const forged = await listener.handle({ kind: "lease.heartbeat", turn_ref: ADDR, claimId: "lease-2", leaseVersion: 1 });
  assert.equal(forged.ok, false);
  assert.equal(forged.code, "stale_owner");
  assert.equal(forged.current.leaseVersion, 2);

  const record = await store.getSession(KEY);
  assert.equal(record.host, "host-b");
  assert.equal(record.leaseVersion, 2);
});

test("asEmit() accepts the turn-claim store's own event shape", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  const listener = createLeaseEventListener({ lease });
  const emit = listener.asEmit();

  const bound = await emit({
    kind: "lease.bound",
    turn_ref: ADDR,
    source: "cell:0123456789abcdef",
    run_id: "wave:events",
    turn_id: "task#1",
    claim_id: 7,
    attempt: 1,
  });
  assert.equal(bound.ok, true);
  const derived = { tenantId: "cell:0123456789abcdef", cellId: "0123456789abcdef", taskAddress: ADDR };
  assert.equal((await store.getSession(derived)).status, "active");

  now = 2_000;
  const expired = await emit({
    kind: "lease.expired",
    turn_ref: ADDR,
    source: "cell:0123456789abcdef",
    last_heartbeat_at: 1_000,
  });
  assert.equal(expired.ok, true);
  assert.equal(expired.event, "expired");
  assert.equal((await store.getSession(derived)).status, "interrupted");
});

test("unknown events and missing addresses are structured refusals, not writes", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  const listener = createLeaseEventListener({ lease, tenantId: KEY.tenantId, cellId: KEY.cellId });

  const unknown = await listener.handle({ kind: "lease.paused", turn_ref: ADDR });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "unsupported_lease_event");
  assert.equal(unknown.skipped, true);

  const noAddress = await listener.handle({ kind: "lease.expired", source: "cell:0123456789abcdef" });
  assert.equal(noAddress.ok, false);
  assert.equal(noAddress.code, "no_task_address");

  assert.deepEqual(await store.listSessions(KEY.tenantId), [], "neither refusal may write a session");
});

test("a throwing lease method is reported through onError and never rejects the bus", async () => {
  const seen = [];
  const broken = {
    onLeaseExpired: async () => { throw new Error("boom"); },
    onLeaseTakenOver: async () => ({}),
    onLeaseClosed: async () => ({}),
  };
  const listener = createLeaseEventListener({
    lease: broken,
    tenantId: KEY.tenantId,
    cellId: KEY.cellId,
    onError: (error, event) => seen.push([error.message, event.kind]),
  });
  const result = await listener.fire({ kind: "lease.expired", turn_ref: ADDR });
  assert.equal(result.ok, false);
  assert.equal(result.code, "lease_event_failed");
  assert.deepEqual(seen, [["boom", "lease.expired"]]);
});
