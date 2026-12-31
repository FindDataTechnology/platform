// Work-store contract (facet-work-route 2.1/2.2): one test file, both durable
// backends. The same assertions run against node:sqlite and the JSONL replay
// fallback so a backend cannot quietly drift from the contract.
//
// Also pinned here:
//   · restart replays tasks/records (crash recovery)
//   · lease CAS is structured (BUSY carries the current holder; takeover after
//     expiry; monotonic renewal)
//   · two OS processes racing the same key produce exactly one winner

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createWorkStore, chooseBackend, WORK_BOOK_FILES } from "../packages/facet-kernel/src/work-store.js";
import { createSyncPgClient } from "../packages/facet-kernel/src/pg-wire.js";

const STORE_MODULE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/facet-kernel/src/work-store.js");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const task = (id, extra = {}) => ({ id, space: "s1", state: "pending", updatedAt: 1000, card: { id }, ...extra });

for (const backend of ["sqlite", "jsonl"]) {
  test(`${backend}: task CRUD survives a reopen`, () => {
    const dir = tmpDir(`facet-store-${backend}-`);
    const s = createWorkStore({ dir, backend });
    s.putTask(task("a"));
    s.putTask(task("b", { updatedAt: 2000 }));
    assert.equal(s.getTask("a").state, "pending");
    assert.deepEqual(s.listTasks("s1").map((t) => t.id), ["a", "b"]);
    assert.equal(s.deleteTask("a"), true);
    assert.equal(s.getTask("a"), null);
    s.append("run", { taskId: "b", at: 1000, state: "committed" });
    s.close();

    const reopened = createWorkStore({ dir, backend });
    assert.equal(reopened.backend, backend);
    assert.deepEqual(reopened.listTasks("s1").map((t) => t.id), ["b"]);
    assert.equal(reopened.listRecords("run", { taskId: "b" }).length, 1);
    reopened.close();
  });

  test(`${backend}: lease CAS: busy names holder, expiry allows takeover, renewal is monotonic`, () => {
    const dir = tmpDir(`facet-lease-${backend}-`);
    const s = createWorkStore({ dir, backend });
    const first = s.acquireLease({ kind: "task", key: "wb", holder: "A", ttlMs: 60_000, now: 1_000 });
    assert.equal(first.ok, true);
    const second = s.acquireLease({ kind: "task", key: "wb", holder: "B", ttlMs: 60_000, now: 1_001 });
    assert.equal(second.ok, false);
    assert.equal(second.code, "BUSY");
    assert.equal(second.lease.holder, "A");

    const early = s.renewLease({ kind: "task", key: "wb", holder: "A", ttlMs: 60_000, now: 2_000 });
    assert.equal(early.ok, true);
    assert.equal(early.lease.expiresAt, 62_000, "renewal replaces a shorter expiry with the new ttl");
    assert.equal(early.lease.renewedAt, 2_000);
    const stale = s.renewLease({ kind: "task", key: "wb", holder: "A", ttlMs: 60_000, now: 1_000 });
    assert.equal(stale.lease.renewedAt, 2_000, "renewedAt never moves backwards");
    const later = s.renewLease({ kind: "task", key: "wb", holder: "A", ttlMs: 60_000, now: 40_000 });
    assert.equal(later.lease.renewedAt, 40_000);
    assert.equal(later.lease.expiresAt, 100_000);
    assert.equal(s.renewLease({ kind: "task", key: "wb", holder: "B", ttlMs: 60_000, now: 40_000 }).code, "LOST");

    const takeover = s.acquireLease({ kind: "task", key: "wb", holder: "B", ttlMs: 60_000, now: 120_000 });
    assert.equal(takeover.ok, true);
    assert.equal(takeover.lease.holder, "B");
    assert.equal(takeover.lease.generation, 1);
    assert.equal(s.releaseLease({ kind: "task", key: "wb", holder: "A" }), false);
    assert.equal(s.releaseLease({ kind: "task", key: "wb", holder: "B" }), true);
    s.close();
  });
}

test("memory: contract shape without durability", () => {
  const s = createWorkStore({ backend: "memory" });
  s.putTask(task("m"));
  assert.equal(s.getTask("m").id, "m");
  assert.equal(s.backend, "memory");
  s.close();
});

