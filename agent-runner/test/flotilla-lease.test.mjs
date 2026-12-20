// lease binding: the four-state machine the spec names, plus the resume plan.
// Run: node --test agent-runner/test/flotilla-lease.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createLeaseBinding, leaseFactsFromTask, resumePlanFor } from "../flotilla/lease-binding.mjs";
import { LEASE_EVENT_TO_STATE } from "../flotilla/index.mjs";
import { createMemoryStore, createSqliteStore } from "../flotilla/store.mjs";

const ADDR = "platform|cell:0123456789abcdef|wave:alpha|task#1";
const KEY = { tenantId: "tenant-a", cellId: "0123456789abcdef", taskAddress: ADDR };

function fresh({ now = 1_000 } = {}) {
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a", log: { warn() {} } });
  return { store, lease, setNow: (v) => { now = v; }, get now() { return now; } };
}

test("the declared event→state map is the whole vocabulary", () => {
  assert.deepEqual(LEASE_EVENT_TO_STATE, {
    bound: "active",
    heartbeat: "active",
    expired: "interrupted",
    taken_over: "resumed",
    closed: "closed",
  });
});

test("four-state flow: bind → heartbeat → expire → takeover → close", async () => {
  const { lease, store, setNow } = fresh();
  const bound = await lease.bindSessionToLease(KEY, {
    leaseId: "lease-1",
    leaseVersion: 1,
    record: { acpSessionId: "acp-1", acpxRecordId: "rec-1", eventLogPointer: "events/1.jsonl", cwd: "/work/task-1" },
  });
  assert.equal(bound.ok, true);
  assert.equal(bound.record.status, "active");
  assert.equal(bound.record.acpSessionId, "acp-1");
  assert.equal(bound.resumePlan.resume, true);

  setNow(2_000);
  const beat = await lease.heartbeat(KEY, { leaseId: "lease-1", leaseVersion: 1 });
  assert.equal(beat.ok, true);
  assert.equal(beat.record.heartbeatTs, 2_000);

  setNow(3_000);
  const expired = await lease.onLeaseExpired(KEY, { leaseId: "lease-1" });
  assert.equal(expired.ok, true);
  assert.equal(expired.record.status, "interrupted");
  assert.equal(expired.record.acpSessionId, "acp-1", "an interrupted session keeps its acp id for the takeover");
  assert.equal(expired.record.eventLogPointer, "events/1.jsonl");
  assert.equal(expired.resumePlan.resume, true);

  setNow(4_000);
  const taken = await lease.onLeaseTakenOver(KEY, { leaseId: "lease-2", leaseVersion: 2, host: "host-b" });
  assert.equal(taken.ok, true);
  assert.equal(taken.record.status, "resumed");
  assert.equal(taken.record.host, "host-b");
  assert.equal(taken.record.leaseVersion, 2);
  assert.deepEqual(taken.resumePlan.acpSessionId, "acp-1");
  assert.equal(taken.resumePlan.sessionId, bound.record.flotillaSessionId);

  const closed = await lease.onLeaseClosed(KEY, { reason: "turn_merged", leaseId: "lease-2" });
  assert.equal(closed.ok, true);
  assert.equal(closed.record.status, "closed");
  assert.equal(closed.record.closeReason, "turn_merged");
  assert.equal((await store.getSession(KEY)).status, "closed");
});

test("a late heartbeat from the old host is refused after takeover", async () => {
  const { lease } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1 });
  await lease.onLeaseTakenOver(KEY, { leaseId: "lease-2", leaseVersion: 5 });

  // host-a comes back with version 4 (its own last known version).
  const late = await lease.heartbeat(KEY, { leaseId: "lease-1", leaseVersion: 4 });
  assert.equal(late.ok, false);
  assert.equal(late.code, "not_holder", "the lease id is checked before the version, and it is not the holder");
  assert.equal(late.holder, "lease-2");

  // Even if it forged the new lease id, the version fence refuses it.
  const forged = await lease.heartbeat(KEY, { leaseId: "lease-2", leaseVersion: 4 });
  assert.equal(forged.ok, false);
  assert.equal(forged.code, "stale_owner");
  assert.equal(forged.current.leaseVersion, 5);
});

test("renewing at the next version passes; the record keeps the newest version", async () => {
  const { lease, store } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 5 });
  const renewed = await lease.heartbeat(KEY, { leaseId: "lease-1", leaseVersion: 6 });
  assert.equal(renewed.ok, true);
  assert.equal((await store.getSession(KEY)).leaseVersion, 6);
});

