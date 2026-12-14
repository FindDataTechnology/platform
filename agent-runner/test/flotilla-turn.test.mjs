// flotilla orchestration: the worker-pool seam (begin/settle), identity from
// the task address, resume across a restart, and the fail-open env wiring.
// Run: node --test agent-runner/test/flotilla-turn.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  createClaimSessionObserver,
  createFlotilla,
  createTurnSessionBinder,
  defaultTurnSessionBinder,
  eventLogPointerFor,
  flotillaConfigFromEnv,
  flotillaEvidence,
  openFlotillaStore,
  resetFlotillaStore,
  resolveTaskAddress,
  sessionIdentityFor,
  sessionKeyForTask,
} from "../flotilla/index.mjs";
import { createMemoryStore, createSqliteStore } from "../flotilla/store.mjs";

const TASK = {
  turnRef: "platform|cell:0123456789abcdef|wave:alpha|task#1",
  source: "cell:0123456789abcdef",
  claimId: 11,
  attempt: 2,
  cwd: "/work/task-1",
};

function binder(store) {
  return createTurnSessionBinder({ store, host: "host-a", now: () => 1_000, log: { warn() {} } });
}

test("a task address is read from the card, never inferred from cwd", () => {
  assert.equal(resolveTaskAddress(TASK), "platform|cell:0123456789abcdef|wave:alpha|task#1");
  assert.equal(resolveTaskAddress({ turn_ref: "crew|project:r@h|run:1|t#2" }), "crew|project:r@h|run:1|t#2");
  assert.equal(resolveTaskAddress({ driver: "platform", source: "cell:aa", runId: "r", turnId: "t" }), "platform|cell:aa|r|t");
  assert.equal(resolveTaskAddress({ cwd: "/work/task-1" }), null, "a cwd is not an address");

  const refused = sessionKeyForTask({ cwd: "/work/task-1" });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "no_task_address");
});

test("identity: the cell source is the tenant fallback, explicit values win", () => {
  assert.deepEqual(sessionIdentityFor({ task: TASK, env: {} }), { tenantId: "cell:0123456789abcdef", cellId: "0123456789abcdef" });
  assert.deepEqual(sessionIdentityFor({ task: TASK, tenantId: "acme", cellId: "c1", env: {} }), { tenantId: "acme", cellId: "c1" });
  assert.deepEqual(sessionIdentityFor({ task: TASK, env: { FLOTILLA_TENANT_ID: "env-tenant", FLOTILLA_CELL_ID: "env-cell" } }), {
    tenantId: "env-tenant",
    cellId: "env-cell",
  });
  // A crew source is not a cell: `local` is the honest key.
  assert.deepEqual(sessionIdentityFor({ task: { source: "project:repo@host" }, env: {} }), { tenantId: "project:repo@host", cellId: "local" });
});

test("begin binds a session to the task's claim and returns auditable evidence", async () => {
  const store = createMemoryStore();
  const bound = await binder(store).begin(TASK);
  assert.equal(bound.ok, true);
  assert.equal(bound.resumed, false);
  assert.equal(bound.evidence.taskAddress, TASK.turnRef);
  assert.equal(bound.evidence.leaseId, "11");
  assert.equal(bound.evidence.leaseVersion, 2);
  assert.equal(bound.evidence.status, "active");
  assert.match(bound.evidence.sessionId, /^fl-[0-9a-f]{24}$/);
  assert.equal(bound.record.cwd, "/work/task-1", "cwd is metadata inside the record");
});

test("settle: ok → active, interrupted → interrupted, failed → closed", async () => {
  const store = createMemoryStore();
  const b = binder(store);

  const okRun = await b.begin(TASK);
  const settled = await b.settle(okRun, { ok: true });
  assert.equal(settled.status, "active");

  const interrupted = await b.settle(okRun, { ok: false, interrupted: true });
  assert.equal(interrupted.status, "interrupted");

  const failedRun = await b.begin({ ...TASK, turnRef: "platform|cell:0123456789abcdef|wave:alpha|task#2" });
  const closed = await b.settle(failedRun, { ok: false, reason: "prompt_failed" });
  assert.equal(closed.status, "closed");
  assert.equal(closed.evidence.status, "closed");
});

