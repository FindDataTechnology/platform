// flotilla store: identity, partition isolation, stale-owner fence, handoff.
// Run: node --test agent-runner/test/flotilla-store.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  appendSessionEvent,
  eventLogPointerFor,
  readSessionEvents,
  resolveEventLogFile,
} from "../flotilla/index.mjs";
import {
  FlotillaStoreError,
  FLOTILLA_EXPORT_KIND,
  FLOTILLA_EXPORT_VERSION,
  createMemoryStore,
  createPostgresStore,
  createSqliteStore,
  exportSession,
  flotillaSessionIdFor,
  importSession,
  parseSessionKey,
  sessionKey,
  sessionKeyString,
} from "../flotilla/store.mjs";

const ADDR = "platform|cell:0123456789abcdef|wave:alpha|task#1";
const keyA = { tenantId: "tenant-a", cellId: "0123456789abcdef", taskAddress: ADDR };

for (const [label, open] of [["memory", () => createMemoryStore()], ["sqlite", () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-store-"));
  const store = createSqliteStore({ file: join(dir, "flotilla.db") });
  store.__dir = dir;
  return store;
}]]) {
  test(`${label}: key is (tenant, cell, task address) and rejects anything else`, async () => {
    const store = open();
    const written = await store.upsertSession(keyA, { acpSessionId: "acp-1" }, 1);
    assert.equal(written.ok, true);
    assert.equal(written.record.acpSessionId, "acp-1");
    assert.equal(written.record.flotillaSessionId, flotillaSessionIdFor(keyA));
    assert.equal(written.record.tenantId, "tenant-a");

    // A key is never derived from cwd/command: the address is mandatory.
    assert.throws(() => sessionKey({ tenantId: "tenant-a", cellId: "c", taskAddress: "/some/cwd" }), (e) => e.code === "invalid_session_key");
    assert.throws(() => sessionKey({ tenantId: "tenant-a", taskAddress: ADDR }), /cellId is required/);
    // ... and the string form round-trips.
    assert.deepEqual(parseSessionKey(sessionKeyString(keyA)), keyA);
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: two tenants sharing a task address never see each other`, async () => {
    const store = open();
    const keyB = { ...keyA, tenantId: "tenant-b" };
    await store.upsertSession(keyA, { acpSessionId: "acp-a" }, 1);
    await store.upsertSession(keyB, { acpSessionId: "acp-b" }, 1);

    assert.equal((await store.getSession(keyA)).acpSessionId, "acp-a");
    assert.equal((await store.getSession(keyB)).acpSessionId, "acp-b");
    assert.deepEqual((await store.listSessions("tenant-a")).map((r) => r.acpSessionId), ["acp-a"]);
    assert.deepEqual((await store.listSessions("tenant-b")).map((r) => r.acpSessionId), ["acp-b"]);
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: stale lease versions are refused and never overwrite the live record`, async () => {
    const store = open();
    await store.upsertSession(keyA, { acpSessionId: "acp-1", leaseId: "lease-1", host: "host-a" }, 1);
    await store.upsertSession(keyA, { acpSessionId: "acp-2", leaseId: "lease-2", host: "host-b" }, 2);

    // The late heartbeat from host-a (version 1) must lose to host-b's version 2.
    const stale = await store.upsertSession(keyA, { acpSessionId: "acp-1-late", leaseId: "lease-1", host: "host-a", status: "active" }, 1);
    assert.equal(stale.ok, false);
    assert.equal(stale.code, "stale_owner");
    assert.equal(stale.current.leaseVersion, 2);
    assert.equal(stale.current.host, "host-b");
    assert.equal((await store.getSession(keyA)).acpSessionId, "acp-2", "the late write must not have landed");

    // Equal version is also a conflict (two owners cannot both "be" version 2).
    const tie = await store.upsertSession(keyA, { acpSessionId: "tie" }, 2);
    assert.equal(tie.ok, false);
    assert.equal(tie.code, "stale_owner");

    // The next holder passes.
    const next = await store.upsertSession(keyA, { acpSessionId: "acp-3", leaseId: "lease-3", host: "host-c" }, 3);
    assert.equal(next.ok, true);
    assert.equal(next.record.leaseVersion, 3);
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: allowEqual transitions keep the version and still fence older owners`, async () => {
    const store = open();
    await store.upsertSession(keyA, { acpSessionId: "acp-1", leaseId: "lease-1" }, 2);
    const interrupted = await store.upsertSession(keyA, { acpSessionId: "acp-1", leaseId: "lease-1", status: "interrupted" }, 2, { allowEqual: true });
    assert.equal(interrupted.ok, true);
    assert.equal(interrupted.record.status, "interrupted");
    assert.equal(interrupted.record.leaseVersion, 2);
    const older = await store.upsertSession(keyA, { status: "active" }, 1, { allowEqual: true });
    assert.equal(older.ok, false);
    assert.equal(older.code, "stale_owner");
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: an allowEqual transition that ADVANCES the version moves the fence column`, async () => {
    // Reopen (lease-binding:107) writes a closed v5 record back to v6 through
    // allowEqual. The SQL backends used to leave lease_version at 5 while
    // record_json said 6 — the fence then judged by a stale column.
    const store = open();
    await store.upsertSession(keyA, { acpSessionId: "acp-r", leaseId: "lease-1", status: "closed" }, 5);
    const reopened = await store.upsertSession(keyA, { acpSessionId: "acp-r", leaseId: "lease-2", status: "active" }, 6, { allowEqual: true });
    assert.equal(reopened.ok, true);
    assert.equal(reopened.record.status, "active");
    assert.equal(reopened.record.leaseVersion, 6);
    assert.equal((await store.getSession(keyA)).leaseVersion, 6);
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: export → import keeps the acp session id, and import respects the fence`, async () => {
    const store = open();
    await store.upsertSession(keyA, {
      acpSessionId: "acp-keep",
      acpxRecordId: "rec-7",
      leaseId: "lease-1",
      eventLogPointer: "flotilla-events/abc.jsonl",
      preferences: { mode: "code", model: "claude-sonnet-4-5" },
    }, 3);
    const exported = await exportSession(store, keyA);
    assert.equal(exported.ok, true);
    assert.equal(exported.archive.kind, "flotilla-session-export");
    assert.equal(exported.archive.version, FLOTILLA_EXPORT_VERSION);
    assert.equal(exported.archive.record.acpSessionId, "acp-keep");

    const target = { tenantId: "tenant-b", cellId: "fedcba9876543210", taskAddress: ADDR };
    const imported = await importSession(store, JSON.stringify(exported.archive), target);
    assert.equal(imported.ok, true);
    assert.equal(imported.record.acpSessionId, "acp-keep");
    assert.equal(imported.record.acpxRecordId, "rec-7");
    assert.equal(imported.record.eventLogPointer, "flotilla-events/abc.jsonl");
    assert.deepEqual(imported.record.preferences, { mode: "code", model: "claude-sonnet-4-5" });
    assert.equal(imported.record.status, "resumed");
    assert.equal(imported.record.tenantId, "tenant-b");
    assert.equal(imported.record.cellId, "fedcba9876543210");

    // A slot already ahead on lease version refuses the import: a handoff must
    // not launder a stale owner into a live slot.
    await store.upsertSession(target, { acpSessionId: "acp-newer" }, 9);
    const refused = await importSession(store, exported.archive, target);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "stale_owner");
    assert.equal((await store.getSession(target)).acpSessionId, "acp-newer");

    const junk = await importSession(store, { kind: "something-else" }, target);
    assert.equal(junk.ok, false);
    assert.equal(junk.code, "invalid_archive");
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: import drops an event-log pointer that escapes the root`, async () => {
    const store = open();
    const archive = {
      kind: FLOTILLA_EXPORT_KIND,
      version: FLOTILLA_EXPORT_VERSION,
      record: {
        acpSessionId: "acp-outside",
        eventLogPointer: "/etc/hostname",
        flotillaSessionId: flotillaSessionIdFor(keyA),
      },
    };
    const imported = await importSession(store, archive, keyA);
    assert.equal(imported.ok, true);
    assert.equal(imported.record.eventLogPointer, null, "an outside pointer must not survive the handoff");
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });
}

test("sqlite: a database created by an earlier build gains close_reason in place", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-migrate-"));
  const file = join(dir, "legacy.db");
  const { DatabaseSync } = await import("node:sqlite");
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE flotilla_sessions (
    tenant_id TEXT NOT NULL, cell_id TEXT NOT NULL, task_address TEXT NOT NULL,
    flotilla_session_id TEXT NOT NULL, acpx_record_id TEXT, acp_session_id TEXT,
    lease_id TEXT, lease_version INTEGER NOT NULL DEFAULT 0, heartbeat_ts INTEGER,
    status TEXT NOT NULL DEFAULT 'active', event_log_ptr TEXT, record_json TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_id, cell_id, task_address))`);
  legacy.close();

  const store = createSqliteStore({ file });
  const written = await store.upsertSession(keyA, { status: "closed", closeReason: "lease_closed" }, 1, { allowEqual: true });
  // No prior row → allowEqual answers not_found; the point of this test is that
  // opening the legacy file grew the schema instead of throwing on it.
  assert.equal(written.ok, false);
  assert.equal(written.code, "not_found");
  const ok = await store.upsertSession(keyA, { acpSessionId: "x", closeReason: "lease_closed" }, 1);
  assert.equal(ok.ok, true);
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("memory: listSessions filters by cell and orders by update time", async () => {
  const store = createMemoryStore();
  let clock = 1000;
  const timed = createMemoryStore({ now: () => clock });
  await timed.upsertSession({ ...keyA, cellId: "cell-1" }, { acpSessionId: "a" }, 1);
  clock += 5;
  await timed.upsertSession({ ...keyA, cellId: "cell-2" }, { acpSessionId: "b" }, 1);
  clock += 5;
  await timed.upsertSession({ ...keyA, cellId: "cell-1", taskAddress: "platform|cell:0123456789abcdef|wave:alpha|task#2" }, { acpSessionId: "c" }, 1);

  assert.deepEqual((await timed.listSessions("tenant-a", "cell-1")).map((r) => r.acpSessionId), ["a", "c"]);
  assert.deepEqual((await timed.listSessions("tenant-a")).map((r) => r.acpSessionId), ["a", "b", "c"]);
  assert.deepEqual(await timed.listSessions("nobody"), []);
  void store;
});

test("postgres layer speaks the same fence (stub pool pins the SQL contract)", async () => {
  // No PG in this environment (task 2.3 is environment-gated). The stub asserts
  // the two facts the real server must enforce: a conditional upsert, and
  // rowCount=0 meaning "a newer owner won".
  const calls = [];
  const rows = [];
  const pool = {
    async query(text, params) {
      calls.push({ text, params });
      if (/^INSERT INTO/.test(text.trim())) {
        if (params && Number(params[7]) > (rows[0]?.lease_version ?? -1)) {
          const row = { record_json: params[11], lease_version: params[7], acp_session_id: params[5], status: params[9] };
          rows[0] = row;
          return { rows: [row], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (/^SELECT/.test(text.trim())) return { rows: rows.slice(0, 1), rowCount: rows.length };
      return { rows: [], rowCount: 0 };
    },
  };
  const store = createPostgresStore({ pool, schema: "fd_open_data" });
  await store.ensureSchema();
  assert.ok(calls.some((c) => /CREATE TABLE IF NOT EXISTS fd_open_data\.flotilla_sessions/.test(c.text)));
  assert.ok(calls.some((c) => /PRIMARY KEY \(tenant_id, cell_id, task_address\)/.test(c.text)));

  const first = await store.upsertSession(keyA, { acpSessionId: "pg-1" }, 1);
  assert.equal(first.ok, true);
  assert.ok(calls.at(-1).text.includes("EXCLUDED.lease_version > fd_open_data.flotilla_sessions.lease_version"));
  assert.ok(calls.at(-1).text.includes("ON CONFLICT (tenant_id, cell_id, task_address) DO UPDATE"));

  const stale = await store.upsertSession(keyA, { acpSessionId: "pg-late" }, 0);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "stale_owner");
  assert.equal((await store.getSession(keyA)).acpSessionId, "pg-1");
});

test("invalid versions and states fail loudly instead of writing junk", async () => {
  const store = createMemoryStore();
  assert.throws(() => sessionKey({ tenantId: "t", cellId: "c", taskAddress: ADDR }) && store.upsertSession(keyA, {}, -1), (e) => e instanceof FlotillaStoreError && e.code === "invalid_lease_version");
  await assert.rejects(async () => store.upsertSession(keyA, {}, 1.5), /non-negative integer/);
  await assert.rejects(async () => store.upsertSession(keyA, { status: "zombie" }, 1), /is not one of/);
});

// 2.3: the Postgres lane, against a REAL server. Skipped unless a URL is
// supplied — the shape is pinned by the stub-pool test above, but only a real
// server proves the clause syntax, the ON CONFLICT arbiter and the types.
//   FLOTILLA_PG_URL=postgres://... node --test agent-runner/test/flotilla-store.test.mjs
test("postgres: real server, same four-state fence", { skip: !process.env.FLOTILLA_PG_URL }, async () => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.FLOTILLA_PG_URL });
  const store = createPostgresStore({ pool });
  assert.equal(store.table, "public.flotilla_sessions");
  try {
    await store.ensureSchema();
    await store.deleteSession(keyA);
    const first = await store.upsertSession(keyA, { tenantId: keyA.tenantId, cellId: keyA.cellId, taskAddress: keyA.taskAddress, status: "active" }, 1);
    assert.equal(first.ok, true);
    const stale = await store.upsertSession(keyA, { ...first.record, status: "resumed" }, 1);
    assert.equal(stale.code, "stale_owner", "an equal version is refused on the same slot");
    const moved = await store.upsertSession(keyA, { ...first.record, status: "resumed" }, 2);
    assert.equal(moved.ok, true);
    assert.equal(moved.record.leaseVersion, 2);
    const listed = await store.listSessions(keyA.tenantId, keyA.cellId);
    assert.equal(listed.length, 1);
  } finally {
    await store.deleteSession(keyA);
    await pool.end();
  }
});

// ── write observer: the ledger mirror seam (openspec task 12.2) ─────────────

test("memory: every accepted upsert reports the stored record, refusals do not", async () => {
  const seen = [];
  const store = createMemoryStore({
    observe: ({ op, key, record }) => seen.push({ op, keyString: sessionKeyString(key), taskId: record.taskId, version: record.leaseVersion }),
  });
  await store.upsertSession(keyA, { taskId: "task-1", acpSessionId: "acp-1" }, 1);
  assert.deepEqual(seen, [{ op: "upsert", keyString: sessionKeyString(keyA), taskId: "task-1", version: 1 }]);

  // A stale write is not a commit: the mirror must not be told about it.
  const stale = await store.upsertSession(keyA, { taskId: "task-1", acpSessionId: "late" }, 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "stale_owner");
  assert.equal(seen.length, 1);
});

test("memory: a throwing observer never undoes or fails the session write", async () => {
  const warnings = [];
  const store = createMemoryStore({
    observe: () => { throw new Error("ledger mirror down"); },
    log: { warn: (m) => warnings.push(String(m)) },
  });
  const written = await store.upsertSession(keyA, { acpSessionId: "acp-ok" }, 2);
  assert.equal(written.ok, true);
  assert.equal((await store.getSession(keyA)).acpSessionId, "acp-ok");
  assert.match(warnings.join("\n"), /ledger mirror down/);
});

test("sqlite: an async observer that rejects is logged, and the row still lands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-observe-"));
  const warnings = [];
  try {
    const store = createSqliteStore({
      file: join(dir, "observe.db"),
      observe: async () => { throw new Error("pg mirror down"); },
      log: { warn: (m) => warnings.push(String(m)) },
    });
    const written = await store.upsertSession(keyA, { taskId: "task-9", acpSessionId: "acp-9" }, 3);
    assert.equal(written.ok, true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await store.getSession(keyA)).acpSessionId, "acp-9");
    assert.match(warnings.join("\n"), /pg mirror down/);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("event-log pointers stay inside the root on both write and read faces", () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-eventlog-"));
  try {
    // Inside: a relative pointer still resolves against the root and reads.
    const pointer = eventLogPointerFor("fl-contained");
    assert.equal(resolveEventLogFile(pointer, { root: dir }), join(dir, pointer));
    appendSessionEvent("fl-contained", { kind: "turn.event", seq: 1 }, { root: dir });
    const inside = readSessionEvents("fl-contained", { root: dir });
    assert.equal(inside.ok, true);
    assert.equal(inside.events[0].event.kind, "turn.event");

    // Outside: an absolute pointer is refused before any file is opened.
    assert.throws(() => resolveEventLogFile("/etc/hostname", { root: dir }), (e) => e.code === "event_log_outside_root");
    const outside = readSessionEvents("fl-evil", { root: dir, pointer: "/etc/hostname" });
    assert.equal(outside.ok, false);
    assert.equal(outside.code, "event_log_outside_root");
    assert.deepEqual(outside.events, []);

    // A relative pointer escaping via `..` is refused the same way.
    const viaDotDot = readSessionEvents("fl-evil", { root: dir, pointer: "../outside.jsonl" });
    assert.equal(viaDotDot.ok, false);
    assert.equal(viaDotDot.code, "event_log_outside_root");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the record carries the ledger task id as metadata, never as part of the key", async () => {
  const store = createMemoryStore();
  const written = await store.upsertSession(keyA, { taskId: "task-42", acpSessionId: "a" }, 1);
  assert.equal(written.record.taskId, "task-42");
  // Two records differing only by taskId are still ONE key (the address decides).
  const again = await store.upsertSession(keyA, { taskId: "task-other", acpSessionId: "b" }, 2);
  assert.equal(again.record.taskId, "task-other");
  assert.equal(store.listSessions("tenant-a").length, 1);
});

// ── pruneSessions: remove old closed/interrupted, keep active/resumed ──
for (const [label, open] of [["memory", () => createMemoryStore({ now: () => 1_000 })], ["sqlite", () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-prune-"));
  const store = createSqliteStore({ file: join(dir, "flotilla.db"), now: () => 1_000 });
  store.__dir = dir;
  return store;
}]]) {
  test(`${label}: pruneSessions drops old closed/interrupted, keeps active/resumed`, async () => {
    const store = open();
    const now = 10_000;
    const key1 = { ...keyA, taskAddress: "platform|cell:0123456789abcdef|wave:alpha|task#1" };
    const key2 = { ...keyA, taskAddress: "platform|cell:0123456789abcdef|wave:alpha|task#2" };
    const key3 = { ...keyA, taskAddress: "platform|cell:0123456789abcdef|wave:alpha|task#3" };
    const key4 = { ...keyA, taskAddress: "platform|cell:0123456789abcdef|wave:alpha|task#4" };

    await store.upsertSession(key1, { status: "closed", closeReason: "done" }, 1);
    await store.upsertSession(key2, { status: "interrupted" }, 1);
    await store.upsertSession(key3, { status: "active" }, 1);
    await store.upsertSession(key4, { status: "resumed" }, 1);

    // Dry-run: should report 2 would be pruned (key1, key2) - they have updatedAt=1000 < 5000
    const dry = await store.pruneSessions({ olderThan: 5_000, now, dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.pruned, 2);
    assert.equal(dry.wouldPrune.length, 2);

    // Actual prune
    const pruned = await store.pruneSessions({ olderThan: 5_000, now });
    assert.equal(pruned.ok, true);
    assert.equal(pruned.pruned, 2);

    // Active and resumed remain
    const remaining = await store.listSessions("tenant-a");
    assert.equal(remaining.length, 2);
    const statuses = remaining.map((r) => r.status).sort();
    assert.deepEqual(statuses, ["active", "resumed"]);

    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: pruneSessions with no matching sessions returns 0`, async () => {
    const store = open();
    const pruned = await store.pruneSessions({ olderThan: 1_000, now: 10_000 });
    assert.equal(pruned.ok, true);
    assert.equal(pruned.pruned, 0);
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });

  test(`${label}: pruneSessions validates olderThan`, async () => {
    const store = open();
    await assert.rejects(async () => store.pruneSessions({}), (e) => e.code === "invalid_session_key");
    await assert.rejects(async () => store.pruneSessions({ olderThan: "not-a-number" }), (e) => e.code === "invalid_session_key");
    if (store.__dir) rmSync(store.__dir, { recursive: true, force: true });
  });
}

// ── pruneEvents: truncate NDJSON event logs by timestamp ──
test("pruneEvents drops old event lines, keeps recent ones, atomic rewrite", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flotilla-events-prune-"));
  const { pruneEvents } = await import("../flotilla/store.mjs");
  const eventDir = join(dir, "flotilla-events");
  const fs = await import("node:fs/promises");
  await fs.mkdir(eventDir, { recursive: true });

  const oldLine = JSON.stringify({ at: 1_000, event: "old" });
  const newLine = JSON.stringify({ at: 10_000, event: "new" });
  const mixedLine = JSON.stringify({ at: 5_000, event: "mid" });
  const noAtLine = JSON.stringify({ event: "no-timestamp" });

  // Write a test file with mixed timestamps
  await fs.writeFile(join(eventDir, "session1.jsonl"), `${oldLine}\n${mixedLine}\n${newLine}\n${noAtLine}\n`);

  // Dry-run: threshold 6000, now 10000
  // oldLine (1000) < 6000 -> dropped
  // mixedLine (5000) < 6000 -> dropped
  // newLine (10000) >= 6000 -> kept
  // noAtLine (no at) -> kept (unparseable)
  const dry = pruneEvents({ olderThan: 6_000, now: 10_000, dryRun: true, dir: "flotilla-events", root: dir });
  assert.equal(dry.ok, true);
  assert.equal(dry.kept, 2);
  assert.equal(dry.dropped, 2);
  assert.equal(dry.files, 1);

  // Actual prune
  const result = pruneEvents({ olderThan: 6_000, now: 10_000, dir: "flotilla-events", root: dir });
  assert.equal(result.ok, true);
  assert.equal(result.kept, 2);
  assert.equal(result.dropped, 2);
  assert.equal(result.files, 1);

  // Verify file content
  const content = await fs.readFile(join(eventDir, "session1.jsonl"), "utf8");
  const lines = content.trim().split("\n");
  assert.equal(lines.length, 2);
  // oldLine and mixedLine should be gone
  assert.ok(!content.includes("old"));
  assert.ok(!content.includes("mid"));
  assert.ok(content.includes("new"));
  assert.ok(content.includes("no-timestamp"));

  rmSync(dir, { recursive: true, force: true });
});

test("pruneEvents with no event directory returns zero counts", async () => {
  const { pruneEvents } = await import("../flotilla/store.mjs");
  const result = pruneEvents({ olderThan: 1_000, now: 10_000, dir: "nonexistent", root: "/tmp/definitely-not-exist-12345" });
  assert.equal(result.ok, true);
  assert.equal(result.kept, 0);
  assert.equal(result.dropped, 0);
  assert.equal(result.files, 0);
});

test("pruneEvents validates olderThan", async () => {
  const { pruneEvents } = await import("../flotilla/store.mjs");
  assert.throws(() => pruneEvents({}), (e) => e.code === "invalid_session_key");
  assert.throws(() => pruneEvents({ olderThan: "x" }), (e) => e.code === "invalid_session_key");
});
