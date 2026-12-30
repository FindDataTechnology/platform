// ── Shared-ledger queue wakeup + polling backoff (us-wxr-tenant-queue-wakeup)
//
// A1: two ledger replicas share one REAL PostgreSQL schema; request A queues
//     on replica-2 while replica-1 holds the only tenant slot. Once A has
//     backed off onto a long poll timer, replica-1 releases the slot: the
//     release publishes PostgreSQL NOTIFY, replica-2's LISTEN connection wakes
//     A, and A is granted the slot in well under the pending timer's remaining
//     delay (quantified latency + wakeup/notification counters). A second
//     waiter with NO release event at all (slot row removed out-of-band, no
//     NOTIFY) still gets admitted through the adaptive poll timer — it never
//     hangs waiting for an event.
// A2: a waiter queued for a full timeout window with no release event polls
//     with exponential backoff: the SQL poll-probe count observed on the pool
//     is far below a fixed 25 ms poller over the same window, while the
//     TENANT_QUEUE_TIMEOUT rejection still lands on time and leaves no
//     residual waiter (ledger state timed_out, waiting=0, later release cannot
//     admit it).
//
// The PG cases probe AGENT_RUNNER_TENANT_QUOTA_PG_URL (or FLOTILLA_PG_URL),
// else the local `agent_runner_test` database, create an isolated schema per
// run and drop it. Without a reachable PG they skip with the reason — never
// fake a pass.
//
//   node --test agent-runner/test/tenant-queue-wakeup.test.mjs

import assert from "node:assert/strict";
import { userInfo } from "node:os";
import { test } from "node:test";
import pg from "pg";