test("settle writes the claim's CURRENT heartbeat onto the session (14.5)", async () => {
  const store = createMemoryStore();
  const b = binder(store);
  // The pool's dispatch heartbeat calls heartbeatTask(), which returns the claim
  // row carrying heartbeat_at — that live value is what settle projects.
  const bound = await b.begin(TASK);
  const settled = await b.settle(bound, { ok: true, heartbeatAt: 1_950 });
  assert.equal(settled.status, "active");
  const record = await store.getSession(bound.key);
  assert.equal(record.heartbeatTs, 1_950, "the session stores the claim's clock, not the binder's now()");
});

test("settle after a long round does not backdate the heartbeat to round start", async () => {
  // Regression: projecting bound.claimHeartbeatAt (captured at begin) made a
  // just-succeeded session look 40 minutes stale to reapStale (300s window).
  let clock = 1_000;
  const store = createMemoryStore({ now: () => clock });
  const b = createTurnSessionBinder({ store, host: "host-a", now: () => clock, log: { warn() {} } });
  const bound = await b.begin({ ...TASK, heartbeatAt: clock }); // claim beat at round start
  clock += 40 * 60_000; // the round runs 40 minutes
  const settled = await b.settle(bound, { ok: true }); // no live claim beat supplied
  assert.equal(settled.status, "active");
  const record = await store.getSession(bound.key);
  assert.equal(record.heartbeatTs, clock, "no current claim beat → settle records the observation time, not round start");
});

test("a worker restart resumes the same conversation instead of starting one", async () => {
  const store = createMemoryStore();
  const b = binder(store);

  const first = await b.begin(TASK);
  await store.upsertSession(first.key, { ...first.record, acpSessionId: "acp-live", eventLogPointer: "flotilla-events/x.jsonl" }, 2, { allowEqual: true });
  await b.settle(first, { ok: false, interrupted: true });

  // Same worker comes back, same lease/attempt: reuses + revives its record.
  const again = await b.begin(TASK);
  assert.equal(again.ok, true);
  assert.equal(again.reused, true);
  assert.equal(again.resumed, true);
  assert.equal(again.resumePlan.resume, true);
  assert.equal(again.resumePlan.acpSessionId, "acp-live");
  assert.equal(again.resumePlan.eventLogPointer, "flotilla-events/x.jsonl");
});

test("a takeover on another host resumes with the saved ACP session id", async () => {
  const store = createMemoryStore();
  const hostA = createTurnSessionBinder({ store, host: "host-a", now: () => 1_000 });
  const hostB = createTurnSessionBinder({ store, host: "host-b", now: () => 2_000 });

  const a = await hostA.begin({ ...TASK, attempt: 1, claimId: 1 });
  await store.upsertSession(a.key, { ...a.record, acpSessionId: "acp-from-a", preferences: { mode: "code" } }, 1, { allowEqual: true });
  await hostA.settle(a, { ok: false, interrupted: true });

  const b = await hostB.begin({ ...TASK, attempt: 2, claimId: 2 });
  assert.equal(b.ok, true);
  assert.equal(b.resumed, true);
  assert.equal(b.record.host, "host-b");
  assert.equal(b.resumePlan.acpSessionId, "acp-from-a");
  assert.deepEqual(b.resumePlan.preferences, { mode: "code" });
});

test("a stale host cannot re-bind after losing the lease", async () => {
  const store = createMemoryStore();
  const hostA = createTurnSessionBinder({ store, host: "host-a", now: () => 1_000 });
  const a = await hostA.begin({ ...TASK, attempt: 1, claimId: 1 });
  const hostB = createTurnSessionBinder({ store, host: "host-b", now: () => 2_000 });
  const b = await hostB.begin({ ...TASK, attempt: 2, claimId: 2 });
  assert.equal(b.ok, true);

  const late = await hostA.begin({ ...TASK, attempt: 1, claimId: 1 });
  assert.equal(late.ok, false);
  assert.equal(late.code, "stale_owner");
  void a;
});

