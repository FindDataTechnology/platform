// ── Tenant slot heartbeat + TTL reclaim (us-wxr-tenant-slot-reclaim) ────────
//
// A1: a runner replica holds a tenant slot and its process crashes (exits
//     without release / stops heartbeating). After the slot exceeds its TTL,
//     another replica's new request arrives on the REAL PostgreSQL shared
//     ledger (short TTL injected) → the expired slot is reclaimed and the new
//     request gets the slot (tenant quota is not held forever), with a
//     structured reclaim record (event + JSON log + ledger history + snapshot).
// A2: a live runner replica periodically renews its slot heartbeat; after
//     more than one TTL the slot is NOT reclaimed (`expired: false`,
//     heartbeatAt advanced, no reclaim record) and it still occupies quota;
//     a normal release stays idempotent and a released / already reclaimed
//     slot can never be freed twice (never frees another holder's slot).
//
// The PG cases probe AGENT_RUNNER_TENANT_QUOTA_PG_URL (or FLOTILLA_PG_URL),
// else the local `agent_runner_test` database, create an isolated schema per
// run and drop it. Without a reachable PG they skip with the reason — never
// fake a pass.
//
//   node --test agent-runner/test/tenant-slot-reclaim.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import pg from "pg";

import { loadConfig } from "../config.js";
import { ChildManager } from "../manager.js";
import { SLOT_RECLAIMED_EVENT, createPostgresTenantQuotaLedger } from "../tenant-quota-ledger.mjs";

