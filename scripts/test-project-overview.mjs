#!/usr/bin/env node
// ── Project overview (improve-flow-board-and-projects 4.3) ──────────────────
//
// A composite read over four surfaces that already exist. The rule this file
// exists to pin: a failing reader is UNKNOWN, never 0. "not readable" and
// "read zero rows" are different facts, and a count that collapses them is how
// an empty overview looks exactly like a broken one.
//
//   node --test scripts/test-project-overview.mjs

import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "project-overview-"));
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const { registerFlowRoutes } = await import("../server/routes/flows.js");
const { createTaskFlowDatabase } = await import("../server/task-flow-db.js");

const openServers = new Set();
test.afterEach(() => {
  for (const s of openServers) {
    try { s.close(); } catch { /* already closed */ }
  }
  openServers.clear();
});

async function harness(readers) {
  const app = express();
  app.use(express.json());
  const ctx = {
    app,
    taskFlowDatabase: createTaskFlowDatabase({ file: path.join(tmpRoot, `o-${Math.random().toString(36).slice(2)}.db`) }),
    flowExists: { persona: () => true },
  };
  registerFlowRoutes(ctx, readers ? { overviewReaders: readers } : {});
  const server = app.listen(0, "127.0.0.1");
  openServers.add(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${server.address().port}`;
}

const get = async (base, url) => {
  const r = await fetch(`${base}${url}`);
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

test("every reader reports its own value", async () => {
  const base = await harness({ sessions: () => 11, collections: () => 3, tasks: () => 5, cards: () => 7, pendingSignOff: () => 2 });
  const r = await get(base, "/api/projects/p1/overview");
  assert.equal(r.status, 200);
  assert.equal(r.body.sessions.value, 11);
  assert.equal(r.body.collections.value, 3);
  assert.equal(r.body.tasks.value, 5);
  assert.equal(r.body.cards.value, 7);
  assert.equal(r.body.pendingSignOff.value, 2);
});

test("a failing reader is unknown, never 0, and the others still answer", async () => {
  const base = await harness({
    sessions: () => { throw new Error("db unavailable"); },
    collections: () => 0,
    tasks: () => { throw new Error("engine not ready"); },
    cards: () => 4,
    pendingSignOff: () => 1,
  });
  const r = await get(base, "/api/projects/p1/overview");
  assert.equal(r.status, 200, "a broken reader must not take the whole overview down");
  assert.equal(r.body.sessions.ok, false);
  assert.equal(r.body.sessions.value, undefined, "no fabricated 0");
  assert.match(r.body.sessions.reason, /db unavailable/, "the real reason rides along");
  assert.equal(r.body.tasks.ok, false);
  assert.equal(r.body.collections.ok, true, "an honest 0 is still a valid reading");
  assert.equal(r.body.collections.value, 0);
  assert.equal(r.body.cards.value, 4);
});

test("the default bucket is addressed as `default`", async () => {
  let seen = "unset";
  const base = await harness({
    sessions: (target) => { seen = target; return 1; },
    collections: () => 1, tasks: () => 1, cards: () => 1, pendingSignOff: () => 0,
  });
  const r = await get(base, "/api/projects/default/overview");
  assert.equal(r.body.projectId, "default");
  assert.equal(seen, null, "`default` reaches the readers as null — the unattributed bucket");
});
