// Team-builder us-tb-self-iteration-usage route E2E over real loopback HTTP:
// A1  run cycle → evidence-backed sheet lands in the owner decision queue,
//     config is byte-for-byte unchanged before approval, approval through
//     POST /decisions/:itemId/approve is the only path that applies it;
// A3  thin usage → honest 「证据不足，不提案」 with no sheet in the queue.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-usage-iteration-routes-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

test.after(async () => {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

let fleetDb;
beforeEach(() => {
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
});

const ALIVE = (m) => ({ alive: m?.targetId !== "ghost", label: m?.targetId ?? "?", clusterName: null });
const DAY = 86_400_000;

function seedFleet({ fleetId, memberId = "m1" }) {
  fleetDb.createFleet({ id: fleetId, name: "使用自迭代路由队", ownerEmail: "owner@test" });
  fleetDb.createMember({
    id: memberId,
    fleetId,
    title: "运营岗",
    targetKind: "persona",
    targetId: "persona-ops",
    kpiSlots: [],
    memory: { guidance: "旧章程" },
    rbac: { version: 1, permissions: [{ action: "read", resource: "tool:memory_query" }] },
  });
  return { fleetId, memberId };
}

function addTurn({ fleetId, memberId, index, status, at, costUsd = 0.1 }) {
  fleetDb.appendTurnEvent({
    fleetId,
    memberId,
    source: "test",
    status,
    startedAt: at,
    endedAt: at + 1000,
    turnId: `turn-${fleetId}-${index}`,
    usage: { input: 100, output: 50 },
    pricing: { inputUsd: costUsd, outputUsd: 0, cacheWriteUsd: 0, cacheReadUsd: 0, pricingAt: at },
    metering: { provider: "test-provider", carrier: "local", model: "test-model" },
  });
}

async function startApp() {
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: ALIVE });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { server, call };
}

