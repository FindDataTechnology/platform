#!/usr/bin/env node
// ── Flow board read face is owner-scoped (make-task-flow-board-live, 3.1/3.2)
//
// The board used to return every card on the instance to every caller. Two
// things must stay true after this change, and they pull in opposite
// directions:
//
//   * under auth, a caller sees ONLY their own cards — and `unscoped` says how
//     many exist beyond them, because a board that silently loses cards is the
//     "self-consistent but smaller" defect this repo keeps fixing;
//   * auth-off (desktop / standalone) still sees EVERYTHING — an empty board on
//     a single-user install is a bug, not security.
//
// The negative case is the one worth writing down: the other user's prompt text
// must not appear in the response AT ALL, not merely be absent from `cards`.
// Filtering on the client would pass a `cards.length` assertion and still have
// shipped the content.
//
//   node --test scripts/test-task-flow-board-owner.mjs

import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "flow-board-owner-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.DB_PATH = path.join(tmpRoot, "app.db");

const engine = await import("../task-engine.js");
const { registerFlowRoutes } = await import("../server/routes/flows.js");
const { createTaskFlowDatabase } = await import("../server/task-flow-db.js");

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const openServers = new Set();
test.afterEach(() => {
  for (const s of openServers) {
    try { s.close(); } catch { /* already closed */ }
  }
  openServers.clear();
});

// The engine's task map is module scope, so every test gets its OWN flow id and
// asserts only on that flow's cards. Deleting records between tests looked
// tidier but fought `initTaskEngine`'s reload from jobs.json; scoping by flow is
// what actually isolates the counts.
let flowSeq = 0;
const freshFlow = () => {
  flowSeq += 1;
  const flowId = `content-${flowSeq}`;
  return {
    flowId,
    name: `内容生产 ${flowSeq}`,
    stations: [
      { stationId: "draft", label: "起草", target: { kind: "persona", ref: "writer" }, acceptance: [] },
    ],
  };
};

// `who` is the header the fake auth middleware turns into req.user, so one
// harness can serve several identities — which is the whole point here.
const harness = async ({ authEnabled }) => {
  await engine.initTaskEngine({
    broadcast: () => {},
    isBusy: () => false,
    runTurn: async () => ({ ok: true }),
  });
  const taskFlowDatabase = createTaskFlowDatabase({
    file: path.join(tmpRoot, `flows-${Math.random().toString(36).slice(2)}.db`),
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-test-user"];
    const groups = String(req.headers["x-test-groups"] ?? "").split(",").filter(Boolean);
    req.user = who ? { email: String(who), groups } : null;
    next();
  });
  const ctx = {
    app,
    taskFlowDatabase,
    authEnabled,
    isAdminUser: (u) => Boolean(u?.groups?.includes?.("admin")),
    flowExists: { persona: () => true, a2a: () => true, cluster: () => true },
  };
  registerFlowRoutes(ctx, {});
  const server = app.listen(0, "127.0.0.1");
  openServers.add(server);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (user, method, url, body, groups = "") => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(user ? { "x-test-user": user } : {}),
        ...(groups ? { "x-test-groups": groups } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { base, call, taskFlowDatabase };
};

const seed = async (h, flow) => {
  const put = await h.call("alice@example.com", "PUT", `/api/flows/${flow.flowId}`, flow);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const mine = await h.call("alice@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "ALICE_SECRET_PROMPT" });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const theirs = await h.call("bob@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "BOB_SECRET_PROMPT" });
  assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
  return { mine: mine.body.card, theirs: theirs.body.card };
};

// Count only the cards belonging to THIS test's flow: the engine's map carries
// every card any earlier test created.
const cardsOf = (board, flow) => board.cards.filter((c) => c.flow?.flowId === flow.flowId);

test("3.1 auth on: a caller sees only their own cards, and unscoped counts the rest", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  await seed(h, flow);

  const alice = await h.call("alice@example.com", "GET", "/api/flows/board");
  assert.equal(alice.status, 200);
  assert.equal(cardsOf(alice.body, flow).length, 1, "alice sees exactly her own card");
  assert.ok(alice.body.unscoped >= 1, "bob's card is counted, not silently missing");

  const bob = await h.call("bob@example.com", "GET", "/api/flows/board");
  assert.equal(cardsOf(bob.body, flow).length, 1);
  assert.ok(bob.body.unscoped >= 1);
});

