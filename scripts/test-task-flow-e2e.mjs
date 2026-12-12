#!/usr/bin/env node
// ── End-to-end: one card through the whole lifecycle (add-task-flow, task 8.1)
//
// 待安排 → 派单 → 执行 → 待签收 → 签收 → 已完成, then a mid-flight takeover
// into another flow with the session and history intact.
//
// This is the integration face: it drives the REAL routes and the REAL engine,
// so a passing run means the pieces agree, not that each piece passes alone.
//
//   node --test scripts/test-task-flow-e2e.mjs

import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "task-flow-e2e-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.DB_PATH = path.join(tmpRoot, "app.db");

const engine = await import("../task-engine.js");
// 6.1: task records live in the work route — a boot without a cell loads
// nothing. The harness boots the REAL cell (the same seam cron.initCron uses),
// one per fixture root; a "reload" is a second cell over the SAME root.
const { FacetWorkCell } = await import("../server/facet-work-cell.js");
const { registerFlowRoutes } = await import("../server/routes/flows.js");
const { createTaskFlowDatabase } = await import("../server/task-flow-db.js");
const { columnOf } = await import("../web/src/lib/flow-board.ts");

const cells = [];
test.after(() => {
  for (const cell of cells) {
    try { cell.close(); } catch { /* already closed */ }
  }
  rmSync(tmpRoot, { recursive: true, force: true });
});
const open = new Set();
test.afterEach(() => { for (const s of open) { try { s.close(); } catch { /* closed */ } } open.clear(); });

let harnessSeq = 0;
async function newCell(root = path.join(tmpRoot, `facet-${++harnessSeq}`)) {
  const cell = await new FacetWorkCell({ root, holder: `flow-e2e-${harnessSeq}` }).init();
  cells.push(cell);
  return cell;
}