import { TENANT_QUEUE_TIMEOUT, TENANT_QUOTA_LEDGER_TABLES, createPostgresTenantQuotaLedger } from "../tenant-quota-ledger.mjs";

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
  const probe = `agent_runner_qw_probe_${process.pid}_${Date.now().toString(36)}`;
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
  const schema = `ar_qw_test_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 2 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  try {
    return await fn(schema, admin);
  } finally {
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

// Count the SQL poll probes issued by the waiter loop: every tryAdmitWaiter()
// attempt starts with this exact waiter-state SELECT, so the counter is an
// external, pool-level measurement (independent of the ledger's own stats).
const WAITER_PROBE_SQL_RE = /SELECT waiter_id, tenant, runner_id, holder, state FROM/;

function instrumentPool(pool) {
  let pollQueries = 0;
  const wrapped = {
    options: pool.options,
    connect: (...args) => pool.connect(...args),
    query: (...args) => {
      const text = typeof args[0] === "string" ? args[0] : args[0]?.text ?? "";
      if (WAITER_PROBE_SQL_RE.test(text)) pollQueries += 1;
      return pool.query(...args);
    },
    end: (...args) => pool.end(...args),
  };
  return { pool: wrapped, polls: () => pollQueries };
}

// ── A1: NOTIFY wakeup latency + no-event polling fallback ──────────────────

test("A1: replica release wakes a backed-off waiter via PostgreSQL NOTIFY (quantified latency); polling still admits with no event", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  await withLedgerSchema(async (schema, admin) => {
    const tenant = "tenant-wakeup";
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const instrumented = instrumentPool(pool2);
    const quiet = { warn() {} };
    // A large backoff cap proves the fast admission below comes from the
    // event wakeup, not from a lucky poll tick.
    const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, pollIntervalMs: 25, maxPollIntervalMs: 10_000, log: quiet });
    const ledger2 = createPostgresTenantQuotaLedger({ pool: instrumented.pool, schema, pollIntervalMs: 25, maxPollIntervalMs: 10_000, log: quiet });
    let fallbackLedger = null;
    const controllers = [];
    const leases = [];
    await ledger1.ensureSchema();
    try {
      await ledger1.declarePolicy(tenant, { maxConcurrent: 1, weight: 1 });
      const held = await ledger1.acquire({ tenant, runnerId: "runner-1", holder: "holder-A" });
      leases.push(held);
      assert.equal((await ledger2.snapshot(tenant)).active, 1);

      const c1 = new AbortController();
      controllers.push(c1);
      const waitPromise = ledger2.acquire({ tenant, runnerId: "runner-2", holder: "waiter-B", timeoutMs: 8_000, signal: c1.signal });
      waitPromise.catch(() => {});
      await waitFor(async () => (await ledger2.snapshot(tenant)).waiting === 1, { label: "waiter B queued in shared ledger" });

      // Let the adaptive poller back off: after the 5th attempt its next timer
      // is ≥400 ms away, so without the NOTIFY wakeup admission would be slow.
      await waitFor(() => ledger2.stats().polls >= 5, { timeoutMs: 3_000, label: "waiter backed off to fifth poll" });
      await sleep(40);
      const statsBefore = ledger2.stats();
      assert.equal(statsBefore.listenerConnected, true, "replica-2 LISTEN connection is active while a waiter is queued");
      assert.equal(statsBefore.notificationsReceived, 0, "no release happened yet");
      const pollsBeforeRelease = instrumented.polls();
      const releaseAt = Date.now();
      assert.equal(await held.release(), true, "replica-1 released its slot");
      const granted = await within(waitPromise, 1_500, "waiter B granted the released slot");
      const latencyMs = Date.now() - releaseAt;
      leases.push(granted);
      assert.equal(granted.holder, "waiter-B");
      const statsAfter = ledger2.stats();
      const pollsAfterRelease = instrumented.polls() - pollsBeforeRelease;
      assert.ok(latencyMs < 250, `waiter woken by the release event was granted promptly (${latencyMs}ms < 250ms, pending poll timer was ~400ms away)`);
      assert.ok(statsAfter.wakeups >= 1, "waiter woke on the NOTIFY event");
      assert.ok(statsAfter.notificationsReceived >= 1, "replica-2 received the release NOTIFY");
      assert.ok(ledger1.stats().notificationsSent >= 1, "replica-1 sent a release NOTIFY");
      assert.ok(pollsAfterRelease <= 2, `wakeup needed at most an immediate recheck poll (delta=${pollsAfterRelease})`);
      t.diagnostic(`notify wakeup: latency=${latencyMs}ms polls=${instrumented.polls()} wakeups=${statsAfter.wakeups} notifications=${statsAfter.notificationsReceived}`);

      // ── No event: the slot is freed out-of-band (no NOTIFY at all). The
      //    waiter must still be admitted by its adaptive poll timer.
      assert.equal(await granted.release(), true);
      await waitFor(async () => (await ledger2.snapshot(tenant)).active === 0, { label: "granted slot returned" });

      fallbackLedger = createPostgresTenantQuotaLedger({ pool: pool2, schema, pollIntervalMs: 20, maxPollIntervalMs: 120, log: quiet });
      const held2 = await ledger1.acquire({ tenant, runnerId: "runner-1", holder: "holder-A2" });
      leases.push(held2);
      const c2 = new AbortController();
      controllers.push(c2);
      const fallbackPromise = fallbackLedger.acquire({ tenant, runnerId: "runner-2", holder: "waiter-C", timeoutMs: 5_000, signal: c2.signal });
      fallbackPromise.catch(() => {});
      await waitFor(async () => (await ledger2.snapshot(tenant)).waiting === 1, { label: "no-event waiter queued" });
      await waitFor(() => fallbackLedger.stats().polls >= 4, { timeoutMs: 2_000, label: "no-event waiter backed off on poll timers" });
      const fallbackStarted = Date.now();
      await admin.query(`DELETE FROM "${schema}"."${TENANT_QUOTA_LEDGER_TABLES.slots}" WHERE tenant = $1 AND holder = $2`, [tenant, "holder-A2"]);
      const fallbackLease = await within(fallbackPromise, 3_000, "polling admits the waiter without any NOTIFY event");
      leases.push(fallbackLease);
      const fallbackElapsed = Date.now() - fallbackStarted;
      assert.equal(fallbackLease.holder, "waiter-C");
      assert.equal(fallbackLedger.stats().notificationsReceived, 0, "no NOTIFY event reached the no-event waiter");
      assert.equal(fallbackLedger.stats().wakeups, 0, "admission came from the poll timer, not a wakeup");
      assert.ok(fallbackLedger.stats().polls >= 4, `waiter kept polling via backoff timers (polls=${fallbackLedger.stats().polls})`);
      t.diagnostic(`no-event fallback: admitted in ${fallbackElapsed}ms via ${fallbackLedger.stats().polls} polls, 0 notifications`);
    } finally {
      for (const c of controllers) c.abort();
      if (fallbackLedger) await fallbackLedger.close().catch(() => {});
      await ledger1.close().catch(() => {});
      await ledger2.close().catch(() => {});
      await Promise.allSettled(leases.map((l) => l.release()));
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});

// ── A2: exponential backoff query budget + punctual timeout ─────────────────

test("A2: queued waiter polls with exponential backoff (far fewer queries than fixed 25ms), timeout still rejects punctually with no residual waiter", { skip: PG_URL ? false : NO_PG_REASON }, async (t) => {
  await withLedgerSchema(async (schema) => {
    const tenant = "tenant-backoff";
    const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
    const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
    const instrumented = instrumentPool(pool2);
    const quiet = { warn() {} };
    const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema, log: quiet });
    const ledger2 = createPostgresTenantQuotaLedger({ pool: instrumented.pool, schema, log: quiet });
    const leases = [];
    await ledger1.ensureSchema();
    try {
      // Production defaults: 25 ms initial poll, exponential backoff capped at 1 s.
      assert.equal(ledger2.pollIntervalMs, 25);
      assert.equal(ledger2.maxPollIntervalMs, 1_000);
      await ledger1.declarePolicy(tenant, { maxConcurrent: 1, weight: 1 });
      const held = await ledger1.acquire({ tenant, runnerId: "runner-1", holder: "holder-A" });
      leases.push(held);

      const TIMEOUT_MS = 900;
      const startedAt = Date.now();
      const queued = ledger2.acquire({ tenant, runnerId: "runner-2", holder: "waiter-timeout", timeoutMs: TIMEOUT_MS });
      queued.catch(() => {});
      const err = await within(
        queued.then(
          () => null,
          (e) => e,
        ),
        4_000,
        "TENANT_QUEUE_TIMEOUT rejection",
      );
      const elapsed = Date.now() - startedAt;
      assert.ok(err, "queued waiter was rejected");
      assert.equal(err.code, TENANT_QUEUE_TIMEOUT);
      assert.equal(err.tenant, tenant);
      assert.equal(err.timeoutMs, TIMEOUT_MS);
      assert.ok(elapsed >= TIMEOUT_MS - 30, `rejected no earlier than the declared timeout (elapsed ${elapsed}ms)`);
      assert.ok(elapsed <= TIMEOUT_MS + 300, `rejected punctually near the declared timeout (elapsed ${elapsed}ms <= ${TIMEOUT_MS + 300}ms)`);

      const stats = ledger2.stats();
      const pollQueries = instrumented.polls();
      const fixed25msQueries = Math.floor(elapsed / 25);
      assert.equal(pollQueries, stats.polls, "SQL-level poll probe count matches the ledger's poll attempts");
      assert.equal(stats.wakeups, 0, "no release event occurred during the wait");
      assert.equal(stats.notificationsReceived, 0, "no NOTIFY reached the waiter");
      assert.ok(pollQueries <= 10, `bounded poll attempts with backoff (${pollQueries} <= 10)`);
      assert.ok(pollQueries * 3 <= fixed25msQueries, `backoff queries (${pollQueries}) significantly below fixed 25ms polling (~${fixed25msQueries})`);
      assert.equal(ledger2.stats().listenerConnected, false, "LISTEN connection is released once no waiter remains");

      // Timeout semantics preserved: waiter terminal 'timed_out', nothing left waiting.
      const rows = await ledger1.listWaiters(tenant);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].state, "timed_out");
      assert.equal((await ledger1.listWaiters(tenant, { state: "waiting" })).length, 0);
      const snap = await ledger1.snapshot(tenant);
      assert.equal(snap.waiting, 0);
      assert.equal(snap.active, 1);

      // A later release must never admit the timed-out waiter.
      assert.equal(await held.release(), true);
      await sleep(200);
      const after = await ledger1.snapshot(tenant);
      assert.equal(after.active, 0);
      assert.equal(after.waiting, 0);
      t.diagnostic(
        `backoff: timeout=${TIMEOUT_MS}ms elapsed=${elapsed}ms pollQueries=${pollQueries} fixed25ms≈${fixed25msQueries} reduction=${(fixed25msQueries / Math.max(1, pollQueries)).toFixed(1)}x`,
      );
    } finally {
      await ledger1.close().catch(() => {});
      await ledger2.close().catch(() => {});
      await Promise.allSettled(leases.map((l) => l.release()));
      await pool1.end().catch(() => {});
      await pool2.end().catch(() => {});
    }
  });
});
