// flotilla Postgres compatibility layer: same four states, same fence, no server.
// Run: node --test agent-runner/test/flotilla-store-pg.test.mjs
//
// Task 2.3 has two halves. The IMPLEMENTATION half is this file: the pg-backed
// store speaks the same six operations as the sqlite store, and the four-state
// lease machine + stale-owner fence run through the REAL createPostgresStore
// code against a fake pg client (a transport stub, not a second store). The
// ENVIRONMENT half — CREATE TABLE on the live PG host and the same suite against
// a real server — stays in flotilla-store.test.mjs, skipped unless
// FLOTILLA_PG_URL is supplied. A fake client can pin the SQL contract; it must
// never be reported as "the PG lane is live".

import assert from "node:assert/strict";
import { test } from "node:test";

import { createLeaseBinding } from "../flotilla/lease-binding.mjs";
import {
  createPgStore,
  createPostgresStore,
  flotillaSessionIdFor,
  sessionKey,
} from "../flotilla/store.mjs";

const ADDR = "platform|cell:0123456789abcdef|wave:pg|task#1";
const KEY = { tenantId: "tenant-pg", cellId: "0123456789abcdef", taskAddress: ADDR };

/**
 * A fake pg Pool that implements exactly the SQL shapes createPostgresStore
 * emits. Anything else throws, so a future query added to the store fails the
 * test instead of silently passing through a permissive stub.
 */
function fakePgPool() {
  const rows = new Map(); // tenant\0cell\0address → row
  const calls = [];
  const pk = (tenant, cell, address) => `${tenant}\u0000${cell}\u0000${address}`;
  const clone = (row) => (row ? { ...row } : null);

  const pool = {
    calls,
    async query(text, params = []) {
      const sql = String(text).trim();
      calls.push({ text: sql, params });

      if (/^CREATE (TABLE|INDEX)/i.test(sql)) return { rows: [], rowCount: 0 };

      if (/^SELECT \* FROM \S+ WHERE tenant_id = \$1 AND cell_id = \$2 AND task_address = \$3$/i.test(sql)) {
        const [tenant, cell, address] = params;
        const row = rows.get(pk(tenant, cell, address));
        return { rows: row ? [clone(row)] : [], rowCount: row ? 1 : 0 };
      }

      if (/^SELECT \* FROM \S+ WHERE tenant_id = \$1 AND cell_id = \$2 ORDER BY updated_at$/i.test(sql)) {
        const [tenant, cell] = params;
        const out = [...rows.values()].filter((r) => r.tenant_id === tenant && r.cell_id === cell);
        out.sort((a, b) => a.updated_at - b.updated_at);
        return { rows: out.map(clone), rowCount: out.length };
      }

      if (/^SELECT \* FROM \S+ WHERE tenant_id = \$1 ORDER BY updated_at$/i.test(sql)) {
        const [tenant] = params;
        const out = [...rows.values()].filter((r) => r.tenant_id === tenant);
        out.sort((a, b) => a.updated_at - b.updated_at);
        return { rows: out.map(clone), rowCount: out.length };
      }

      // pruneSessions: SELECT/DELETE ... WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < $1
      if (/^(SELECT|DELETE) .*FROM \S+ WHERE \(status = 'closed' OR status = 'interrupted'\) AND updated_at < \$1/i.test(sql)) {
        const [threshold] = params;
        const hit = [...rows.entries()].filter(([, r]) => (r.status === "closed" || r.status === "interrupted") && Number(r.updated_at) < Number(threshold));
        if (/^SELECT/i.test(sql)) return { rows: hit.map(([, r]) => ({ tenant_id: r.tenant_id, cell_id: r.cell_id, task_address: r.task_address })), rowCount: hit.length };
        for (const [k] of hit) rows.delete(k);
        return { rows: [], rowCount: hit.length };
      }

      // INSERT ... ON CONFLICT ... WHERE EXCLUDED.lease_version > table.lease_version
      if (/^INSERT INTO/i.test(sql)) {
        const p = params;
        const key = pk(p[0], p[1], p[2]);
        const current = rows.get(key);
        if (current && !(Number(p[7]) > Number(current.lease_version))) {
          return { rows: [], rowCount: 0 };
        }
        const row = {
          tenant_id: p[0],
          cell_id: p[1],
          task_address: p[2],
          flotilla_session_id: p[3],
          acpx_record_id: p[4],
          acp_session_id: p[5],
          lease_id: p[6],
          lease_version: p[7],
          heartbeat_ts: p[8],
          status: p[9],
          event_log_ptr: p[10],
          record_json: p[11],
          created_at: p[12],
          updated_at: p[13],
          close_reason: current?.close_reason ?? null,
        };
        rows.set(key, row);
        return { rows: [clone(row)], rowCount: 1 };
      }

      // allowEqual transition: UPDATE ... SET ... lease_version = $6 ... AND lease_version = $10
      if (/^UPDATE \S+ SET status = \$1/i.test(sql)) {
        const [status, recordJson, updatedAt, heartbeatTs, closeReason, version, tenant, cell, address, leaseVersion] = params;
        const key = pk(tenant, cell, address);
        const row = rows.get(key);
        if (!row || Number(row.lease_version) !== Number(leaseVersion)) return { rows: [], rowCount: 0 };
        Object.assign(row, {
          status,
          record_json: recordJson,
          updated_at: updatedAt,
          heartbeat_ts: heartbeatTs,
          close_reason: closeReason,
          lease_version: version,
        });
        return { rows: [clone(row)], rowCount: 1 };
      }

      if (/^DELETE FROM/i.test(sql)) {
        const [tenant, cell, address] = params;
        const deleted = rows.delete(pk(tenant, cell, address));
        return { rows: [], rowCount: deleted ? 1 : 0 };
      }

      // pruneSessions dry-run: SELECT tenant_id, cell_id, task_address WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < $1
      if (/^SELECT tenant_id, cell_id, task_address FROM .+ WHERE \(status = 'closed' OR status = 'interrupted'\) AND updated_at < \$\d+$/i.test(sql)) {
        const [threshold] = params;
        const out = [...rows.values()].filter((r) => (r.status === 'closed' || r.status === 'interrupted') && Number(r.updated_at) < Number(threshold));
        return { rows: out.map((r) => ({ tenant_id: r.tenant_id, cell_id: r.cell_id, task_address: r.task_address })), rowCount: out.length };
      }

      // pruneSessions actual: DELETE WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < $1
      if (/^DELETE FROM .+ WHERE \(status = 'closed' OR status = 'interrupted'\) AND updated_at < \$\d+$/i.test(sql)) {
        const [threshold] = params;
        let deleted = 0;
        for (const [key, row] of rows.entries()) {
          if ((row.status === 'closed' || row.status === 'interrupted') && Number(row.updated_at) < Number(threshold)) {
            rows.delete(key);
            deleted++;
          }
        }
        return { rows: [], rowCount: deleted };
      }

      throw new Error(`fake pg pool: unhandled SQL shape: ${sql.slice(0, 120)}`);
    },
    async end() {},
  };
  return pool;
}