test("a restarted worker re-binding its OWN lease resumes instead of colliding", async () => {
  const { lease, setNow } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-9", leaseVersion: 3, record: { acpSessionId: "acp-9" } });
  await lease.onLeaseExpired(KEY, { leaseId: "lease-9" });
  setNow(9_000);
  const again = await lease.bindSessionToLease(KEY, { leaseId: "lease-9", leaseVersion: 3 });
  assert.equal(again.ok, true);
  assert.equal(again.reused, true);
  assert.equal(again.resumed, true);
  assert.equal(again.record.status, "active", "the same holder revives its own interrupted session");
  assert.equal(again.resumePlan.acpSessionId, "acp-9");
});

test("a different holder at the SAME version is a stale-owner conflict, not a silent replace", async () => {
  const { lease } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 2 });
  const other = await lease.bindSessionToLease(KEY, { leaseId: "lease-2", leaseVersion: 2 });
  assert.equal(other.ok, false);
  assert.equal(other.code, "stale_owner");
});

test("heartbeat on a missing record answers not_found instead of creating one", async () => {
  const { lease, store } = fresh();
  const res = await lease.heartbeat(KEY, { leaseId: "lease-1", leaseVersion: 1 });
  assert.equal(res.ok, false);
  assert.equal(res.code, "not_found");
  assert.equal(await store.getSession(KEY), null);
});

test("reapStale interrupts an active record whose heartbeat went quiet", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-1" } });

  now = 10_000;
  const inside = await lease.reapStale(KEY, { staleMs: 60_000 });
  assert.equal(inside.record.status, "active");

  now = 200_000;
  const reaped = await lease.reapStale(KEY, { staleMs: 60_000 });
  assert.equal(reaped.record.status, "interrupted");
  assert.equal(reaped.record.acpSessionId, "acp-1");

  const terminal = await lease.onLeaseClosed(KEY, { reason: "merged" });
  assert.equal(terminal.record.status, "closed");
  const closedAgain = await lease.onLeaseClosed(KEY, { reason: "merged" });
  assert.equal(closedAgain.unchanged, true, "closing twice is idempotent");
});

test("reapStale uses claimHeartbeatAt when provided (authoritative clock)", async () => {
  let now = 1_000;
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-1" } });

  // Session heartbeat is old (would be stale), but claim heartbeat is recent
  now = 200_000;
  const sessionHeartbeatOld = await lease.reapStale(KEY, { staleMs: 60_000 });
  assert.equal(sessionHeartbeatOld.record.status, "interrupted", "falls back to session heartbeatTs when claimHeartbeatAt not provided");

  // Reset: re-bind to get active status again
  now = 201_000;
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-1" } });

  // Now provide claimHeartbeatAt that is RECENT (claim heartbeat leads)
  // Session heartbeatTs will be 201_000 (from bind), but we pass claimHeartbeatAt = 250_000
  const withClaimHeartbeat = await lease.reapStale(KEY, { staleMs: 60_000, claimHeartbeatAt: 250_000 });
  assert.equal(withClaimHeartbeat.record.status, "active", "uses claimHeartbeatAt which is recent, so not stale");
  assert.equal(withClaimHeartbeat.unchanged, true, "record unchanged when claim heartbeat is fresh");
});

test("bind on closed record returns session_closed (same version re-bind)", async () => {
  const { lease, store, setNow } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-1" } });
  await lease.onLeaseClosed(KEY, { reason: "turn_merged", leaseId: "lease-1" });
  setNow(5_000);
  const sameVersion = await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1 });
  assert.equal(sameVersion.ok, false);
  assert.equal(sameVersion.code, "session_closed");
  assert.equal(sameVersion.closeReason, "turn_merged");
  assert.equal(sameVersion.record.status, "closed", "closed record unchanged");
  assert.equal((await store.getSession(KEY)).status, "closed", "store still closed");
});

test("bind on closed record with higher version (takeover) returns session_closed", async () => {
  const { lease, store, setNow } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-1" } });
  await lease.onLeaseClosed(KEY, { reason: "turn_merged", leaseId: "lease-1" });
  setNow(5_000);
  const takeover = await lease.bindSessionToLease(KEY, { leaseId: "lease-2", leaseVersion: 5, record: { acpSessionId: "acp-2" } });
  assert.equal(takeover.ok, false);
  assert.equal(takeover.code, "session_closed");
  assert.equal(takeover.record.status, "closed", "closed record not resurrected to resumed");
  assert.equal((await store.getSession(KEY)).status, "closed", "store still closed");
});

test("bind on closed record with reopen:true resumes the session", async () => {
  const { lease, store, setNow } = fresh();
  await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-1" } });
  await lease.onLeaseClosed(KEY, { reason: "turn_merged", leaseId: "lease-1" });
  setNow(5_000);
  const reopened = await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, reopen: true });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.record.status, "active", "reopen revives to active");
  assert.equal(reopened.resumed, false, "reopen is not a takeover resume");
  assert.equal((await store.getSession(KEY)).status, "active", "store now active");
});

