// ── Shared tenant quota ledger across runner replicas (us-wxr-tenant-quota-shared)
//
// A1: two runner instances on the same PostgreSQL ledger, tenant
//     max_concurrent=2 — each instance takes one slot, the third request is
//     queued (never over-issued across replicas), and after one slot releases
//     the waiting requests are admitted in fair order (earlier waiter first)
//     and the slots are returned when the runners stop.
// A2: a queued request that exceeds tenant_queue_timeout_ms is rejected with
//     the structured reason TENANT_QUEUE_TIMEOUT, records a
//     tenant_queue_timeout event, and leaves no waiter behind (local queue +
//     shared ledger); a later release cannot admit it.
//
// The A1/A2 tests need a real PostgreSQL: they probe
// AGENT_RUNNER_TENANT_QUOTA_PG_URL (or FLOTILLA_PG_URL), else the local
// `agent_runner_test` database, create an isolated schema per run and drop it.
// Without a reachable PG they skip with the reason — never fake a pass.
//
//   node --test agent-runner/test/tenant-quota-shared.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { test } from "node:test";
import pg from "pg";

import { agentKeyFor } from "../compose.js";
import { ChildManager } from "../manager.js";
import { TenantFairQueue, tenantQueueTimeoutOf } from "../scheduler.js";
import { TENANT_QUEUE_TIMEOUT, createPostgresTenantQuotaLedger } from "../tenant-quota-ledger.mjs";

const { Client, Pool } = pg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeoutMs = 4_000, intervalMs = 10, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(intervalMs);
  }
}