test("createPgStore is the same function as createPostgresStore, not a second backend", () => {
  assert.equal(createPgStore, createPostgresStore);
});

test("ensureSchema creates the schema-qualified table and the three indexes", async () => {
  const pool = fakePgPool();
  const store = createPgStore({ pool, schema: "fd_open_data" });
  await store.ensureSchema();
  assert.equal(store.kind, "postgres");
  assert.equal(store.table, "fd_open_data.flotilla_sessions");
  const ddl = pool.calls.map((c) => c.text).join("\n");
  assert.match(ddl, /CREATE TABLE IF NOT EXISTS fd_open_data\.flotilla_sessions/);
  assert.match(ddl, /PRIMARY KEY \(tenant_id, cell_id, task_address\)/);
  assert.equal(pool.calls.filter((c) => /^CREATE INDEX/i.test(c.text)).length, 3);
  // No DDL statement still targets the unqualified table (a schema leak would
  // create a second table in public and the fence would guard the wrong one).
  assert.doesNotMatch(ddl, /CREATE TABLE IF NOT EXISTS flotilla_sessions/);
});

test("postgres fake client: the four states flow through the real adapter code", async () => {
  let now = 1_000;
  const pool = fakePgPool();
  const store = createPgStore({ pool, now: () => now });
  const lease = createLeaseBinding(store, { now: () => now, host: "host-a" });

  const bound = await lease.bindSessionToLease(KEY, {
    leaseId: "lease-pg-1",
    leaseVersion: 1,
    record: {
      acpSessionId: "acp-pg-1",
      acpxRecordId: "rec-pg-1",
      eventLogPointer: "flotilla-events/pg.jsonl",
      cwd: "/work/pg-task",
    },
  });
  assert.equal(bound.ok, true);
  assert.equal(bound.record.status, "active");
  assert.equal(bound.record.acpSessionId, "acp-pg-1");
  assert.equal(bound.record.flotillaSessionId, flotillaSessionIdFor(KEY));
  assert.equal(bound.resumePlan.resume, true);

  now = 2_000;
  const beat = await lease.heartbeat(KEY, { leaseId: "lease-pg-1", leaseVersion: 1 });
  assert.equal(beat.ok, true);
  assert.equal(beat.record.heartbeatTs, 2_000);

  now = 3_000;
  const expired = await lease.onLeaseExpired(KEY, { leaseId: "lease-pg-1" });
  assert.equal(expired.ok, true);
  assert.equal(expired.record.status, "interrupted");
  assert.equal(expired.record.acpSessionId, "acp-pg-1");
  assert.equal(expired.record.eventLogPointer, "flotilla-events/pg.jsonl");
  assert.equal(expired.resumePlan.resume, true);

  now = 4_000;
  const taken = await lease.onLeaseTakenOver(KEY, { leaseId: "lease-pg-2", leaseVersion: 2, host: "host-b" });
  assert.equal(taken.ok, true);
  assert.equal(taken.record.status, "resumed");
  assert.equal(taken.record.host, "host-b");
  assert.equal(taken.record.leaseVersion, 2);
  assert.equal(taken.resumePlan.acpSessionId, "acp-pg-1");

  // Fencing after takeover: the old holder id is refused before any SQL write.
  const late = await lease.heartbeat(KEY, { leaseId: "lease-pg-1", leaseVersion: 1 });
  assert.equal(late.ok, false);
  assert.equal(late.code, "not_holder");
  assert.equal(late.holder, "lease-pg-2");

  // ... and a forged holder id still loses on the version fence.
  const forged = await lease.heartbeat(KEY, { leaseId: "lease-pg-2", leaseVersion: 1 });
  assert.equal(forged.ok, false);
  assert.equal(forged.code, "stale_owner");
  assert.equal(forged.current.leaseVersion, 2);
  assert.equal((await store.getSession(KEY)).leaseVersion, 2, "the stale beat must not have landed");

  const closed = await lease.onLeaseClosed(KEY, { leaseId: "lease-pg-2", reason: "turn_merged" });
  assert.equal(closed.ok, true);
  assert.equal(closed.record.status, "closed");
  assert.equal(closed.record.closeReason, "turn_merged");

  const closedAgain = await lease.onLeaseClosed(KEY, { leaseId: "lease-pg-2", reason: "turn_merged" });
  assert.equal(closedAgain.unchanged, true, "closing twice is idempotent");
});