test("resumePlan refuses to claim a resume when no agent session id exists", () => {
  const none = resumePlanFor({ flotillaSessionId: "fl-1", acpSessionId: null, status: "interrupted" });
  assert.equal(none.resume, false);
  assert.equal(none.reason, "no_acp_session_id");
  assert.equal(resumePlanFor(null).reason, "no_session_record");
});

test("the sqlite backend drives the same state machine (real file, real SQL)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-lease-"));
  const store = createSqliteStore({ file: join(dir, "flotilla.db"), now: () => 1_000 });
  const lease = createLeaseBinding(store, { now: () => 1_000, host: "host-a" });
  const bound = await lease.bindSessionToLease(KEY, { leaseId: "lease-1", leaseVersion: 1, record: { acpSessionId: "acp-sql" } });
  assert.equal(bound.ok, true);
  const taken = await lease.onLeaseTakenOver(KEY, { leaseId: "lease-2", leaseVersion: 2, host: "host-b" });
  assert.equal(taken.record.status, "resumed");
  assert.equal(taken.resumePlan.acpSessionId, "acp-sql");
  const stale = await lease.heartbeat(KEY, { leaseId: "lease-1", leaseVersion: 1 });
  assert.equal(stale.code, "not_holder");
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("leaseFactsFromTask reads the claim row without inventing a version", () => {
  assert.deepEqual(leaseFactsFromTask({ claimId: 12, attempt: 4 }), { leaseId: "12", leaseVersion: 4, claimHeartbeatAt: null });
  assert.deepEqual(leaseFactsFromTask({ claim: { claimId: 7, attempt: 2 } }), { leaseId: "7", leaseVersion: 2, claimHeartbeatAt: null });
  assert.deepEqual(leaseFactsFromTask({}), { leaseId: null, leaseVersion: 0, claimHeartbeatAt: null });
  // The claim's heartbeat is carried, never fabricated (task 14.5).
  assert.deepEqual(
    leaseFactsFromTask({ claimId: 12, attempt: 4, claim: { heartbeat_at: 1_750 } }),
    { leaseId: "12", leaseVersion: 4, claimHeartbeatAt: 1_750 },
  );
  // The REAL task shape: lib/wave-ledger.js rowToTask() puts the claim's
  // heartbeat at `heartbeatAt` on the task itself, not under `claim`.
  assert.deepEqual(
    leaseFactsFromTask({ claimId: 12, attempt: 4, heartbeatAt: 1_900 }),
    { leaseId: "12", leaseVersion: 4, claimHeartbeatAt: 1_900 },
  );
});

test("closed + higher-version takeover refuses (4th path: takeover must not resurrect)", async () => {
  const now = Date.now();
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a", log: { warn() {} } });
  await lease.bindSessionToLease(KEY, { leaseId: "L1", leaseVersion: 1, record: { taskId: "t1" } });
  await lease.onLeaseClosed(KEY, { leaseId: "L1", reason: "merged" });
  const out = await lease.onLeaseTakenOver(KEY, { leaseId: "L2", leaseVersion: 9 });
  assert.equal(out.unchanged, true);
  assert.equal(out.code, "session_closed");
  const rec = await store.getSession(KEY);
  assert.equal(rec.status, "closed", "a takeover must not change the terminal state");
});

test("closed + late heartbeat refuses (5th path: heartbeat must not resurrect)", async () => {
  const now = Date.now();
  const store = createMemoryStore({ now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a", log: { warn() {} } });
  await lease.bindSessionToLease(KEY, { leaseId: "L1", leaseVersion: 1, record: { taskId: "t1" } });
  await lease.onLeaseClosed(KEY, { leaseId: "L1", reason: "merged" });
  const out = await lease.heartbeat(KEY, { leaseId: "L1", leaseVersion: 2 });
  assert.equal(out.unchanged, true);
  assert.equal(out.code, "session_closed");
  const rec = await store.getSession(KEY);
  assert.equal(rec.status, "closed");
});

test("reopen writes a durable audit event through the injected sink", async () => {
  const now = Date.now();
  const store = createMemoryStore({ now: () => now });
  const warnings = [];
  const seen = [];
  const lease = createLeaseBinding(store, {
    now: () => now, host: "host-a",
    log: { warn: (m) => warnings.push(String(m)) },
    onEvent: (kind, payload) => seen.push({ kind, payload }),
  });
  await lease.bindSessionToLease(KEY, { leaseId: "L1", leaseVersion: 1, record: { taskId: "t1" } });
  await lease.onLeaseClosed(KEY, { leaseId: "L1", reason: "merged" });
  const out = await lease.bindSessionToLease(KEY, { leaseId: "L2", leaseVersion: 7, reopen: true });
  assert.equal(out.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, "flotilla.session_reopened");
  assert.equal(seen[0].payload.closeReason, "merged");
  assert.ok(warnings.some((w) => w.includes("session_reopened")), "the injected log saw the reopen too");
});