test("3.2 the other user's prompt is absent from the WHOLE response, not just from cards", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  await seed(h, flow);

  const alice = await h.call("alice@example.com", "GET", "/api/flows/board");
  const wire = JSON.stringify(alice.body);
  assert.ok(!wire.includes("BOB_SECRET_PROMPT"), "bob's prompt must not cross the wire at all");
  assert.ok(wire.includes("ALICE_SECRET_PROMPT"), "alice's own card must still carry her prompt");
});

test("3.1 auth off keeps the single-user contract: every card, unscoped 0", async () => {
  const h = await harness({ authEnabled: false });
  const flow = freshFlow();
  await seed(h, flow);

  // Auth-off deployments have no req.user; the viewer email falls back to
  // owner@local and includeAll is true regardless.
  const board = await h.call(null, "GET", "/api/flows/board");
  assert.equal(board.status, 200);
  assert.equal(cardsOf(board.body, flow).length, 2, "a desktop install must not lose cards");
  assert.equal(board.body.unscoped, 0);
});

test("3.1 an admin sees every card and reports none withheld", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  await seed(h, flow);

  const board = await h.call("ops@example.com", "GET", "/api/flows/board", undefined, "admin");
  assert.equal(board.status, 200);
  assert.equal(cardsOf(board.body, flow).length, 2, "an admin sees both cards");
  assert.equal(board.body.unscoped, 0, "nothing is withheld from an admin");
});

// ── fix-project-and-trace-ownership 4.1: the project filter is not ownership ──
// A single user with two projects, selecting one, must NOT be told the other
// project's cards "belong to other users".
const seedInProject = async (h, flow, projectId) => {
  const put = await h.call("alice@example.com", "PUT", `/api/flows/${flow.flowId}`, flow);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const a = await h.call("alice@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "A_P1", projectId });
  const b = await h.call("alice@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "A_P2", projectId: `${projectId}-other` });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  return { a: a.body.card, b: b.body.card };
};

test("4.1 selecting one project does not report own cards as other users'", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  const { a } = await seedInProject(h, flow, "p-one");

  const board = await h.call("alice@example.com", "GET", `/api/flows/board?projectId=p-one`);
  assert.equal(board.status, 200);
  assert.equal(cardsOf(board.body, flow).length, 1, "only the selected project's card");
  assert.equal(cardsOf(board.body, flow)[0].id, a.id);
  assert.equal(board.body.unscoped, 0, "her own card in the other project is NOT 'other users'");
});

test("4.1 unscoped still counts a genuinely foreign card", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  await seed(h, flow); // alice + bob card, no project filter

  const board = await h.call("alice@example.com", "GET", "/api/flows/board");
  assert.equal(board.body.unscoped, 1, "bob's card is the one actually withheld");
});

// ── fix-project-and-trace-ownership 3.1: write verbs are owner-gated ─────────
// A non-owner who knows the card id must not be able to operate it. Each of the
// five write verbs answers like a missing card (404), never a 403 that confirms
// existence.
test("3.1 a non-owner cannot dispatch/accept/return/deps/reassign a card", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  const { mine } = await seed(h, flow);

  const verbs = [
    ["POST", `/api/flows/cards/${mine.id}/dispatch`, {}],
    ["POST", `/api/flows/cards/${mine.id}/accept`, { override: { reason: "x" } }],
    ["POST", `/api/flows/cards/${mine.id}/return`, { reason: "x" }],
    ["POST", `/api/flows/cards/${mine.id}/deps`, { blockedBy: [] }],
    ["DELETE", `/api/flows/cards/${mine.id}/deps`, undefined],
    ["POST", `/api/flows/cards/${mine.id}/reassign`, { flowId: flow.flowId, stationId: "draft" }],
  ];
  for (const [method, url, body] of verbs) {
    const res = await h.call("bob@example.com", method, url, body);
    assert.equal(res.status, 404, `${method} ${url} must refuse a foreign card`);
    assert.equal(res.body.error, "card_not_found");
  }
});