test("postgres fake client: equal versions are refused, stale writes change no row", async () => {
  const pool = fakePgPool();
  const store = createPgStore({ pool, now: () => 5_000 });

  const first = await store.upsertSession(KEY, { acpSessionId: "pg-1", leaseId: "l1", host: "host-a" }, 1);
  assert.equal(first.ok, true);

  const tie = await store.upsertSession(KEY, { acpSessionId: "tie" }, 1);
  assert.equal(tie.ok, false);
  assert.equal(tie.code, "stale_owner");
  assert.equal(tie.current.leaseVersion, 1);

  const moved = await store.upsertSession(KEY, { acpSessionId: "pg-2", leaseId: "l2", host: "host-b" }, 2);
  assert.equal(moved.ok, true);

  const stale = await store.upsertSession(KEY, { acpSessionId: "late", leaseId: "l1", host: "host-a" }, 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "stale_owner");
  assert.equal(stale.current.leaseVersion, 2);
  assert.equal(stale.current.host, "host-b");
  assert.equal((await store.getSession(KEY)).acpSessionId, "pg-2", "the late write must not land");

  // allowEqual keeps the version but still fences an older owner.
  const interrupted = await store.upsertSession(KEY, { status: "interrupted" }, 2, { allowEqual: true });
  assert.equal(interrupted.ok, true);
  assert.equal(interrupted.record.leaseVersion, 2);
  const older = await store.upsertSession(KEY, { status: "active" }, 1, { allowEqual: true });
  assert.equal(older.ok, false);
  assert.equal(older.code, "stale_owner");
});