test("sqlite: two processes racing one lease produce exactly one winner", async () => {
  const dir = tmpDir("facet-lease-xproc-");
  const helper = path.join(dir, "race.mjs");
  fs.writeFileSync(helper, `
import { createWorkStore } from ${JSON.stringify(STORE_MODULE)};
const [dir, targetRaw, holder] = process.argv.slice(2);
const target = Number(targetRaw);
const s = createWorkStore({ dir, backend: "sqlite" });
while (Date.now() < target) { /* align both processes on the same instant */ }
const result = s.acquireLease({ kind: "tick", key: "space", holder, ttlMs: 60_000, now: target });
console.log(JSON.stringify(result));
s.close();
`);
  const target = Date.now() + 400;
  const runOne = (holder) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, dir, String(target), holder], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let errOut = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { errOut += chunk; });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) reject(new Error(`child ${holder} exited ${code}: ${out}\n${errOut}`));
      else resolve(JSON.parse(out.trim().split("\n").pop()));
    });
  });
  const [a, b] = await Promise.all([runOne("A"), runOne("B")]);
  const oks = [a, b].filter((r) => r.ok === true);
  assert.equal(oks.length, 1, `exactly one winner, got ${JSON.stringify([a, b])}`);
  const busy = [a, b].find((r) => r.ok === false);
  assert.equal(busy.code, "BUSY");
  assert.ok(["A", "B"].includes(busy.lease.holder));
});

test("unknown backend and record kind are structured rejections", () => {
  assert.throws(() => createWorkStore({ backend: "bogus" }), (err) => err.code === "INVALID_BACKEND");
  const s = createWorkStore({ backend: "memory" });
  assert.throws(() => s.append("bogus", { taskId: "x" }), (err) => err.code === "INVALID_RECORD_KIND");
  s.close();
});

// ── Book identity: Postgres only ─────────────────────────────────────────────
//
// The work book must be the shared Postgres ledger. `auto` fails closed with
// PG_URL_REQUIRED when no URL is configured; it never silently starts or
// follows a local SQLite/JSONL book. Explicit local backends stay opt-in for
// isolated tests and backend-contract coverage.

test("auto requires Postgres and never creates a local sqlite/jsonl book", () => {
  const dir = tmpDir("facet-book-pg-only-");
  assert.equal(chooseBackend({ url: "postgres://u@127.0.0.1:5432/facet_work" }), "postgres");
  assert.equal(chooseBackend({ envUrl: "postgres://u@127.0.0.1:5432/facet_work" }), "postgres");
  assert.throws(() => chooseBackend({}), (err) => err.code === "PG_URL_REQUIRED");
  assert.throws(() => createWorkStore({ dir }), (err) => err.code === "PG_URL_REQUIRED");
  assert.equal(fs.existsSync(path.join(dir, WORK_BOOK_FILES.sqlite)), false, "no sqlite book is created");
  assert.equal(fs.existsSync(path.join(dir, WORK_BOOK_FILES.jsonl)), false, "no jsonl book is created");
});

test("an existing local book is never followed implicitly anymore", () => {
  const dir = tmpDir("facet-book-local-legacy-");
  fs.writeFileSync(path.join(dir, WORK_BOOK_FILES.jsonl), "");
  assert.throws(() => createWorkStore({ dir }), (err) => err.code === "PG_URL_REQUIRED");
  const s = createWorkStore({ dir, backend: "jsonl" });
  assert.equal(s.backend, "jsonl");
  s.close();
});

