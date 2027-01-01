#!/usr/bin/env node
// ── Trace read face is owner-scoped (fix-project-and-trace-ownership 2.1) ────
//
// A trace row carries the raw turn payload (prompts, tool results) — as private
// as the chat session it belongs to. It used to be readable by ANY caller who
// knew a session id. The gate must reuse the chat-history ownership check, not
// invent a second one:
//   • under auth, you list/read only turns of sessions you own (admin sees all);
//   • a foreign turn answers exactly like a missing one (404), so the response
//     does not confirm it exists; and
//   • auth-off keeps the single-user contract (everything visible).
//
//   node --test scripts/test-trace-ownership.mjs

import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "trace-owner-"));
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.TRACE_DB_PATH = path.join(tmpRoot, "trace.db");

const db = await import("../db.js");
const trace = await import("../server/trace.js");
const { registerTraceRoutes } = await import("../server/routes/trace.js");

test.after(async () => {
  await trace.shutdownTrace?.();
  rmSync(tmpRoot, { recursive: true, force: true });
});

await db.initDb();
await trace.initTrace();

const seedSession = (id, owner) => {
  db.upsertSession(id, id, new Date().toISOString(), new Date().toISOString());
  if (owner) db.stampSessionOwner(id, owner);
};
const seedTurn = (sessionId, turnId) => {
  // turn/end forces a flush so the row is immediately queryable.
  trace.record(
    { method: "session.event", params: { event: { type: "turn/end", data: { kind: "ok" } } } },
    { sessionId, turnId },
  );
};

seedSession("s-alice", "alice@example.com");
seedSession("s-bob", "bob@example.com");
seedSession("s-legacy", null);
seedTurn("s-alice", "t-alice");
seedTurn("s-bob", "t-bob");
seedTurn("s-legacy", "t-legacy");

const harness = async ({ authEnabled }) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-test-user"];
    const groups = String(req.headers["x-test-groups"] ?? "").split(",").filter(Boolean);
    req.user = who ? { email: String(who), groups } : null;
    next();
  });
  registerTraceRoutes({ app, authEnabled, isAdminUser: (u) => Boolean(u?.groups?.includes?.("admin")) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (user, url, groups = "") => {
    const res = await fetch(`${base}${url}`, {
      headers: { ...(user ? { "x-test-user": user } : {}), ...(groups ? { "x-test-groups": groups } : {}) },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { call, close: () => server.close() };
};

test("auth on: a caller lists only their own turns", async () => {
  const h = await harness({ authEnabled: true });
  try {
    const alice = await h.call("alice@example.com", "/api/trace/turns");
    assert.equal(alice.status, 200);
    const ids = alice.body.turns.map((t) => t.turnId);
    assert.deepEqual(ids, ["t-alice"], "only alice's session turn");
    assert.ok(!JSON.stringify(alice.body).includes("t-bob"), "bob's turn id must not cross the wire");
    assert.ok(!JSON.stringify(alice.body).includes("t-legacy"), "NULL-owner legacy rows are admin-only");
  } finally { h.close(); }
});

test("auth on: reading a foreign turn answers like a missing one (404)", async () => {
  const h = await harness({ authEnabled: true });
  try {
    const bobReadsAlice = await h.call("bob@example.com", "/api/trace/turns/t-alice");
    assert.equal(bobReadsAlice.status, 404);
    assert.equal(bobReadsAlice.body.error, "turn not found", "no confirmation the turn exists");
    const aliceReadsAlice = await h.call("alice@example.com", "/api/trace/turns/t-alice");
    assert.equal(aliceReadsAlice.status, 200, "the owner can read it");
    assert.ok(Array.isArray(aliceReadsAlice.body.events));
  } finally { h.close(); }
});

test("auth on: an admin sees every turn", async () => {
  const h = await harness({ authEnabled: true });
  try {
    const admin = await h.call("ops@example.com", "/api/trace/turns", "admin");
    const ids = admin.body.turns.map((t) => t.turnId).sort();
    assert.deepEqual(ids, ["t-alice", "t-bob", "t-legacy"]);
    const read = await h.call("ops@example.com", "/api/trace/turns/t-bob", "admin");
    assert.equal(read.status, 200);
  } finally { h.close(); }
});

test("auth off keeps the single-user contract: every turn is readable", async () => {
  const h = await harness({ authEnabled: false });
  try {
    const all = await h.call(null, "/api/trace/turns");
    const ids = all.body.turns.map((t) => t.turnId).sort();
    assert.deepEqual(ids, ["t-alice", "t-bob", "t-legacy"]);
    const read = await h.call(null, "/api/trace/turns/t-bob");
    assert.equal(read.status, 200);
  } finally { h.close(); }
});
