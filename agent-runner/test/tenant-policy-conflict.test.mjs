// ── Shared tenant quota policy conflict detection (us-wxr-tenant-policy-conflict)
//
// A1: the ledger already holds a policy for a tenant; another replica declares
//     a different max_concurrent or weight — the declaration is rejected with
//     the structured code POLICY_CONFLICT, the ledger policy keeps its old
//     value (never silently overwritten), the conflict is recorded; only an
//     explicit force override updates the policy.
// A2: an identical declaration is idempotent (unchanged: true, no conflict
//     record); a conflicting declaration is visible in the ledger snapshot and
//     emitted as a tenant_policy_conflict event by TenantFairQueue.
//
// Needs a real PostgreSQL: isolated schema per test, dropped afterwards.
// Without a reachable PG the tests skip with the reason — never fake a pass.
//
//   node --test agent-runner/test/tenant-policy-conflict.test.mjs

import assert from "node:assert/strict";
import { userInfo } from "node:os";
import { test } from "node:test";
import pg from "pg";

import { TenantFairQueue } from "../scheduler.js";
import { TENANT_POLICY_CONFLICT, createPostgresTenantQuotaLedger } from "../tenant-quota-ledger.mjs";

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

async function probeWritableSchema(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_500 });
  const probe = `agent_runner_pc_probe_${process.pid}_${Date.now().toString(36)}`;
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
  const schema = `ar_pc_test_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool1 = new Pool({ connectionString: PG_URL, max: 4 });
  const pool2 = new Pool({ connectionString: PG_URL, max: 4 });
  const ledger1 = createPostgresTenantQuotaLedger({ pool: pool1, schema });
  const ledger2 = createPostgresTenantQuotaLedger({ pool: pool2, schema });
  try {
    await ledger1.ensureSchema();
    return await fn({ schema, ledger1, ledger2, pool1, pool2 });
  } finally {
    await ledger1.close().catch(() => {});
    await ledger2.close().catch(() => {});
    await pool1.end().catch(() => {});
    await pool2.end().catch(() => {});
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

test("A1: conflicting policy declaration is rejected with POLICY_CONFLICT and never overwrites the ledger; force overrides", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async ({ ledger1, ledger2 }) => {
    const first = await ledger1.declarePolicy("tenant-a", { maxConcurrent: 2, weight: 1, runnerId: "runner-1" });
    assert.equal(first.maxConcurrent, 2);
    assert.equal(first.weight, 1);

    // Another replica declares a different max_concurrent → structured conflict, no overwrite.
    let err = null;
    try {
      await ledger2.declarePolicy("tenant-a", { maxConcurrent: 4, weight: 1, runnerId: "runner-2" });
    } catch (e) {
      err = e;
    }
    assert.ok(err, "conflicting declaration must reject");
    assert.equal(err.code, TENANT_POLICY_CONFLICT);
    assert.equal(err.tenant, "tenant-a");
    assert.deepEqual(err.existing, { maxConcurrent: 2, weight: 1 });
    assert.deepEqual(err.requested, { maxConcurrent: 4, weight: 1 });
    assert.equal(err.conflict.requested.maxConcurrent, 4);

    const afterMax = await ledger1.readPolicy("tenant-a");
    assert.deepEqual({ maxConcurrent: afterMax.maxConcurrent, weight: afterMax.weight }, { maxConcurrent: 2, weight: 1 }, "ledger policy unchanged after max conflict");

    // Weight-only mismatch is also a conflict.
    let err2 = null;
    try {
      await ledger2.declarePolicy("tenant-a", { maxConcurrent: 2, weight: 3, runnerId: "runner-2" });
    } catch (e) {
      err2 = e;
    }
    assert.ok(err2, "weight conflict must reject");
    assert.equal(err2.code, TENANT_POLICY_CONFLICT);
    assert.deepEqual(err2.existing, { maxConcurrent: 2, weight: 1 });
    assert.deepEqual(err2.requested, { maxConcurrent: 2, weight: 3 });

    const afterWeight = await ledger1.readPolicy("tenant-a");
    assert.deepEqual({ maxConcurrent: afterWeight.maxConcurrent, weight: afterWeight.weight }, { maxConcurrent: 2, weight: 1 }, "ledger policy unchanged after weight conflict");

    // Conflicts are recorded, not silent.
    const recorded = ledger2.listPolicyConflicts("tenant-a");
    assert.equal(recorded.length, 2);
    const weightConflict = recorded.find((c) => c.requested.weight === 3);
    assert.ok(weightConflict, "weight conflict recorded");
    assert.equal(weightConflict.existing.maxConcurrent, 2);
    assert.equal(weightConflict.runnerId, "runner-2");

    // Explicit override is the only way to change the ledger policy.
    const forced = await ledger1.declarePolicy("tenant-a", { maxConcurrent: 4, weight: 2, force: true, runnerId: "runner-1" });
    assert.equal(forced.overridden, true);
    assert.equal(forced.maxConcurrent, 4);
    assert.equal(forced.weight, 2);
    assert.deepEqual(forced.previous, { maxConcurrent: 2, weight: 1 });
    const afterForce = await ledger2.readPolicy("tenant-a");
    assert.deepEqual({ maxConcurrent: afterForce.maxConcurrent, weight: afterForce.weight }, { maxConcurrent: 4, weight: 2 });
  });
});

test("A2: identical declaration is idempotent; conflicts surface in snapshot and as a tenant_policy_conflict event", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async ({ ledger1, ledger2 }) => {
    await ledger1.declarePolicy("tenant-b", { maxConcurrent: 2, weight: 1, runnerId: "runner-1" });

    // Same declaration from another replica is idempotent and records no conflict.
    const same = await ledger2.declarePolicy("tenant-b", { maxConcurrent: 2, weight: 1, runnerId: "runner-2" });
    assert.equal(same.unchanged, true);
    assert.equal(same.maxConcurrent, 2);
    assert.equal(same.weight, 1);
    assert.equal(ledger1.listPolicyConflicts("tenant-b").length, 0);

    // A scheduler queue with a different local policy syncs → conflict event.
    const events = [];
    const queue = new TenantFairQueue({ capacity: 4, ledger: ledger2, runnerId: "runner-2", onEvent: (ev) => events.push(ev) });
    try {
      queue.declare("tenant-b", { maxConcurrent: 6, weight: 1 });
      await waitFor(() => events.some((ev) => ev.kind === "tenant_policy_conflict"), { label: "tenant_policy_conflict event" });
      const ev = events.find((e) => e.kind === "tenant_policy_conflict");
      assert.equal(ev.payload.tenant, "tenant-b");
      assert.equal(ev.payload.code, TENANT_POLICY_CONFLICT);
      assert.deepEqual(ev.payload.existing, { maxConcurrent: 2, weight: 1 });
      assert.deepEqual(ev.payload.requested, { maxConcurrent: 6, weight: 1 });
    } finally {
      await queue.close();
    }

    // Ledger still holds the original policy and the conflict is visible in snapshot.
    const stored = await ledger1.readPolicy("tenant-b");
    assert.deepEqual({ maxConcurrent: stored.maxConcurrent, weight: stored.weight }, { maxConcurrent: 2, weight: 1 });
    const snap = await ledger1.snapshot("tenant-b");
    assert.ok(snap.policyConflicts.length >= 1, "snapshot exposes recorded policy conflicts");
    assert.equal(snap.policyConflicts[0].tenant, "tenant-b");
    assert.deepEqual(snap.policyConflicts[0].existing, { maxConcurrent: 2, weight: 1 });
    assert.deepEqual(snap.policyConflicts[0].requested, { maxConcurrent: 6, weight: 1 });
  });
});