test("routes A1: run → sheet in owner decision queue → approve applies config; before approval config is unchanged", async () => {
  const { fleetId, memberId } = seedFleet({ fleetId: "fleet-usage-route-a1" });
  const base = Date.now();
  addTurn({ fleetId, memberId, index: 0, status: "ok", at: base - 2 * DAY });
  addTurn({ fleetId, memberId, index: 1, status: "failed", at: base - 2 * DAY + 1000 });
  addTurn({ fleetId, memberId, index: 2, status: "failed", at: base - DAY });
  addTurn({ fleetId, memberId, index: 3, status: "failed", at: base - DAY + 1000 });

  const { server, call } = await startApp();
  try {
    // Run a cycle: real HTTP → real fleet db → real ledger tables.
    const before = fleetDb.getMember(memberId);
    const run = await call("POST", `/api/fleets/${fleetId}/usage-iterations/run`, { now: Date.now() + 50 });
    assert.equal(run.status, 200);
    assert.equal(run.body.status, "proposed");
    assert.equal(run.body.proposed, true);
    assert.deepEqual(run.body.configDiff, []);
    assert.equal(run.body.evidence.rounds, 4);
    assert.equal(run.body.evidence.metrics.failed, 3);
    assert.equal(run.body.evidence.evidenceRefs.turns.length, 4);
    assert.ok(Math.abs(run.body.evidence.metrics.costUsd - 0.4) < 1e-6);
    assert.equal(run.body.decision.itemType, "usage-iteration");
    assert.equal(run.body.decision.state, "open");
    assert.equal(run.body.decision.route, "owner");

    // The sheet is what the owner's decision queue lists.
    const queue = await call("GET", `/api/fleets/${fleetId}/decisions`);
    assert.equal(queue.status, 200);
    const item = queue.body.decisions.find((d) => d.id === run.body.decision.id);
    assert.ok(item, "usage-iteration sheet is in the owner decision queue");
    assert.equal(item.itemType, "usage-iteration");
    assert.equal(item.detail.evidence.rounds, 4);

    // Cycle history is readable.
    const list = await call("GET", `/api/fleets/${fleetId}/usage-iterations`);
    assert.equal(list.status, 200);
    assert.equal(list.body.schema, "team-usage-iteration/v1");
    assert.equal(list.body.iterations.length, 1);
    assert.equal(list.body.iterations[0].state, "proposed");
    assert.equal(list.body.iterations[0].evidence.rounds, 4);

    // Before approval: team config byte-for-byte unchanged.
    assert.deepEqual(fleetDb.getMember(memberId).memory, before.memory);

    // Approve via the real decision route — the only path that mutates config.
    const approve = await call("POST", `/api/fleets/${fleetId}/decisions/${item.id}/approve`, {
      choice: "approve",
    });
    assert.equal(approve.status, 200);
    assert.equal(approve.body.decision.state, "approved");
    assert.equal(approve.body.usageIteration.ok, true);
    assert.equal(approve.body.usageIteration.alreadyApplied, false);
    assert.equal(approve.body.usageIteration.configDiff.length, 1);
    assert.equal(approve.body.usageIteration.configDiff[0].field, "memory");
    assert.match(fleetDb.getMember(memberId).memory.guidance, /近 4 轮中失败 3 轮/);

    const after = await call("GET", `/api/fleets/${fleetId}/usage-iterations`);
    assert.equal(after.body.iterations[0].state, "applied");
    assert.ok(after.body.iterations[0].appliedAt);

    // Approving again must not re-apply (state is terminal for apply).
    const again = await call("POST", `/api/fleets/${fleetId}/decisions/${item.id}/approve`, {
      choice: "approve",
    });
    assert.equal(again.status, 409);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("routes A1: rejecting the sheet leaves config untouched and marks the proposal rejected", async () => {
  const { fleetId, memberId } = seedFleet({ fleetId: "fleet-usage-route-reject" });
  const base = Date.now();
  for (let i = 0; i < 4; i += 1) {
    addTurn({ fleetId, memberId, index: i, status: i === 0 ? "ok" : "failed", at: base - DAY + i * 1000 });
  }

  const { server, call } = await startApp();
  try {
    const run = await call("POST", `/api/fleets/${fleetId}/usage-iterations/run`, { now: Date.now() + 50 });
    assert.equal(run.status, 200);
    assert.equal(run.body.status, "proposed");

    const reject = await call("POST", `/api/fleets/${fleetId}/decisions/${run.body.decision.id}/reject`, {
      note: "先不改",
    });
    assert.equal(reject.status, 200);
    assert.equal(reject.body.decision.state, "rejected");
    assert.equal(reject.body.usageIteration.ok, true);
    assert.equal(reject.body.usageIteration.iteration.state, "rejected");
    assert.deepEqual(fleetDb.getMember(memberId).memory, { guidance: "旧章程" });
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("routes A3: thin usage reports 证据不足，不提案 over HTTP and creates no decision sheet", async () => {
  const { fleetId, memberId } = seedFleet({ fleetId: "fleet-usage-route-a3" });
  addTurn({ fleetId, memberId, index: 0, status: "ok", at: Date.now() - DAY });

  const { server, call } = await startApp();
  try {
    const run = await call("POST", `/api/fleets/${fleetId}/usage-iterations/run`, { now: Date.now() + 50 });
    assert.equal(run.status, 200);
    assert.equal(run.body.status, "insufficient_evidence");
    assert.equal(run.body.proposed, false);
    assert.equal(run.body.message, "证据不足，不提案");
    assert.equal(run.body.decision, null);
    assert.deepEqual(run.body.configDiff, []);
    assert.equal(run.body.evidence.rounds, 1);

    const queue = await call("GET", `/api/fleets/${fleetId}/decisions`);
    assert.equal(queue.status, 200);
    assert.equal(queue.body.decisions.length, 0);

    const list = await call("GET", `/api/fleets/${fleetId}/usage-iterations`);
    assert.equal(list.status, 200);
    assert.equal(list.body.iterations.length, 1);
    assert.equal(list.body.iterations[0].state, "insufficient_evidence");
    assert.equal(list.body.iterations[0].summary, "证据不足，不提案");
  } finally {
    await new Promise((r) => server.close(r));
  }
});