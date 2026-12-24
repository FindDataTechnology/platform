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
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore, chooseBackend, WORK_BOOK_FILES } from "../packages/facet-kernel/src/work-store.js";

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

// ── Book identity (facet-work-route 2.2 / substrate-kernel 任务归用户根) ─────
//
// `auto` used to pick by runtime alone. One user root then held two books the
// moment two harnesses disagreed about node:sqlite, and each saw zero tasks —
// the schedule vanished when you changed harness. These pin "follow the book".

test("auto follows the book already in the root, not the runtime", () => {
  const dir = tmpDir("facet-book-");
  // A jsonl book already exists (a harness without node:sqlite made it).
  fs.writeFileSync(path.join(dir, WORK_BOOK_FILES.jsonl), "");
  const s = createWorkStore({ dir });
  assert.equal(s.backend, "jsonl", "auto must follow the jsonl book already in this root");
  s.putTask(task("kept"));
  s.close();

  const reopened = createWorkStore({ dir });
  assert.equal(reopened.backend, "jsonl");
  assert.equal(reopened.getTask("kept").id, "kept", "the next harness reads the same book — the task is not lost");
  assert.equal(fs.existsSync(path.join(dir, WORK_BOOK_FILES.sqlite)), false, "no second, empty sqlite book was started beside it");
  reopened.close();
});

test("auto refuses to start a second book when the root holds sqlite this runtime cannot read", () => {
  const dir = tmpDir("facet-book-refuse-");
  fs.writeFileSync(path.join(dir, WORK_BOOK_FILES.sqlite), "");
  assert.throws(
    () => chooseBackend({ root: dir, hasSqlite: false }),
    (err) => err.code === "BACKEND_UNAVAILABLE" && err.details.backend === "sqlite" && err.details.legal.length > 0,
  );
  assert.equal(chooseBackend({ root: dir, hasSqlite: true }), "sqlite");
  assert.equal(chooseBackend({ root: dir }), "sqlite", "this runtime ships node:sqlite, so the existing book opens");
});

test("a fresh root records which book it created, so the next opener follows it", () => {
  const dir = tmpDir("facet-book-fresh-");
  const first = createWorkStore({ dir });
  const chosen = first.backend;
  assert.ok(["sqlite", "jsonl"].includes(chosen));
  first.putTask(task("first"));
  first.close();
  assert.equal(fs.existsSync(path.join(dir, WORK_BOOK_FILES[chosen])), true, "the chosen book exists on disk");
  const second = createWorkStore({ dir });
  assert.equal(second.backend, chosen, "the next opener follows the recorded book");
  assert.equal(second.getTask("first").id, "first");
  second.close();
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