test("evidence carries no invented ids", () => {
  assert.equal(flotillaEvidence(null), null);
  const ev = flotillaEvidence({
    flotillaSessionId: "fl-1",
    taskAddress: TASK.turnRef,
    leaseId: "11",
    leaseVersion: 2,
    status: "active",
  });
  assert.deepEqual(ev, {
    sessionId: "fl-1",
    acpSessionId: null,
    acpxRecordId: null,
    taskAddress: TASK.turnRef,
    leaseId: "11",
    leaseVersion: 2,
    status: "active",
    eventLogPointer: null,
  });
});

test("createFlotilla exposes the lease verbs over one store", async () => {
  const store = createMemoryStore();
  const flotilla = createFlotilla({ store, host: "host-a", now: () => 5_000 });
  const opened = await flotilla.openTurn(TASK, { tenantId: "acme", cellId: "c1" });
  assert.equal(opened.ok, true);
  assert.equal(opened.key.tenantId, "acme");

  const beat = await flotilla.heartbeatTurn(opened.key, { leaseId: "11", leaseVersion: 2 });
  assert.equal(beat.ok, true);
  const exp = await flotilla.expireTurn(opened.key, { leaseId: "11" });
  assert.equal(exp.record.status, "interrupted");
  const taken = await flotilla.takeoverTurn(opened.key, { leaseId: "12", leaseVersion: 3 });
  assert.equal(taken.record.status, "resumed");
  const closed = await flotilla.closeTurn(opened.key, { reason: "merged", leaseId: "12" });
  assert.equal(closed.record.status, "closed");
});

test("env wiring: off means null (legacy path untouched), on without a DB degrades open", () => {
  resetFlotillaStore();
  assert.equal(defaultTurnSessionBinder({}, { log: { warn() {} } }), null);

  const warnings = [];
  const degraded = defaultTurnSessionBinder({ FLOTILLA_ENABLED: "1" }, { log: { warn: (m) => warnings.push(String(m)) } });
  assert.equal(degraded, null);
  assert.ok(warnings.some((w) => /FLOTILLA_DB/.test(w)), "the reason must be logged, not swallowed");

  const cfg = flotillaConfigFromEnv({ FLOTILLA_ENABLED: "1", FLOTILLA_DB: "/tmp/x.db", FLOTILLA_TENANT_ID: "acme" });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.lane, "flotilla");
  assert.equal(cfg.dbPath, "/tmp/x.db");
  assert.equal(cfg.tenantId, "acme");

  const junk = flotillaConfigFromEnv({ FLOTILLA_ENABLED: "maybe" });
  assert.equal(junk.enabled, false);
  assert.match(junk.laneError, /must be 0\|1/);
});

test("enabled + FLOTILLA_DB opens a real sqlite store, and toggling off closes the lane", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-env-"));
  const file = join(dir, "flotilla.db");
  resetFlotillaStore();
  const store = openFlotillaStore({ env: { FLOTILLA_ENABLED: "1", FLOTILLA_DB: file } });
  assert.equal(store.kind, "sqlite");
  const b = createTurnSessionBinder({ store, host: "host-a" });
  const bound = await b.begin(TASK);
  assert.equal(bound.ok, true);
  const reopened = createSqliteStore({ file });
  const persisted = await reopened.getSession(bound.key);
  assert.equal(persisted.flotillaSessionId, bound.sessionId, "the record is on disk, not in the process");
  reopened.close();
  store.close();
  resetFlotillaStore();
  rmSync(dir, { recursive: true, force: true });
});

