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
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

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