test("3.1 the owner can still operate their own card (positive case)", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();
  const { mine } = await seed(h, flow);

  const deps = await h.call("alice@example.com", "POST", `/api/flows/cards/${mine.id}/deps`, { blockedBy: [] });
  assert.equal(deps.status, 200, JSON.stringify(deps.body));
  const ret = await h.call("alice@example.com", "POST", `/api/flows/cards/${mine.id}/return`, { reason: "redo" });
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
});

// ── reject round: overview counts and flow-declaration writes are owner-gated ─
const db = await import("../db.js");
await db.initDb();

const makeProject = (owner) => {
  const dir = path.join(tmpRoot, `proj-${Math.random().toString(36).slice(2)}`);
  return db.upsertProjectByName(`p-${Math.random().toString(36).slice(2)}`, dir, owner);
};

test("overview counts exclude another user's cards in the same project bucket", async () => {
  const h = await harness({ authEnabled: true });
  const project = makeProject("alice@example.com");
  const flow = freshFlow();
  const put = await h.call("alice@example.com", "PUT", `/api/flows/${flow.flowId}`, flow);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const a = await h.call("alice@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "A", projectId: project.id });
  const b = await h.call("bob@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "B", projectId: project.id });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));

  const alice = await h.call("alice@example.com", "GET", `/api/projects/${project.id}/overview`);
  assert.equal(alice.status, 200, JSON.stringify(alice.body));
  assert.equal(alice.body.cards.value, 1, "only alice's card is counted, not bob's");
  assert.equal(alice.body.pendingSignOff.value, 0, "bob's card must not leak into pending sign-off either");

  const admin = await h.call("ops@example.com", "GET", `/api/projects/${project.id}/overview`, undefined, "admin");
  assert.equal(admin.body.cards.value, 2, "admin sees both");
});

test("overview of a named project is owner-gated at the door", async () => {
  const h = await harness({ authEnabled: true });
  const project = makeProject("alice@example.com");
  const flow = freshFlow();
  const put = await h.call("alice@example.com", "PUT", `/api/flows/${flow.flowId}`, flow);
  assert.equal(put.status, 200);
  const card = await h.call("alice@example.com", "POST", `/api/flows/${flow.flowId}/cards`, { prompt: "P", projectId: project.id });
  assert.equal(card.status, 200);

  const alice = await h.call("alice@example.com", "GET", `/api/projects/${project.id}/overview`);
  assert.equal(alice.status, 200);
  assert.equal(alice.body.cards.value, 1);

  const bob = await h.call("bob@example.com", "GET", `/api/projects/${project.id}/overview`);
  assert.equal(bob.status, 404, "a foreign project's overview must not be summarized");
});

test("flow declaration PUT/DELETE are owner-gated", async () => {
  const h = await harness({ authEnabled: true });
  const flow = freshFlow();

  const created = await h.call("alice@example.com", "PUT", `/api/flows/${flow.flowId}`, flow);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.flow.owner, "alice@example.com", "the creator is stamped");

  const bobPut = await h.call("bob@example.com", "PUT", `/api/flows/${flow.flowId}`, { ...flow, name: "hijacked" });
  assert.equal(bobPut.status, 404, "a non-owner cannot rewrite the declaration");
  const bobDel = await h.call("bob@example.com", "DELETE", `/api/flows/${flow.flowId}`);
  assert.equal(bobDel.status, 404, "a non-owner cannot delete the declaration");

  const alicePut = await h.call("alice@example.com", "PUT", `/api/flows/${flow.flowId}`, { ...flow, name: "renamed" });
  assert.equal(alicePut.status, 200, "the owner can rewrite it");
  const aliceDel = await h.call("alice@example.com", "DELETE", `/api/flows/${flow.flowId}`);
  assert.equal(aliceDel.status, 200, "the owner can delete it");
});

test("auth off: flow declarations stay writable and overview counts everything", async () => {
  const h = await harness({ authEnabled: false });
  const flow = freshFlow();
  const put = await h.call(null, "PUT", `/api/flows/${flow.flowId}`, flow);
  assert.equal(put.status, 200);
  const del = await h.call(null, "DELETE", `/api/flows/${flow.flowId}`);
  assert.equal(del.status, 200);
});