function within(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

// ── PostgreSQL discovery (isolated schema per test; skip when unreachable) ──

async function probeWritableSchema(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_500 });
  const probe = `agent_runner_tq_probe_${process.pid}_${Date.now().toString(36)}`;
  try {
    await client.connect();
    await client.query(`CREATE SCHEMA "${probe}"`);
    await client.query(`DROP SCHEMA "${probe}" CASCADE`);
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

async function resolvePgUrl() {
  const candidates = [];
  const explicit = String(process.env.AGENT_RUNNER_TENANT_QUOTA_PG_URL || process.env.FLOTILLA_PG_URL || "").trim();
  if (explicit) candidates.push(explicit);
  const user = encodeURIComponent(process.env.PGUSER || userInfo().username || "postgres");
  const password = process.env.PGPASSWORD ? `:${encodeURIComponent(process.env.PGPASSWORD)}` : "";
  const host = process.env.PGHOST || "127.0.0.1";
  const port = process.env.PGPORT || "5432";
  const database = process.env.AGENT_RUNNER_TEST_PG_DATABASE || "agent_runner_test";
  candidates.push(`postgresql://${user}${password}@${host}:${port}/${database}`);
  for (const url of candidates) {
    if (await probeWritableSchema(url)) return url;
  }
  return null;
}

const PG_URL = await resolvePgUrl();
const NO_PG_REASON = "PostgreSQL not reachable: set AGENT_RUNNER_TENANT_QUOTA_PG_URL or create the local agent_runner_test database";

async function withLedgerSchema(fn) {
  const schema = `ar_tq_test_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  try {
    return await fn(schema);
  } finally {
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

// ── Fake dsh harness client (same wire shape as tenant-fairness.test.mjs) ──

function fakeHarnessClient({ reply = "done", delayMs = 5 } = {}) {
  const calls = { started: 0, stopped: 0, prompts: [] };
  const client = {
    calls,
    start() {
      calls.started += 1;
    },
    async initialize() {
      return { ok: true };
    },
    async request() {
      return { accepted: true };
    },
    subscribe() {
      const queue = [];
      let listeners = [];
      let died = false;
      client.__emit = (notif) => {
        queue.push(notif);
        const waiting = listeners;
        listeners = [];
        for (const r of waiting) r();
      };
      return {
        next: async () => {
          for (;;) {
            if (died) throw new Error("child gone");
            const notif = queue.shift();
            if (notif) return notif;
            await new Promise((r) => listeners.push(r));
          }
        },
      };
    },
    async prompt(sessionId, blocks) {
      calls.prompts.push({ sessionId, blocks });
      const emit = (notif) => client.__emit(notif);
      setTimeout(() => {
        emit({ method: "session.event", params: { sessionId, event: { type: "turn/start", data: {} } } });
        emit({
          method: "platform/stream",
          params: { sessionId, frame: { type: "start", attemptId: `${sessionId}:1`, revision: 1, turn: 1, step: 1 } },
        });
        emit({
          method: "platform/stream",
          params: {
            sessionId,
            frame: { type: "chunk", attemptId: `${sessionId}:1`, revision: 2, index: 0, chunk: { type: "text-delta", text: reply.slice(0, 2) } },
          },
        });
        emit({
          method: "session.event",
          params: {
            sessionId,
            event: {
              type: "assistant/message",
              data: {
                message: { content: [{ type: "text", text: reply }] },
                usage: { inputTokens: 10, outputTokens: 5 },
              },
            },
          },
        });
        emit({ method: "session.status", params: { sessionId, status: "idle" } });
      }, delayMs);
      return `msg-${calls.prompts.length}`;
    },
    async stop() {
      calls.stopped += 1;
    },
  };
  return client;
}

let entrySeq = 0;
function entryFor({ agentId, tenant, quota, packId = "pk-tq", extraMetadata = {} }) {
  entrySeq += 1;
  const metadata = {
    packId,
    agentId: agentId ?? `agent-${entrySeq}`,
    packVersion: "1.0.0",
    persona: `shared tenant quota test agent ${entrySeq}`,
    skills: [],
    harness: "dsh",
    ...extraMetadata,
  };
  if (tenant !== undefined) metadata.tenant = tenant;
  if (quota !== undefined) metadata.tenant_quota = quota;
  return { path: `/packs/${packId}/${metadata.agentId}`, metadata };
}

function makeManager({ ledger, runnerId = "runner-1", maxChildren = 4, events = [] } = {}) {
  const homeRoot = mkdtempSync(path.join(tmpdir(), "agent-runner-tq-"));
  const spawned = [];
  const config = {
    homeRoot,
    cwd: homeRoot,
    maxChildren,
    turnTimeoutMs: 5_000,
    residencyMetering: false,
    budgetMb: 1,
    agentCostMb: 96,
    demoteCooldownMs: 0,
    idleMs: 3_600_000,
    meterFile: path.join(homeRoot, "meter.jsonl"),
    fleetRunnerId: runnerId,
  };
  const manager = new ChildManager({
    config,
    registryClient: {},
    clientFactory: () => () => {
      const client = fakeHarnessClient();
      spawned.push(client);
      return client;
    },
    log: { log() {}, warn() {}, error() {} },
    events: (ev) => events.push(ev),
    tenantQuotaLedger: ledger,
  });
  return {
    manager,
    homeRoot,
    spawned,
    cleanup: async () => {
      await manager.stopAll();
      rmSync(homeRoot, { recursive: true, force: true });
    },
  };
}

// ── Unit: timeout declaration + in-process default timeout ─────────────────

test("tenant_queue_timeout_ms: entry metadata wins, tenant_quota alias accepted, config fallback, invalid ignored", () => {
  assert.equal(tenantQueueTimeoutOf({ metadata: { tenant_queue_timeout_ms: 250 } }, 999), 250);
  assert.equal(tenantQueueTimeoutOf({ metadata: { tenant_quota: { max_concurrent: 1, queue_timeout_ms: 120 } } }, 999), 120);
  assert.equal(tenantQueueTimeoutOf({ metadata: {} }, 400), 400);
  assert.equal(tenantQueueTimeoutOf({ metadata: { tenant_queue_timeout_ms: "abc" } }, 400), 400);
  assert.equal(tenantQueueTimeoutOf({ metadata: { tenant_queue_timeout_ms: 0 } }, 400), null);
  assert.equal(tenantQueueTimeoutOf({ metadata: {} }, null), null);
});

test("in-process default (no ledger): queued waiter past its timeout rejects TENANT_QUEUE_TIMEOUT and leaves no waiter", async () => {
  const events = [];
  const q = new TenantFairQueue({ capacity: 2, onEvent: (ev) => events.push(ev) });
  q.declare("tenant-local", { maxConcurrent: 1, weight: 1 });
  const held = await q.submit({ tenant: "tenant-local", entry: { path: "/a" }, meta: { agent: "/a" } });
  const startedAt = Date.now();
  const queued = q.submit({ tenant: "tenant-local", entry: { path: "/b" }, meta: { agent: "/b" }, timeoutMs: 60 });
  const err = await queued.then(
    () => null,
    (e) => e,
  );
  assert.ok(err, "queued request rejected");
  assert.equal(err.code, TENANT_QUEUE_TIMEOUT);
  assert.equal(err.tenant, "tenant-local");
  assert.equal(err.timeoutMs, 60);
  assert.ok(Date.now() - startedAt >= 45, "did not reject before the declared timeout");
  assert.equal(q.waiting, 0, "timed-out waiter left the queue");
  const evt = events.find((e) => e.kind === "tenant_queue_timeout");
  assert.ok(evt, "timeout emitted a tenant_queue_timeout event");
  assert.equal(evt.payload.code, TENANT_QUEUE_TIMEOUT);
  assert.equal(evt.payload.tenant, "tenant-local");
  assert.equal(evt.payload.timeout_ms, 60);
  assert.equal(evt.payload.quota, 1);
  assert.equal(evt.payload.agent, "/b");
  held.release();
  await sleep(30);
  assert.equal(q.active, 0);
  assert.equal(q.waiting, 0);
  q.close();
});

// ── A1: two replica runners over one PostgreSQL tenant quota ledger ────────

test("A1: two runner instances share one PostgreSQL tenant quota ledger (max_concurrent=2)", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, pollIntervalMs: 10 });
    const ledger2 = createPostgresTenantQuotaLedger({ pool: pool2, schema, pollIntervalMs: 10 });
    await ledger1.ensureSchema();
    const events1 = [];
    const events2 = [];
    const m1 = makeManager({ ledger: ledger1, runnerId: "runner-1", events: events1 });
    const m2 = makeManager({ ledger: ledger2, runnerId: "runner-2", events: events2 });
    try {
      const tenant = "tenant-shared";
      const quota = { max_concurrent: 2, weight: 1 };
      const e1 = entryFor({ agentId: "s1", tenant, quota, packId: "pk-shared" });
      const e2 = entryFor({ agentId: "s2", tenant, quota, packId: "pk-shared" });
      const e3 = entryFor({ agentId: "s3", tenant, quota, packId: "pk-shared" });
      const e4 = entryFor({ agentId: "s4", tenant, quota, packId: "pk-shared" });

      // Each replica takes one slot: the shared ledger holds 2/2, not 1+1 isolated.
      assert.equal((await m1.manager.turn(e1, "t1", "first")).text, "done");
      await waitFor(async () => (await ledger1.snapshot(tenant)).active === 1, { label: "replica-1 slot recorded" });
      assert.equal((await m2.manager.turn(e2, "t2", "second")).text, "done");
      await waitFor(async () => (await ledger2.snapshot(tenant)).active === 2, { label: "both replica slots recorded" });
      let snap = await ledger1.snapshot(tenant);
      assert.equal(snap.tenants[0].quota, 2);
      assert.equal(snap.active, 2);
      assert.deepEqual(new Set(snap.tenants[0].slots.map((s) => s.runnerId)), new Set(["runner-1", "runner-2"]));

      // Third request on replica-1: quota is exhausted across replicas → queued, never over-issued.
      let thirdSettled = false;
      const third = m1.manager.turn(e3, "t3", "third").then((out) => {
        thirdSettled = true;
        return out;
      });
      third.catch(() => {});
      await waitFor(async () => (await ledger1.snapshot(tenant)).waiting === 1, { label: "third request queued in shared ledger" });
      assert.equal(thirdSettled, false);
      assert.equal(m1.manager.children.has(agentKeyFor(e3)), false, "third request spawned no child while over shared quota");
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 2, "no over-issue across replicas");
      assert.equal(snap.tenants[0].slots.length, 2);
      const queuedEvt = events1.find((e) => e.kind === "tenant_quota_exceeded" && e.payload.tenant === tenant);
      assert.ok(queuedEvt, "queueing emitted a tenant_quota_exceeded event");
      assert.equal(queuedEvt.payload.quota, 2);
      assert.equal(queuedEvt.payload.reason, "tenant_quota");
      assert.equal(queuedEvt.payload.code, "TENANT_QUOTA_EXCEEDED");
      assert.equal(queuedEvt.payload.queued, true);

      // Fourth request on replica-2 queues behind the third: global FIFO order.
      let fourthSettled = false;
      const fourth = m2.manager.turn(e4, "t4", "fourth").then((out) => {
        fourthSettled = true;
        return out;
      });
      fourth.catch(() => {});
      await waitFor(async () => (await ledger2.snapshot(tenant)).waiting === 2, { label: "fourth request queued behind third" });
      snap = await ledger1.snapshot(tenant);
      assert.deepEqual(
        snap.tenants[0].waiters.map((w) => w.holder),
        [agentKeyFor(e3), agentKeyFor(e4)],
        "shared waiting line is FIFO across replicas",
      );

      // Replica-1 releases its slot (idle child demoted): the oldest waiter
      // (third) is admitted in fair order; the later waiter stays queued.
      m1.manager.enforceBudget();
      const thirdOut = await within(third, 4_000, "third request admitted after slot release");
      assert.equal(thirdOut.text, "done");
      assert.equal(thirdSettled, true);
      await sleep(80);
      assert.equal(fourthSettled, false, "later waiter did not jump the fair queue");
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.waiting, 1);
      assert.equal(snap.active, 2);
      assert.equal(snap.tenants[0].waiters[0].holder, agentKeyFor(e4));

      // Replica-2 releases its slot → fourth admitted and completes.
      m2.manager.enforceBudget();
      const fourthOut = await within(fourth, 4_000, "fourth request admitted after second release");
      assert.equal(fourthOut.text, "done");
      await waitFor(async () => (await ledger1.snapshot(tenant)).waiting === 0, { label: "waiting line drained" });
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 2);
      assert.deepEqual(new Set(snap.tenants[0].slots.map((s) => s.holder)), new Set([agentKeyFor(e3), agentKeyFor(e4)]));

      // Completion returns the slots: stopping both runners releases both leases.
      await m1.cleanup();
      await m2.cleanup();
      await waitFor(async () => (await ledger1.snapshot(tenant)).active === 0, { label: "slots returned on completion" });
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 0);
      assert.equal(snap.tenants[0].slots.length, 0);
    } finally {
      await m1.cleanup().catch(() => {});
      await m2.cleanup().catch(() => {});
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── A2: queue timeout on the shared ledger ─────────────────────────────────

test("A2: queued request past tenant_queue_timeout_ms rejects TENANT_QUEUE_TIMEOUT with an event and no residual waiter", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, pollIntervalMs: 10 });
    const ledger2 = createPostgresTenantQuotaLedger({ pool: pool2, schema, pollIntervalMs: 10 });
    await ledger1.ensureSchema();
    const events1 = [];
    const events2 = [];
    const m1 = makeManager({ ledger: ledger1, runnerId: "runner-1", events: events1 });
    const m2 = makeManager({ ledger: ledger2, runnerId: "runner-2", events: events2 });
    try {
      const tenant = "tenant-timeout";
      const quota = { max_concurrent: 1, weight: 1 };
      const e1 = entryFor({ agentId: "q1", tenant, quota, packId: "pk-timeout" });
      const e2 = entryFor({
        agentId: "q2",
        tenant,
        quota,
        packId: "pk-timeout",
        extraMetadata: { tenant_queue_timeout_ms: 160 },
      });
      assert.equal((await m1.manager.turn(e1, "t1", "hold the only slot")).text, "done");
      await waitFor(async () => (await ledger1.snapshot(tenant)).active === 1, { label: "slot held on replica-1" });

      const startedAt = Date.now();
      const queuedTurn = m2.manager.turn(e2, "t2", "wait then time out");
      queuedTurn.catch(() => {});
      await waitFor(async () => (await ledger2.snapshot(tenant)).waiting === 1, { label: "request queued in shared ledger" });
      const err = await within(
        queuedTurn.then(
          () => null,
          (e) => e,
        ),
        4_000,
        "TENANT_QUEUE_TIMEOUT rejection",
      );
      assert.ok(err, "queued request was rejected");
      assert.equal(err.code, "TENANT_QUEUE_TIMEOUT");
      assert.equal(err.tenant, tenant);
      assert.equal(err.timeoutMs, 160);
      const elapsed = Date.now() - startedAt;
      assert.ok(elapsed >= 140, `rejected no earlier than the declared timeout (elapsed ${elapsed}ms)`);

      // Structured event recorded on the waiting replica.
      const timeoutEvt = events2.find((e) => e.kind === "tenant_queue_timeout");
      assert.ok(timeoutEvt, "timeout emitted a tenant_queue_timeout event");
      assert.equal(timeoutEvt.payload.code, "TENANT_QUEUE_TIMEOUT");
      assert.equal(timeoutEvt.payload.tenant, tenant);
      assert.equal(timeoutEvt.payload.timeout_ms, 160);
      assert.ok(timeoutEvt.payload.waited_ms >= 140, `event carries waited_ms (got ${timeoutEvt.payload.waited_ms})`);
      assert.equal(timeoutEvt.payload.agent, e2.path);

      // No residual waiter anywhere: local queue snapshot + shared ledger/table.
      assert.equal(m2.manager.tenantFairnessSnapshot().waiting, 0);
      let snap = await ledger1.snapshot(tenant);
      assert.equal(snap.waiting, 0);
      assert.equal(snap.active, 1);
      const waiterRows = await ledger1.listWaiters(tenant);
      assert.equal(waiterRows.length, 1);
      assert.equal(waiterRows[0].state, "timed_out");
      assert.equal((await ledger1.listWaiters(tenant, { state: "waiting" })).length, 0);

      // Releasing the held slot later must not admit the timed-out request.
      m1.manager.enforceBudget();
      await waitFor(async () => (await ledger1.snapshot(tenant)).active === 0, { label: "held slot released" });
      await sleep(250);
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 0, "timed-out waiter was not admitted by the later release");
      assert.equal(snap.waiting, 0);
      assert.equal(m2.manager.children.has(agentKeyFor(e2)), false, "timed-out request never spawned a child");
    } finally {
      await m1.cleanup().catch(() => {});
      await m2.cleanup().catch(() => {});
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── Shared-ledger multi-tenant progress ────────────────────────────────────

test("shared ledger: a tenant parked at quota does not head-of-line-block another tenant", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const l1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, pollIntervalMs: 10 });
    const l2 = createPostgresTenantQuotaLedger({ pool: pool2, schema, pollIntervalMs: 10 });
    await l1.ensureSchema();
    const controllers = [];
    const leases = [];
    try {
      await l1.declarePolicy("tenant-hot", { maxConcurrent: 1, weight: 1 });
      await l2.declarePolicy("tenant-cool", { maxConcurrent: 1, weight: 1 });
      leases.push(await l1.acquire({ tenant: "tenant-hot", runnerId: "runner-1", holder: "hot-0" }));
      const coldController = new AbortController();
      controllers.push(coldController);
      l1
        .acquire({ tenant: "tenant-hot", runnerId: "runner-1", holder: "hot-1", signal: coldController.signal })
        .then(
          (lease) => leases.push(lease),
          () => {},
        );
      await waitFor(async () => (await l1.snapshot("tenant-hot")).waiting === 1, { label: "hot tenant waiter queued" });

      // Arrives later but its tenant is under quota → admitted despite the
      // older hot-tenant waiter parked behind hot's own quota.
      const coolLease = await within(
        l2.acquire({ tenant: "tenant-cool", runnerId: "runner-2", holder: "cool-0" }),
        1_500,
        "cool tenant admitted while hot tenant is parked",
      );
      leases.push(coolLease);
      assert.equal(coolLease.tenant, "tenant-cool");
      const hotSnap = await l1.snapshot("tenant-hot");
      assert.equal(hotSnap.active, 1);
      assert.equal(hotSnap.waiting, 1);
    } finally {
      for (const c of controllers) c.abort();
      await Promise.allSettled(leases.map((l) => l.release()));
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── Shared-ledger atomicity under concurrent replicas ──────────────────────

test("shared ledger atomicity: concurrent acquires from two replicas admit exactly max_concurrent and serve the waiting line FIFO", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const pool1 = new Pool({ connectionString: PG_URL, max: 8 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 8 });
    const l1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, pollIntervalMs: 10 });
    const l2 = createPostgresTenantQuotaLedger({ pool: pool2, schema, pollIntervalMs: 10 });
    await l1.ensureSchema();
    const controllers = [];
    const leases = [];
    try {
      const tenant = "tenant-race";
      await l1.declarePolicy(tenant, { maxConcurrent: 2, weight: 1 });
      for (let i = 0; i < 6; i += 1) {
        const ledger = i % 2 === 0 ? l1 : l2;
        const controller = new AbortController();
        controllers.push(controller);
        ledger
          .acquire({ tenant, runnerId: i % 2 === 0 ? "runner-1" : "runner-2", holder: `req-${i}`, signal: controller.signal })
          .then(
            (lease) => leases.push(lease),
            () => {},
          );
      }
      await waitFor(async () => {
        const snap = await l1.snapshot(tenant);
        return snap.active + snap.waiting === 6;
      }, { label: "all six requests accounted in the ledger" });
      let snap = await l1.snapshot(tenant);
      assert.equal(snap.active, 2, "two replicas racing never exceed max_concurrent=2");
      assert.equal(snap.waiting, 4);
      const queuedOrder = snap.tenants[0].waiters.map((w) => w.holder);
      await waitFor(() => leases.length === 2, { label: "exactly two leases granted" });
      await sleep(60);
      assert.equal(leases.length, 2, "no further lease admitted while both slots are held");

      // Release both slots → the two oldest waiters are admitted, not the rest.
      await leases[0].release();
      await leases[1].release();
      await waitFor(() => leases.length === 4, { label: "two oldest waiters admitted after release" });
      await sleep(60);
      assert.equal(leases.length, 4, "only the released capacity was handed out");
      const newly = leases.slice(2).map((l) => l.holder);
      assert.deepEqual(new Set(newly), new Set(queuedOrder.slice(0, 2)));
      snap = await l1.snapshot(tenant);
      assert.equal(snap.active, 2);
      assert.equal(snap.waiting, 2);
      assert.deepEqual(
        snap.tenants[0].waiters.map((w) => w.holder),
        queuedOrder.slice(2),
      );
    } finally {
      for (const c of controllers) c.abort();
      await Promise.allSettled(leases.map((l) => l.release()));
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});