test("postgres fake client: tenant/cell partition, listSessions and deleteSession", async () => {
  const pool = fakePgPool();
  const store = createPgStore({ pool, now: () => 1_000 });
  const keyB = { ...KEY, tenantId: "tenant-other" };
  const keyCell2 = { ...KEY, cellId: "fedcba9876543210" };

  await store.upsertSession(KEY, { acpSessionId: "a" }, 1);
  await store.upsertSession(keyB, { acpSessionId: "b" }, 1);
  await store.upsertSession(keyCell2, { acpSessionId: "c" }, 1);

  assert.equal((await store.getSession(keyB)).acpSessionId, "b");
  assert.deepEqual((await store.listSessions("tenant-pg")).map((r) => r.acpSessionId).sort(), ["a", "c"]);
  assert.deepEqual((await store.listSessions("tenant-pg", "0123456789abcdef")).map((r) => r.acpSessionId), ["a"]);
  assert.deepEqual(await store.listSessions("nobody"), []);

  assert.equal((await store.deleteSession(keyCell2)).deleted, true);
  assert.equal((await store.deleteSession(keyCell2)).deleted, false);
  assert.deepEqual((await store.listSessions("tenant-pg")).map((r) => r.acpSessionId), ["a"]);
});

test("postgres fake client: a malformed key never reaches the pool", async () => {
  const pool = fakePgPool();
  const store = createPgStore({ pool });
  await assert.rejects(async () => store.getSession({ tenantId: "t", cellId: "c", taskAddress: "/cwd/only" }), (e) => e.code === "invalid_session_key");
  assert.equal(pool.calls.length, 0, "no SQL may run for a key that cannot name a session");
  assert.throws(() => sessionKey({ tenantId: "t", cellId: "c", taskAddress: "not-an-address" }), /driver\|source/);
});

test("postgres fake client: pruneSessions drops old closed/interrupted, keeps active/resumed", async () => {
  const pool = fakePgPool();
  // Rows are written at t=1000; prune threshold 5000 => "older than 5s" (mirrors the memory variant).
  const store = createPgStore({ pool, now: () => 1_000 });
  const key1 = { ...KEY, taskAddress: "platform|cell:0123456789abcdef|wave:pg|task#1" };
  const key2 = { ...KEY, taskAddress: "platform|cell:0123456789abcdef|wave:pg|task#2" };
  const key3 = { ...KEY, taskAddress: "platform|cell:0123456789abcdef|wave:pg|task#3" };
  const key4 = { ...KEY, taskAddress: "platform|cell:0123456789abcdef|wave:pg|task#4" };

  await store.upsertSession(key1, { status: "closed", closeReason: "done" }, 1);
  await store.upsertSession(key2, { status: "interrupted" }, 1);
  await store.upsertSession(key3, { status: "active" }, 1);
  await store.upsertSession(key4, { status: "resumed" }, 1);

  const dry = await store.pruneSessions({ olderThan: 5_000, now: 10_000, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.pruned, 2);
  assert.equal(dry.wouldPrune.length, 2);

  const pruned = await store.pruneSessions({ olderThan: 5_000, now: 10_000 });
  assert.equal(pruned.ok, true);
  assert.equal(pruned.pruned, 2);

  const remaining = await store.listSessions("tenant-pg");
  assert.equal(remaining.length, 2);
  const statuses = remaining.map((r) => r.status).sort();
  assert.deepEqual(statuses, ["active", "resumed"]);
});

test("postgres fake client: pruneSessions with no matching sessions returns 0", async () => {
  const pool = fakePgPool();
  const store = createPgStore({ pool });
  const pruned = await store.pruneSessions({ olderThan: 1_000, now: 10_000 });
  assert.equal(pruned.ok, true);
  assert.equal(pruned.pruned, 0);
});

test("postgres fake client: pruneSessions validates olderThan", async () => {
  const pool = fakePgPool();
  const store = createPgStore({ pool });
  await assert.rejects(async () => store.pruneSessions({}), (e) => e.code === "invalid_session_key");
  await assert.rejects(async () => store.pruneSessions({ olderThan: "not-a-number" }), (e) => e.code === "invalid_session_key");
});
