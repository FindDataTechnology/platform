// ── Shared ledger weighted tenant dispatch (us-wxr-tenant-weighted-shared)
//
// A1: two tenants declare weights 3:1 in the shared PostgreSQL ledger and keep
//     competing for admission round after round — the smooth weighted
//     round-robin schedule persisted in the ledger yields a 3:1 sequence of
//     winners (not plain FIFO 1:1).
// A2: default weight (1) degenerates to fair round-robin (no tenant starved);
//     after a tenant's weight is updated the next rounds dispatch by the new
//     weight.
//
// Drives the real ledger arbitration directly (enqueue + tryAdmitWaiter +
// release) so the winner sequence is deterministic. Without a reachable PG the
// tests skip with the reason — never fake a pass.
//
//   node --test agent-runner/test/tenant-weighted-shared.test.mjs

import assert from "node:assert/strict";
import { userInfo } from "node:os";
import { test } from "node:test";
import pg from "pg";

import { createPostgresTenantQuotaLedger } from "../tenant-quota-ledger.mjs";

const { Client, Pool } = pg;

async function probeWritableSchema(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_500 });
  const probe = `agent_runner_tw_probe_${process.pid}_${Date.now().toString(36)}`;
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
  const schema = `ar_tw_test_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const admin = new Pool({ connectionString: PG_URL, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({ connectionString: PG_URL, max: 4 });
  const ledger = createPostgresTenantQuotaLedger({ pool, schema });
  try {
    await ledger.ensureSchema();
    return await fn({ schema, ledger, pool });
  } finally {
    await ledger.close().catch(() => {});
    await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

// One competition round: both tenants enqueue a fresh waiter while both have
// free quota (max_concurrent=1, no held slots), then the pollers try to admit
// their own head waiter in tenant order. Only the SWRR winner is admitted;
// the loser returns queued (scope=weighted) and its waiter is cancelled.
async function runRounds(ledger, tenants, rounds) {
  const winners = [];
  for (let round = 0; round < rounds; round += 1) {
    const waiters = [];
    for (const tenant of tenants) {
      waiters.push({ tenant, ...(await ledger.enqueue({ tenant, runnerId: "runner-1", holder: `${tenant}-r${round}` })) });
    }
    let winner = null;
    for (const w of waiters) {
      if (winner) break;
      const res = await ledger.tryAdmitWaiter({ waiterId: w.waiterId });
      if (res.admitted) {
        assert.equal(res.slot.tenant, w.tenant, "admitted slot belongs to the polling waiter's tenant");
        winner = w.tenant;
        await ledger.release(res.slot.slotId);
      } else {
        assert.equal(res.reason, "queued", `non-winner must stay queued (got ${JSON.stringify(res)})`);
      }
    }
    assert.ok(winner, `round ${round}: exactly one tenant must win admission`);
    winners.push(winner);
    for (const w of waiters) {
      if (w.tenant !== winner) await ledger.cancelWaiter(w.waiterId, "cancelled");
    }
  }
  return winners;
}

function tally(winners, tenants) {
  const counts = Object.fromEntries(tenants.map((t) => [t, 0]));
  for (const w of winners) counts[w] += 1;
  return counts;
}

test("A1: weights 3:1 on the shared ledger admit a 3:1 smooth weighted round-robin, not FIFO 1:1", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async ({ ledger }) => {
    const tenants = ["tenant-heavy", "tenant-light"];
    await ledger.declarePolicy("tenant-heavy", { maxConcurrent: 1, weight: 3 });
    await ledger.declarePolicy("tenant-light", { maxConcurrent: 1, weight: 1 });

    const winners = await runRounds(ledger, tenants, 12);
    const counts = tally(winners, tenants);
    assert.deepEqual(counts, { "tenant-heavy": 9, "tenant-light": 3 }, `expected 3:1 over 12 rounds, got ${JSON.stringify(winners)}`);
    // No 8-in-a-row starvation: the light tenant appears once per weight cycle.
    const firstFour = tally(winners.slice(0, 4), tenants);
    assert.deepEqual(firstFour, { "tenant-heavy": 3, "tenant-light": 1 });
  });
});

test("A2: default weight 1 is fair round-robin; updating a tenant weight takes effect on the next rounds", { skip: PG_URL ? false : NO_PG_REASON }, async () => {
  await withLedgerSchema(async ({ ledger }) => {
    const tenants = ["tenant-x", "tenant-y"];
    // No explicit weight → default 1 (fair, neither tenant starved).
    await ledger.declarePolicy("tenant-x", { maxConcurrent: 1 });
    await ledger.declarePolicy("tenant-y", { maxConcurrent: 1 });

    const fair = tally(await runRounds(ledger, tenants, 8), tenants);
    assert.deepEqual(fair, { "tenant-x": 4, "tenant-y": 4 }, "default weight 1 must alternate fairly");

    // Weight update (explicit force) takes effect on the following rounds.
    const updated = await ledger.declarePolicy("tenant-y", { maxConcurrent: 1, weight: 3, force: true });
    assert.equal(updated.overridden, true);
    const weighted = tally(await runRounds(ledger, tenants, 8), tenants);
    assert.deepEqual(weighted, { "tenant-x": 2, "tenant-y": 6 }, "updated weight 1:3 must drive the next 8 rounds");
  });
});