test("local sqlite/jsonl work backends are rejected outside explicit test fixtures", () => {
  const dir = tmpDir("facet-book-local-runtime-");
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_TEST_MODE", "PLATFORM_ALLOW_SQLITE_TESTS", "FACET_ALLOW_LOCAL_WORK_STORE", "FACET_WORK_STORE_URL"]) {
    delete env[key];
  }
  const code = `
    import { createWorkStore } from ${JSON.stringify(pathToFileURL(STORE_MODULE).href)};
    const dir = process.argv[1];
    const out = [];
    for (const backend of ["sqlite", "jsonl"]) {
      try { createWorkStore({ dir, backend }); out.push(backend + ":unexpected-ok"); }
      catch (err) { out.push(backend + ":" + err.code); }
    }
    console.log(out.join(","));
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", code, dir], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), "sqlite:LOCAL_BACKEND_TEST_ONLY,jsonl:LOCAL_BACKEND_TEST_ONLY");
  assert.equal(fs.existsSync(path.join(dir, WORK_BOOK_FILES.sqlite)), false);
  assert.equal(fs.existsSync(path.join(dir, WORK_BOOK_FILES.jsonl)), false);
});

test("opening a jsonl book creates the on-disk marker even before the first write", () => {
  const dir = tmpDir("facet-book-marker-");
  const book = path.join(dir, WORK_BOOK_FILES.jsonl);
  assert.equal(fs.existsSync(book), false);
  const s = createWorkStore({ dir, backend: "jsonl" });
  assert.equal(fs.existsSync(book), true, "an empty book file is the marker that this root's book is jsonl");
  s.close();
});

// ── postgres backend (facet-work-fleet 1.1): the shared ledger ───────────────
//
// Needs a scratch PG database: FACET_WORK_STORE_TEST_URL. Without it every
// case SKIPS (reported as skipped — never silently green).

const PG_URL = process.env.FACET_WORK_STORE_TEST_URL || "";
const PG_SKIP = PG_URL ? false : "FACET_WORK_STORE_TEST_URL not set — postgres backend not exercised";
const uid = (tag) => `${tag}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

test("postgres: task CRUD, records and nodes survive a close/reopen", { skip: PG_SKIP }, () => {
  const space = uid("pg-space");
  const nodeId = uid("pg-node");
  const idA = uid("pg-a");
  const idB = uid("pg-b");
  const s = createWorkStore({ url: PG_URL });
  assert.equal(s.backend, "postgres");
  s.putTask(task(idA, { space }));
  s.putTask(task(idB, { space, updatedAt: 2000 }));
  assert.deepEqual(s.listTasks(space).map((t) => t.id), [idA, idB]);
  const seq = s.append("run", { taskId: idB, at: 1000, state: "committed" });
  assert.ok(seq > 0);
  s.putNode({ nodeId, capabilities: ["windows"], heartbeatAt: 5000, staleAfterMs: 1000 });
  s.close();

  const reopened = createWorkStore({ url: PG_URL });
  assert.deepEqual(reopened.listTasks(space).map((t) => t.id), [idA, idB]);
  assert.deepEqual(reopened.listRecords("run", { taskId: idB }).map((row) => row.state), ["committed"]);
  assert.deepEqual(reopened.getNode(nodeId).capabilities, ["windows"]);
  assert.ok(reopened.listNodes().some((node) => node.nodeId === nodeId));
  assert.equal(reopened.deleteTask(idA), true);
  assert.equal(reopened.getTask(idA), null);
  reopened.close();
});

test("postgres: lease CAS is decided by the database clock, not the caller's now", { skip: PG_SKIP }, async () => {
  const s = createWorkStore({ url: PG_URL });
  const key = uid("pg-lease");
  const skew = (ms) => Date.now() + ms;
  const first = s.acquireLease({ kind: "task", key, holder: "A", ttlMs: 400, now: skew(5 * 60_000) });
  assert.equal(first.ok, true);
  assert.equal(first.lease.generation, 0);
  // B's clock is five minutes slow — it still must see A's live lease as BUSY.
  const busy = s.acquireLease({ kind: "task", key, holder: "B", ttlMs: 400, now: skew(-5 * 60_000) });
  assert.equal(busy.ok, false);
  assert.equal(busy.code, "BUSY");
  assert.equal(busy.lease.holder, "A");
  const renewed = s.renewLease({ kind: "task", key, holder: "A", ttlMs: 400, now: skew(-5 * 60_000) });
  assert.equal(renewed.ok, true);
  assert.ok(renewed.lease.renewedAt >= first.lease.renewedAt, "renewal is monotonic even with a slow caller clock");
  assert.equal(s.renewLease({ kind: "task", key, holder: "B", ttlMs: 400, now: skew(5 * 60_000) }).code, "LOST");

  await new Promise((resolve) => setTimeout(resolve, 550));
  // Expiry is judged by DB now(): a node whose clock is five minutes slow still takes over.
  const takeover = s.acquireLease({ kind: "task", key, holder: "B", ttlMs: 400, now: skew(-5 * 60_000) });
  assert.equal(takeover.ok, true);
  assert.equal(takeover.lease.holder, "B");
  assert.equal(takeover.lease.generation, 1);
  assert.equal(s.releaseLease({ kind: "task", key, holder: "A" }), false);
  assert.equal(s.releaseLease({ kind: "task", key, holder: "B" }), true);
  assert.ok(Math.abs(s.ledgerNow() - Date.now()) < 5_000, "ledgerNow() is the DB clock in epoch ms");
  s.close();
});

test("postgres: two processes racing one lease produce exactly one winner", { skip: PG_SKIP }, async () => {
  const dir = tmpDir("facet-pg-race-");
  const helper = path.join(dir, "race.mjs");
  fs.writeFileSync(helper, `
import { createWorkStore } from ${JSON.stringify(STORE_MODULE)};
const [url, key, holder] = process.argv.slice(2);
const s = createWorkStore({ url });
console.log(JSON.stringify(s.acquireLease({ kind: "task", key, holder, ttlMs: 60_000, now: 1 })));
s.close();
`);
  const runOne = (holder, key) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, PG_URL, key, holder], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let errOut = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { errOut += chunk; });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) reject(new Error(`child ${holder} exited ${code}: ${out}\n${errOut}`));
      else resolve(JSON.parse(out.trim().split("\n").pop()));
    });
  });
  const key = uid("pg-race");
  const [a, b] = await Promise.all([runOne("A", key), runOne("B", key)]);
  const oks = [a, b].filter((r) => r.ok === true);
  assert.equal(oks.length, 1, `exactly one winner, got ${JSON.stringify([a, b])}`);
  const busy = [a, b].find((r) => r.ok === false);
  assert.equal(busy.code, "BUSY");
  assert.ok(["A", "B"].includes(busy.lease.holder));
});