async function harness() {
  const turns = [];
  await engine.initTaskEngine({
    broadcast: () => {},
    isBusy: () => false,
    runTurn: async (t) => {
      turns.push(t.id);
      return { ok: true };
    },
    facetWorkCell: await newCell(),
  });
  const taskFlowDatabase = createTaskFlowDatabase({ file: path.join(tmpRoot, `e2e-${Math.random().toString(36).slice(2)}.db`) });
  const app = express();
  app.use(express.json());
  registerFlowRoutes(
    { app, taskFlowDatabase, authEnabled: false, flowExists: { persona: () => true, a2a: () => true, cluster: () => true, tool: () => true } },
    {},
  );
  const server = app.listen(0, "127.0.0.1");
  open.add(server);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}`, taskFlowDatabase, turns };
}

const call = async (base, method, url, body) => {
  const res = await fetch(`${base}${url}`, {
    method, headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

const CONTENT = {
  flowId: "content",
  name: "内容生产",
  stations: [
    { stationId: "draft", label: "起草", target: { kind: "persona", ref: "writer" }, acceptance: [{ id: "has", kind: "artifact-exists", target: "draft.md" }] },
    { stationId: "publish", label: "发布", target: { kind: "persona", ref: "publisher" }, acceptance: [{ id: "ok", kind: "command-succeeds", target: "npm run publish" }] },
  ],
};

const RESEARCH = {
  flowId: "research",
  name: "研究工作",
  stations: [{ stationId: "review", label: "复核", target: { kind: "persona", ref: "reviewer" }, acceptance: [] }],
};

test("8.1 full lifecycle, then a takeover that keeps session and history", async () => {
  const h = await harness();
  await call(h.base, "PUT", "/api/flows/content", CONTENT);
  await call(h.base, "PUT", "/api/flows/research", RESEARCH);

  // 待安排
  const created = await call(h.base, "POST", "/api/flows/content/cards", { prompt: "写年度报告", stationId: "draft", title: "年度报告" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  let card = created.body.card;
  assert.equal(columnOf(card), "backlog", "creation lands in backlog, not running");

  // 派单 → 执行 → 待签收
  assert.equal((await call(h.base, "POST", `/api/flows/cards/${card.id}/dispatch`, {})).status, 200);
  for (let i = 0; i < 100; i += 1) {
    card = engine.getTask(card.id);
    if (card.state === "done") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(card.state, "done", "the turn actually ran");
  // THE assertion this whole change exists for:
  assert.equal(columnOf(card), "review", "executed is NOT done");

  // 签收 → 已完成
  const accepted = await call(h.base, "POST", `/api/flows/cards/${card.id}/accept`, { artifacts: [{ path: "draft.md", bytes: 2048 }] });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(columnOf(engine.getTask(card.id)), "done", "only the ruling reaches done");

  // 接管: same card, another flow's station. Identity must not move.
  const before = engine.getRecord(card.id);
  const sessionId = before.sessionId;
  const historyLen = before.history.length;
  assert.ok(historyLen > 0, "the card has real history by now");

  const moved = await call(h.base, "POST", `/api/flows/cards/${card.id}/reassign`, { flowId: "research", stationId: "review", reason: "换组复核" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));

  const after = engine.getRecord(card.id);
  assert.equal(after.id, card.id, "task id unchanged");
  assert.equal(after.sessionId, sessionId, "session unchanged");
  assert.equal(after.history.length, historyLen, "history unchanged");
  assert.equal(after.flow.flowId, "research");
  assert.equal(after.flow.stationId, "review");
  // The previous flow's passing verdict did NOT travel — a new station starts unruled.
  assert.equal(after.flow.verdict, null);
  assert.equal(columnOf(engine.getTask(card.id)), "review", "a takeover reopens the card for sign-off");

  // The trail survives the session.
  const trail = h.taskFlowDatabase.reassignmentsOf(card.id);
  assert.equal(trail.length, 1);
  assert.equal(trail[0].from.flowId, "content");
  assert.equal(trail[0].to.flowId, "research");
  assert.equal(trail[0].reason, "换组复核");
});

test("6.4 agent front door: agent creates and comments; the human alone dispatches and accepts", async () => {
  // The split is a server-side approval gate, not a tool list. This drives the
  // real MCP bridge and the real human routes through one card so a passing
  // run means the two halves agree: the agent can move work along, but the
  // two rulings that commit it stay human.
  const h = await harness();
  await call(h.base, "PUT", "/api/flows/content", CONTENT);
  const AGENT = "flow-agent@example.com";

  const created = await call(h.base, "POST", "/api/flows/mcp/card_create", {
    ownerEmail: AGENT, flowId: "content", stationId: "draft", prompt: "起草年度报告", title: "年度报告",
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;
  assert.equal(columnOf(engine.getTask(id)), "backlog", "agent-created cards wait for arrangement");
  assert.equal(engine.getRecord(id).paused, true, "and are not enqueued by the agent");

  // Agent tries to dispatch/accept before the human does anything: refused
  // before any card lookup, and the card does not move.
  for (const verb of ["dispatch", "accept"]) {
    const denied = await call(h.base, "POST", `/api/flows/mcp/${verb}`, { ownerEmail: AGENT, id });
    assert.equal(denied.status, 403, `${verb} is human-only`);
    assert.equal(denied.body.error, "approval_gate_human_only");
  }
  assert.equal(engine.getRecord(id).flow.stationId, "draft", "a refusal is not a side effect");
  assert.equal(engine.getRecord(id).paused, true);

  // Human dispatches; execution ends in review, not done.
  assert.equal((await call(h.base, "POST", `/api/flows/cards/${id}/dispatch`, {})).status, 200);
  let card = engine.getTask(id);
  for (let i = 0; i < 100; i += 1) {
    card = engine.getTask(id);
    if (card.state === "done") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(columnOf(card), "review");

  // Agent comments — records only, station and verdict stay put.
  const commented = await call(h.base, "POST", "/api/flows/mcp/card_comment", {
    ownerEmail: AGENT, id, body: "已完成初稿",
  });
  assert.equal(commented.status, 200, JSON.stringify(commented.body));
  const shown = await call(h.base, "GET", `/api/flows/mcp/card_show?ownerEmail=${encodeURIComponent(AGENT)}&id=${id}`);
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal(shown.body.comments.items.at(-1).body, "已完成初稿");
  assert.equal(shown.body.card.flow.stationId, "draft", "commenting did not move the card");
  assert.equal(shown.body.card.flow.verdict ?? null, null, "commenting did not rule");

  // Still refused mid-flight, after the turn has run.
  const midflight = await call(h.base, "POST", "/api/flows/mcp/dispatch", { ownerEmail: AGENT, id });
  assert.equal(midflight.status, 403);
  assert.equal(midflight.body.error, "approval_gate_human_only");

  // Human accepts; only the ruling reaches done.
  const accepted = await call(h.base, "POST", `/api/flows/cards/${id}/accept`, {
    artifacts: [{ path: "draft.md", bytes: 2048 }],
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(columnOf(engine.getTask(id)), "done");
});

test("8.2 rollback rehearsal: without the flow field, the engine behaves as before", async () => {
  // The rollback story must be true, not aspirational: a record with NO flow
  // attribution runs, persists and reloads exactly like a pre-change record.
  // After 6.1 "persists and reloads" is the work route's business: a second cell
  // over the SAME root is the process-shaped restart (there is no host file).
  const root = path.join(tmpRoot, "facet-reload");
  const turns = [];
  await engine.initTaskEngine({
    broadcast: () => {}, isBusy: () => false,
    runTurn: async (t) => { turns.push(t.id); return { ok: true }; },
    facetWorkCell: await newCell(root),
  });
  const t = engine.createManualTask({ prompt: "no flow at all", persona: "p1" });
  for (let i = 0; i < 100 && turns.length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(turns, [t.id], "a flow-less card still runs");

  await engine.whenTasksPersisted();
  await engine.initTaskEngine({
    broadcast: () => {}, isBusy: () => false,
    runTurn: async () => ({ ok: true }),
    facetWorkCell: await newCell(root),
  });
  const reloaded = engine.getRecord(t.id);
  assert.ok(reloaded, "survives the reload");
  assert.equal(reloaded.flow ?? null, null, "no flow attribution is the honest absence");
});