test("event log pointer is derived from the session id only", () => {
  const a = eventLogPointerFor("fl-abc");
  const b = eventLogPointerFor("fl-abc");
  const c = eventLogPointerFor("fl-def");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^flotilla-events\/[0-9a-f]{16}\.jsonl$/);
});

test("the event-log pointer exists before the first turn and survives a takeover (6.2)", async () => {
  const store = createMemoryStore();
  const first = createTurnSessionBinder({ store, host: "host-a", now: () => 1_000 });

  const bound = await first.begin(TASK, { tenantId: "t1", cellId: "c1" });
  assert.equal(bound.ok, true);
  // Named from the session id alone, so a host that never ran this session can
  // still address the stream it is about to append to.
  assert.equal(typeof bound.record.eventLogPointer, "string");
  assert.match(bound.record.eventLogPointer, /^flotilla-events\/[0-9a-f]{16}\.jsonl$/);

  const stored = store.getSession(bound.key);
  assert.equal(stored.eventLogPointer, bound.record.eventLogPointer);

  // Resume on another host keeps the same pointer (same session, same stream).
  // A takeover is a GREATER lease version — the fencing rule, not a re-bind.
  const next = createTurnSessionBinder({ store, host: "host-b", now: () => 2_500 });
  const resumed = await next.begin(TASK, { tenantId: "t1", cellId: "c1", leaseId: "lease-b", leaseVersion: 3 });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.record.host, "host-b");
  assert.equal(resumed.record.eventLogPointer, bound.record.eventLogPointer);
});


// ── ledger mirror: the session write stamps task_claims (task 12.2) ─────────

test("claim mirror: a bound turn writes its session id through to the ledger link", async () => {
  const calls = [];
  const mirror = createClaimSessionObserver({
    linkClaimSession: async (taskId, facts) => {
      calls.push({ taskId, ...facts });
      return { ok: true, claim: { taskId } };
    },
  });
  // The store is the reporter: whoever builds it owns the ledger link, so the
  // binder and the pool never learn the ledger's shape.
  const store = createMemoryStore({ observe: mirror });
  const bound = await createTurnSessionBinder({ store, host: "host-a", now: () => 1_000 }).begin(
    { ...TASK, id: "task-42", acpSessionId: null },
    { tenantId: "t1", cellId: "c1" },
  );
  assert.equal(bound.ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].taskId, "task-42");
  assert.equal(calls[0].flotillaSessionId, bound.sessionId);
  // The claim's monotonic version is the attempt, not a wall clock.
  assert.equal(calls[0].leaseVersion, 2);
});

test("claim mirror: a record with no task id is skipped, not guessed", async () => {
  let called = 0;
  const mirror = createClaimSessionObserver({ linkClaimSession: async () => { called += 1; return { ok: true }; } });
  const res = await mirror({ op: "upsert", record: { flotillaSessionId: "fl-x", leaseVersion: 1 } });
  assert.equal(res.ok, false);
  assert.equal(res.code, "no_task_id");
  assert.equal(called, 0);
});

test("claim mirror: a refused link surfaces the ledger's code and warns (never throws)", async () => {
  const warnings = [];
  const mirror = createClaimSessionObserver({
    linkClaimSession: async () => ({ ok: false, code: "stale_claim", error: "claim 7 is attempt 2, not 1" }),
    log: { warn: (m) => warnings.push(String(m)) },
  });
  const store = createMemoryStore({ observe: mirror, log: { warn() {} } });
  const written = await store.upsertSession(
    { tenantId: "t1", cellId: "c1", taskAddress: "platform|cell:0123456789abcdef|wave:alpha|task#1" },
    { taskId: "task-7", acpSessionId: "acp-7" },
    1,
  );
  assert.equal(written.ok, true, "a ledger refusal must not fail the session write");
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(warnings.join("\n"), /stale_claim/);
});

test("the mirror factory refuses to build without a ledger link", () => {
  assert.throws(() => createClaimSessionObserver({}), /linkClaimSession/);
});