test("postgres: a bad URL / unreachable server is a structured PG error, never a silent local fallback", () => {
  assert.throws(() => createWorkStore({ backend: "postgres" }), (err) => err.code === "PG_URL_REQUIRED");
  assert.throws(() => createWorkStore({ url: "http://x/y" }), (err) => err.code === "PG_URL_INVALID");
  assert.throws(
    () => createWorkStore({ url: "postgres://nobody@127.0.0.1:1/none?application_name=probe" }),
    (err) => err.code === "PG_UNAVAILABLE" || err.code === "PG_CONNECTION",
  );
});

test("postgres: the store reopens itself after its backend is killed", { skip: PG_SKIP }, () => {
  // A fleet node outlives its TCP connection. Live evidence that this matters:
  // win-admin's `work up` sat alive for 20 minutes ticking
  // `PG_CONNECTION pg connection is closed`, stopped heartbeating, and its
  // registry row silently turned `stale` - a supervisor sees "Running" and
  // never restarts it. Reopening has to be the store's job.
  const tag = uid("rc").slice(0, 48);
  const url = `${PG_URL}${PG_URL.includes("?") ? "&" : "?"}application_name=${tag}`;
  const store = createWorkStore({ url });
  const nodeId = uid("rc-node");
  store.putNode({ nodeId, heartbeatAt: Date.now(), staleAfterMs: 60_000 });
  assert.equal(store.connection().reconnects, 0);
  assert.equal(store.connection().open, true);

  const killer = createSyncPgClient(PG_URL);
  try {
    const killed = killer.query(
      "SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE application_name = $1",
      [tag],
    );
    assert.equal(killed.rows.length, 1, "the store's backend is visible under its application_name");
    assert.equal(String(killed.rows[0].ok), "t");
  } finally {
    killer.close();
  }

  // The in-flight call may die with the socket; the next one must heal.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { store.listNodes(); break; } catch (err) {
      assert.ok(["PG_CONNECTION", "PG_TIMEOUT", "PG_UNAVAILABLE"].includes(err.code), `unexpected error ${err.code}`);
    }
  }
  assert.ok(store.listNodes().some((node) => node.nodeId === nodeId), "the reopened connection reads the same ledger");
  const health = store.connection();
  assert.equal(health.open, true);
  assert.ok(health.reconnects >= 1, "the store reports the reopen");
  assert.ok(health.lastReconnectAt > 0);
  store.putNode({ nodeId, heartbeatAt: Date.now() + 1, staleAfterMs: 60_000 });
  assert.ok(store.listNodes().some((node) => node.nodeId === nodeId), "writes work on the healed connection");
  store.deleteNode(nodeId);
  store.close();
});