const { Client, Pool } = pg;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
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
  const probe = `agent_runner_sr_probe_${process.pid}_${Date.now().toString(36)}`;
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
  const schema = `ar_sr_test_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  try {
    return await fn(schema);
  } finally {
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

// ── Fake dsh harness client (same wire shape as tenant-quota-shared.test.mjs) ──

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
    async prompt(sessionId) {
      calls.prompts.push({ sessionId });
      const emit = (notif) => client.__emit(notif);
      setTimeout(() => {
        emit({ method: "session.event", params: { sessionId, event: { type: "turn/start", data: {} } } });
        emit({
          method: "platform/stream",
          params: { sessionId, frame: { type: "start", attemptId: `${sessionId}:1`, revision: 1, turn: 1, step: 1 } },
        });
        emit({
          method: "session.event",
          params: {
            sessionId,
            event: {
              type: "assistant/message",
              data: { message: { content: [{ type: "text", text: reply }] }, usage: { inputTokens: 10, outputTokens: 5 } },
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
function entryFor({ agentId, tenant, quota, packId = "pk-slot-reclaim", extraMetadata = {} }) {
  entrySeq += 1;
  const metadata = {
    packId,
    agentId: agentId ?? `agent-${entrySeq}`,
    packVersion: "1.0.0",
    persona: `slot reclaim test agent ${entrySeq}`,
    skills: [],
    harness: "dsh",
    ...extraMetadata,
  };
  if (tenant !== undefined) metadata.tenant = tenant;
  if (quota !== undefined) metadata.tenant_quota = quota;
  return { path: `/packs/${packId}/${metadata.agentId}`, metadata };
}

function makeManager({ ledger, runnerId = "runner-1", maxChildren = 4, events = [] } = {}) {
  const homeRoot = mkdtempSync(path.join(tmpdir(), "agent-runner-sr-"));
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
    clientFactory: () => () => fakeHarnessClient(),
    log: { log() {}, warn() {}, error() {} },
    events: (ev) => events.push(ev),
    tenantQuotaLedger: ledger,
  });
  return {
    manager,
    homeRoot,
    cleanup: async () => {
      await manager.stopAll();
      rmSync(homeRoot, { recursive: true, force: true });
    },
  };
}

// ── Unit: config defaults for slot TTL / heartbeat ─────────────────────────

test("config: slot TTL defaults to 60s, 0 disables expiry, heartbeat cadence is an optional override", () => {
  assert.equal(loadConfig({}).tenantSlotTtlMs, 60_000);
  assert.equal(loadConfig({}).tenantSlotHeartbeatMs, null);
  assert.equal(loadConfig({ AGENT_RUNNER_TENANT_SLOT_TTL_MS: "250" }).tenantSlotTtlMs, 250);
  assert.equal(loadConfig({ AGENT_RUNNER_TENANT_SLOT_TTL_MS: "0" }).tenantSlotTtlMs, null);
  assert.equal(loadConfig({ AGENT_RUNNER_TENANT_SLOT_HEARTBEAT_MS: "80" }).tenantSlotHeartbeatMs, 80);
});

// ── A1: crashed replica's expired slot is reclaimed by another replica ─────

test("A1: crashed runner replica's expired slot is reclaimed by another replica's new request (real PG, short TTL, structured record)", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const TTL = 500;
    const tenant = "tenant-reclaim";
    const ledgerUrl = pathToFileURL(path.resolve(ROOT, "agent-runner/tenant-quota-ledger.mjs")).href;
    // A REAL separate process plays the replica that acquires a slot and then
    // crashes: it exits without calling release() and its heartbeat timer dies
    // with the process. Only the acquired slot row (with heartbeat_at) remains.
    const childScript = [
      `import pg from "pg";`,
      `import { writeSync } from "node:fs";`,
      `import { createPostgresTenantQuotaLedger } from ${JSON.stringify(ledgerUrl)};`,
      `const pool = new pg.Pool({ connectionString: ${JSON.stringify(PG_URL)} });`,
      `const ledger = createPostgresTenantQuotaLedger({ pool, schema: ${JSON.stringify(schema)}, slotTtlMs: ${TTL}, heartbeatIntervalMs: 40 });`,
      `await ledger.ensureSchema();`,
      `const lease = await ledger.acquire({ tenant: ${JSON.stringify(tenant)}, runnerId: "runner-crashed", holder: "crashed-holder" });`,
      `writeSync(1, "ACQUIRED " + JSON.stringify({ slotId: lease.slotId, heartbeatAt: lease.heartbeatAt }) + "\\n");`,
      `process.exit(0);`,
    ].join("\n");
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", childScript], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    const acquiredLine = stdout.split("\n").find((l) => l.startsWith("ACQUIRED "));
    assert.ok(acquiredLine, `crashed replica reported its acquired slot (stdout=${JSON.stringify(stdout)})`);
    const crashed = JSON.parse(acquiredLine.slice("ACQUIRED ".length));
    assert.ok(crashed.slotId, "crashed replica acquired a slot id");

    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const logs = [];
    const ledgerEvents = [];
    const ledger2 = createPostgresTenantQuotaLedger({
      pool: pool2,
      schema,
      pollIntervalMs: 10,
      slotTtlMs: TTL,
      heartbeatIntervalMs: 60,
      log: { warn: (m) => logs.push(m) },
    });
    await ledger2.ensureSchema();
    const unsubscribe = ledger2.subscribe((ev) => ledgerEvents.push(ev));
    const events = [];
    const m2 = makeManager({ ledger: ledger2, runnerId: "runner-2", events });
    try {
      // Before reclaim the crashed slot still occupies the tenant quota (the
      // row belongs to runner-crashed with its heartbeat_at recorded).
      let snap = await ledger2.snapshot(tenant);
      assert.equal(snap.slotTtlMs, TTL);
      assert.equal(snap.active, 1);
      assert.equal(snap.tenants[0].slots[0].slotId, crashed.slotId);
      assert.equal(snap.tenants[0].slots[0].runnerId, "runner-crashed");
      assert.equal(snap.tenants[0].slots[0].holder, "crashed-holder");

      // Wait until the crashed holder's heartbeat is older than the TTL: the
      // ledger flags the slot expired (expiry is observed, reclaim is lazy).
      await waitFor(
        async () => {
          const s = await ledger2.snapshot(tenant);
          return s.tenants[0]?.slots?.[0]?.expired === true;
        },
        { timeoutMs: TTL + 3_000, intervalMs: 15, label: "crashed slot past TTL" },
      );

      // Another replica's NEW request arrives → expired slot is reclaimed and
      // the request is admitted (quota is not held forever).
      const e1 = entryFor({ agentId: "r1", tenant, quota: { max_concurrent: 1, weight: 1 }, packId: "pk-reclaim" });
      const out = await within(m2.manager.turn(e1, "t1", "new request after crash"), 5_000, "new request admitted after reclaim");
      assert.equal(out.text, "done");

      snap = await ledger2.snapshot(tenant);
      assert.equal(snap.active, 1, "the new request holds exactly one slot");
      assert.equal(snap.tenants[0].slots.length, 1);
      const liveSlot = snap.tenants[0].slots[0];
      assert.notEqual(liveSlot.slotId, crashed.slotId, "reclaimed slot row is gone; the new request has its own slot");
      assert.equal(liveSlot.runnerId, "runner-2");
      assert.equal(liveSlot.expired, false);

      // Structured reclaim record: event + JSON log + ledger history + manager
      // fleet event (all naming the crashed slot and why it was reclaimed).
      const ev = ledgerEvents.find((e) => e.kind === SLOT_RECLAIMED_EVENT);
      assert.ok(ev, "ledger emitted a tenant_slot_reclaimed event");
      assert.equal(ev.payload.tenant, tenant);
      assert.equal(ev.payload.slotId, crashed.slotId);
      assert.equal(ev.payload.runnerId, "runner-crashed");
      assert.equal(ev.payload.holder, "crashed-holder");
      assert.equal(ev.payload.reason, "heartbeat_ttl_expired");
      assert.equal(ev.payload.trigger, "admission");
      assert.equal(ev.payload.ttlMs, TTL);
      assert.equal(ev.payload.heartbeatAt, crashed.heartbeatAt);
      assert.equal(ev.payload.expiredAt, crashed.heartbeatAt + TTL);
      assert.ok(ev.payload.reclaimedAt >= ev.payload.expiredAt, "reclaimedAt at/after expiry");

      const history = ledger2.listReclaims();
      assert.equal(history.length, 1);
      assert.equal(history[0].slotId, crashed.slotId);

      const line = logs.find((l) => l.includes("tenant quota slot reclaimed"));
      assert.ok(line, "structured JSON log line emitted for the reclaim");
      const logged = JSON.parse(line.slice(line.indexOf("{")));
      assert.equal(logged.slotId, crashed.slotId);
      assert.equal(logged.reason, "heartbeat_ttl_expired");

      const fleetEvt = events.find((e) => e.kind === SLOT_RECLAIMED_EVENT);
      assert.ok(fleetEvt, "reclaim reached the manager fleet event sink");
      assert.equal(fleetEvt.payload.slotId, crashed.slotId);
      assert.equal(fleetEvt.payload.tenant, tenant);

      // Reclaimed slot can never be freed a second time: releasing its old id
      // is a no-op and must not touch the new holder's slot.
      assert.equal(await ledger2.release(crashed.slotId), null);
      snap = await ledger2.snapshot(tenant);
      assert.equal(snap.active, 1);
      assert.equal(snap.tenants[0].slots[0].slotId, liveSlot.slotId);
    } finally {
      unsubscribe();
      await m2.cleanup().catch(() => {});
      await ledger2.close().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── A2: live replica heartbeat keeps the slot; release stays idempotent ────

test("A2: live replica's periodic heartbeat prevents reclaim across >1 TTL; release is idempotent and never double-frees", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const TTL = 200;
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, pollIntervalMs: 10, slotTtlMs: TTL });
    const ledger2 = createPostgresTenantQuotaLedger({ pool: pool2, schema, pollIntervalMs: 10, slotTtlMs: TTL });
    await ledger1.ensureSchema();
    // Default heartbeat cadence is TTL/3 — assert the ledger actually scheduled one.
    assert.equal(ledger1.slotTtlMs, TTL);
    assert.ok(ledger1.heartbeatIntervalMs > 0 && ledger1.heartbeatIntervalMs < TTL, `heartbeat interval ${ledger1.heartbeatIntervalMs} inside TTL`);
    const events1 = [];
    const events2 = [];
    const m1 = makeManager({ ledger: ledger1, runnerId: "runner-1", events: events1 });
    const m2 = makeManager({ ledger: ledger2, runnerId: "runner-2", events: events2 });
    try {
      const tenant = "tenant-live";
      const quota = { max_concurrent: 1, weight: 1 };
      const e1 = entryFor({ agentId: "live-1", tenant, quota, packId: "pk-live" });
      assert.equal((await m1.manager.turn(e1, "t1", "hold the slot")).text, "done");
      let snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 1);
      const liveSlot = snap.tenants[0].slots[0];
      assert.equal(liveSlot.runnerId, "runner-1");
      assert.equal(liveSlot.expired, false);
      const heartbeatAt0 = liveSlot.heartbeatAt;

      // More than one TTL passes while the replica is alive and heartbeating.
      await sleep(TTL * 2 + 150);
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 1, "live replica's slot still holds the quota");
      assert.equal(snap.tenants[0].slots.length, 1);
      assert.equal(snap.tenants[0].slots[0].slotId, liveSlot.slotId, "live slot was not reclaimed");
      assert.equal(snap.tenants[0].slots[0].runnerId, "runner-1");
      assert.equal(snap.tenants[0].slots[0].expired, false, "heartbeat kept the slot fresh");
      assert.ok(snap.tenants[0].slots[0].heartbeatAt > heartbeatAt0, "heartbeatAt advanced by renewals");
      assert.equal(ledger1.listReclaims().length, 0, "no reclaim recorded for the live replica");
      assert.equal(ledger2.listReclaims().length, 0);
      assert.equal(events1.filter((e) => e.kind === SLOT_RECLAIMED_EVENT).length, 0);
      assert.equal(events2.filter((e) => e.kind === SLOT_RECLAIMED_EVENT).length, 0);

      // The live slot still occupies quota: replica-2's request queues rather
      // than being admitted over the live holder.
      const e2 = entryFor({ agentId: "live-2", tenant, quota, packId: "pk-live" });
      let settled = false;
      const queued = m2.manager.turn(e2, "t2", "wait for the live holder").then((out) => {
        settled = true;
        return out;
      });
      queued.catch(() => {});
      await waitFor(async () => (await ledger2.snapshot(tenant)).waiting === 1, { label: "second replica queued behind the live holder" });
      await sleep(150);
      assert.equal(settled, false, "queued request not admitted while the live slot is held");
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 1);
      assert.equal(snap.tenants[0].slots[0].slotId, liveSlot.slotId);

      // Normal release still frees the slot and admits the waiter.
      m1.manager.enforceBudget();
      const out2 = await within(queued, 4_000, "queued request admitted after normal release");
      assert.equal(out2.text, "done");
      await waitFor(async () => (await ledger1.snapshot(tenant)).waiting === 0, { label: "waiting line drained" });
      snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 1);
      assert.equal(snap.tenants[0].slots[0].runnerId, "runner-2");

      // Release idempotence: releasing twice is a no-op the second time and a
      // released slot's old id can never free the next holder's slot.
      const tenantRel = "tenant-release";
      const leaseA = await ledger1.acquire({ tenant: tenantRel, runnerId: "r-a", holder: "h-a" });
      assert.equal(await leaseA.release(), true);
      assert.equal(await leaseA.release(), false, "second lease.release() is a no-op");
      assert.equal(await ledger1.release(leaseA.slotId), null, "ledger.release on an already released slot returns null");
      assert.equal((await ledger1.snapshot(tenantRel)).active, 0);

      const direct = await ledger1.tryAcquireDirect({ tenant: tenantRel, runnerId: "r-b", holder: "h-b", policy: { maxConcurrent: 1 } });
      assert.equal(direct.admitted, true);
      assert.equal(await ledger1.release(leaseA.slotId), null, "late release of the old slot id does nothing");
      snap = await ledger1.snapshot(tenantRel);
      assert.equal(snap.active, 1, "old slot release did not free the new holder's slot");
      assert.equal(snap.tenants[0].slots[0].slotId, direct.slot.slotId);
      await ledger1.release(direct.slot.slotId);
    } finally {
      await m1.cleanup().catch(() => {});
      await m2.cleanup().catch(() => {});
      await ledger1.close().catch(() => {});
      await ledger2.close().catch(() => {});
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── Waiter path: a queued request is admitted once the holder's slot expires ──

test("reclaim on waiter poll: a queued request on another replica is admitted after the crashed holder's TTL expires", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    let clock = 1_000_000;
    const now = () => clock;
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    // heartbeatIntervalMs: 0 = manual renew only; the holder never renews,
    // standing in for a crashed replica whose process stopped heartbeating.
    const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, now, slotTtlMs: 100, heartbeatIntervalMs: 0 });
    const ledger2 = createPostgresTenantQuotaLedger({ pool: pool2, schema, now, pollIntervalMs: 10, slotTtlMs: 100, heartbeatIntervalMs: 0 });
    await ledger1.ensureSchema();
    const reclaimed = [];
    ledger2.subscribe((ev) => reclaimed.push(ev));
    try {
      const tenant = "tenant-waiter";
      await ledger1.declarePolicy(tenant, { maxConcurrent: 1, weight: 1 });
      const dead = await ledger1.acquire({ tenant, runnerId: "runner-dead", holder: "dead" });
      assert.equal((await ledger1.snapshot(tenant)).active, 1);

      const pending = ledger2.acquire({ tenant, runnerId: "runner-live", holder: "live", timeoutMs: 5_000 });
      pending.catch(() => {});
      await waitFor(async () => (await ledger2.snapshot(tenant)).waiting === 1, { label: "request queued on the live replica" });
      await sleep(60);
      assert.equal((await ledger1.snapshot(tenant)).waiting, 1, "still queued while the crashed slot is inside TTL");

      clock += 150; // past the 100ms TTL since the dead holder's heartbeat
      const liveLease = await within(pending, 3_000, "queued request admitted after the crashed slot expired");
      assert.equal(liveLease.runnerId, "runner-live");
      assert.notEqual(liveLease.slotId, dead.slotId);
      const snap = await ledger1.snapshot(tenant);
      assert.equal(snap.active, 1);
      assert.equal(snap.waiting, 0);
      assert.equal(snap.tenants[0].slots[0].runnerId, "runner-live");
      const ev = reclaimed.find((e) => e.kind === SLOT_RECLAIMED_EVENT);
      assert.ok(ev, "waiter poll emitted a reclaim event");
      assert.equal(ev.payload.slotId, dead.slotId);
      assert.equal(ev.payload.trigger, "admit_waiter");
      await liveLease.release();
      assert.equal((await ledger1.snapshot(tenant)).active, 0);
    } finally {
      await ledger1.close().catch(() => {});
      await ledger2.close().catch(() => {});
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── Injected clock: renew / expiry / manual sweep semantics ────────────────

test("injected clock: renew keeps a slot alive, an expired slot is never revived and is reclaimed once; TTL disabled keeps legacy slots", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    let clock = 1_000;
    const now = () => clock;
    const pool = new Pool({ connectionString: PG_URL, max: 4 });
    const ledger = createPostgresTenantQuotaLedger({ pool, schema, now, slotTtlMs: 100, heartbeatIntervalMs: 0 });
    const legacy = createPostgresTenantQuotaLedger({ pool, schema, now, slotTtlMs: null });
    await ledger.ensureSchema();
    const events = [];
    ledger.subscribe((ev) => events.push(ev));
    try {
      const tenant = "tenant-clock";
      await ledger.declarePolicy(tenant, { maxConcurrent: 1, weight: 1 });
      const lease = await ledger.acquire({ tenant, runnerId: "runner-a", holder: "holder-a" });
      assert.equal(lease.heartbeatAt, 1_000);
      assert.equal(lease.expiresAt, 1_100);
      assert.equal((await ledger.snapshot(tenant)).tenants[0].slots[0].expired, false);

      // Within TTL: manual renew refreshes the heartbeat and expiry.
      clock = 1_050;
      assert.equal(await lease.renew(), true);
      assert.equal(lease.heartbeatAt, 1_050);
      assert.equal(lease.expiresAt, 1_150);

      // 70ms after the renewal: still fresh → sweep reclaims nothing.
      clock = 1_120;
      assert.deepEqual(await ledger.reclaimExpired({ tenant }), { reclaimed: [], count: 0 });
      assert.equal((await ledger.snapshot(tenant)).active, 1);

      // 101ms after the renewal: expired. A late renew must NOT revive it.
      clock = 1_151;
      const expiredSnap = await ledger.snapshot(tenant);
      assert.equal(expiredSnap.tenants[0].slots[0].expired, true);
      assert.equal(await lease.renew(), false, "expired slot is not revived by a late heartbeat");
      assert.equal(lease.heartbeatAt, 1_050, "late renew did not move heartbeatAt");
      assert.equal((await ledger.snapshot(tenant)).active, 1, "expiry alone does not delete the row");

      // Explicit sweep reclaims it once with a structured record.
      const swept = await ledger.reclaimExpired({ tenant });
      assert.equal(swept.count, 1);
      const rec = swept.reclaimed[0];
      assert.equal(rec.kind, SLOT_RECLAIMED_EVENT);
      assert.equal(rec.slotId, lease.slotId);
      assert.equal(rec.tenant, tenant);
      assert.equal(rec.runnerId, "runner-a");
      assert.equal(rec.holder, "holder-a");
      assert.equal(rec.heartbeatAt, 1_050);
      assert.equal(rec.expiredAt, 1_150);
      assert.equal(rec.reclaimedAt, 1_151);
      assert.equal(rec.ttlMs, 100);
      assert.equal(rec.trigger, "manual");
      assert.equal(rec.reason, "heartbeat_ttl_expired");
      assert.equal(events.filter((e) => e.kind === SLOT_RECLAIMED_EVENT).length, 1);
      assert.equal((await ledger.snapshot(tenant)).active, 0);
      assert.equal((await ledger.reclaimExpired({ tenant })).count, 0, "sweep is idempotent");

      // Released/reclaimed slot ids cannot be freed twice.
      assert.equal(await ledger.release(lease.slotId), null);
      assert.equal(await lease.release(), true, "local lease release flag flips once");
      assert.equal(await lease.release(), false, "second local release is a no-op");
      assert.equal(await lease.renew(), false, "renew after release is false");

      const next = await ledger.acquire({ tenant, runnerId: "runner-b", holder: "holder-b" });
      assert.notEqual(next.slotId, lease.slotId, "new slot id is never the reclaimed one");
      await ledger.release(lease.slotId); // late old-id release must not free the new holder
      assert.equal((await ledger.snapshot(tenant)).active, 1);
      assert.equal((await ledger.snapshot(tenant)).tenants[0].slots[0].slotId, next.slotId);
      await next.release();

      // TTL disabled (legacy): the slot never expires and renew still works.
      const legacyLease = await legacy.acquire({ tenant: "tenant-legacy", runnerId: "runner-l", holder: "holder-l" });
      clock += 10_000_000;
      assert.equal((await legacy.reclaimExpired({ tenant: "tenant-legacy" })).count, 0);
      const legacySnap = await legacy.snapshot("tenant-legacy");
      assert.equal(legacySnap.slotTtlMs, null);
      assert.equal(legacySnap.active, 1);
      assert.equal(legacySnap.tenants[0].slots[0].expired, false);
      assert.equal(legacySnap.tenants[0].slots[0].expiresAt, null);
      assert.equal(await legacyLease.renew(), true);
      await legacyLease.release();
      assert.equal((await legacy.snapshot("tenant-legacy")).active, 0);
    } finally {
      await ledger.close().catch(() => {});
      await legacy.close().catch(() => {});
      await pool.end().catch(() => {});
    }
  });
});

// ── Migration: pre-heartbeat slots table is upgraded in place ──────────────

test("ensureSchema upgrades a pre-heartbeat slots table in place and backfills heartbeat_at from acquired_at", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async (schema) => {
    const pool = new Pool({ connectionString: PG_URL, max: 2 });
    const legacySlots = `${schema}.agent_runner_tenant_quota_slots`;
    try {
      // Old table shape (us-wxr-tenant-quota-shared, no heartbeat_at).
      await pool.query(`CREATE TABLE ${legacySlots} (
        slot_id TEXT PRIMARY KEY,
        tenant TEXT NOT NULL,
        runner_id TEXT NOT NULL,
        holder TEXT NOT NULL,
        acquired_at BIGINT NOT NULL
      )`);
      await pool.query(`INSERT INTO ${legacySlots} (slot_id, tenant, runner_id, holder, acquired_at) VALUES ('old-slot', 'tenant-old', 'runner-old', 'holder-old', 5000)`);

      let clock = 5050; // inside TTL (100ms) after acquired_at
      const ledger = createPostgresTenantQuotaLedger({ pool, schema, now: () => clock, slotTtlMs: 100, heartbeatIntervalMs: 0 });
      await ledger.ensureSchema();
      let snap = await ledger.snapshot("tenant-old");
      assert.equal(snap.active, 1);
      assert.equal(snap.tenants[0].slots[0].slotId, "old-slot");
      assert.equal(snap.tenants[0].slots[0].heartbeatAt, 5000, "heartbeat_at backfilled from acquired_at");
      assert.equal(snap.tenants[0].slots[0].expired, false);
      assert.equal((await ledger.reclaimExpired({ tenant: "tenant-old" })).count, 0);

      clock = 5200; // past TTL since the backfilled heartbeat
      snap = await ledger.snapshot("tenant-old");
      assert.equal(snap.tenants[0].slots[0].expired, true);
      const swept = await ledger.reclaimExpired({ tenant: "tenant-old" });
      assert.equal(swept.count, 1);
      assert.equal(swept.reclaimed[0].slotId, "old-slot");
      assert.equal(swept.reclaimed[0].heartbeatAt, 5000);
      assert.equal(swept.reclaimed[0].expiredAt, 5100);
      assert.equal((await ledger.snapshot("tenant-old")).active, 0);
      await ledger.close();
    } finally {
      await pool.end().catch(() => {});
    }
  });
});
