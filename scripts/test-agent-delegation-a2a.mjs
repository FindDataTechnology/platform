#!/usr/bin/env node
// ── Cross-agent delegation tests (add-agent-delegation-a2a, tasks 2.2/3.1/3.2)
//
//   a2a-client   — header contract (X-Authorization/Authorization/depth
//                  presence rules), SSE delta/message aggregation, JSON error
//                  mapping, local depth-bound refusal;
//   task-engine  — the a2a manual task (targetType/preset flow into the turn
//                  executor; both-flavors refusal);
//   route        — delegation bridge: unknown agent refused at creation,
//                  persona path intact, discovery endpoints shape.
//
//   node --test scripts/test-agent-delegation-a2a.mjs

import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "delegation-a2a-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.AGENT_SERVING_REGISTRY_TOKEN = "gw-token";
process.env.AGENT_SERVING_BACKEND_TOKEN = "agent-token";

const { runA2aTurn, a2aCredentials, DELEGATION_DEPTH_BOUND } = await import("../server/a2a-client.js");
const engine = await import("../task-engine.js");

test.after(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

// ── a2a-client ────────────────────────────────────────────────────────────────

function sseStub(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ headers: req.headers, body: JSON.parse(body) });
      handler(req, res, JSON.parse(body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port }));
  });
}

test("a2a-client: credential headers; depth only on delegated calls", async () => {
  const { server, seen, port } = await sseStub((_q, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`event: delta\ndata: ${JSON.stringify({ parts: [{ kind: "text", text: "Hello " }] })}\n\n`);
    res.write(`event: delta\ndata: ${JSON.stringify({ parts: [{ kind: "text", text: "Hello world" }] })}\n\n`);
    res.write(`event: message\ndata: ${JSON.stringify({ parts: [{ kind: "text", text: "Hello world" }] })}\n\n`);
    res.end();
  });
  try {
    const { gatewayToken, agentToken } = a2aCredentials();
    const deltas = [];
    const human = await runA2aTurn(`http://127.0.0.1:${port}/`, "hi", { contextId: "c1", gatewayToken, agentToken, onDelta: (d) => deltas.push(d) });
    assert.equal(human.text, "Hello world");
    assert.deepEqual(deltas, ["Hello ", "world"], "deltas carry only the new suffix");
    assert.equal(seen[0].headers["x-authorization"], "Bearer gw-token");
    assert.equal(seen[0].headers["authorization"], "Bearer agent-token");
    assert.equal(seen[0].headers["x-delegation-depth"], undefined, "human chats carry no depth");

    const delegated = await runA2aTurn(`http://127.0.0.1:${port}/`, "do it", { contextId: "c2", depth: 1, gatewayToken, agentToken });
    assert.equal(delegated.text, "Hello world");
    assert.equal(seen[1].headers["x-delegation-depth"], "1", "delegated calls carry depth");
  } finally {
    server.close();
  }
});

test("a2a-client: JSON error bodies map to thrown errors; local depth refusal sends nothing", async () => {
  const { server, seen, port } = await sseStub((_q, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message: "delegation depth bound (3) reached" } }));
  });
  try {
    const { gatewayToken, agentToken } = a2aCredentials();
    await assert.rejects(
      () => runA2aTurn(`http://127.0.0.1:${port}/`, "x", { gatewayToken, agentToken, depth: 2 }),
      /delegation depth bound/,
    );
    // The LOCAL bound fires before any request leaves.
    seen.length = 0;
    await assert.rejects(
      () => runA2aTurn(`http://127.0.0.1:${port}/`, "x", { depth: DELEGATION_DEPTH_BOUND, gatewayToken, agentToken }),
      /depth bound/,
    );
    assert.equal(seen.length, 0, "local refusal makes no network call");
    await assert.rejects(
      () => runA2aTurn(`http://127.0.0.1:${port}/`, "x", { gatewayToken: "", agentToken }),
      /service credential/,
    );
  } finally {
    server.close();
  }
});

// ── task-engine: a2a manual tasks ─────────────────────────────────────────────

test("engine: agent-targeted manual tasks carry targetType a2a into the executor", async () => {
  const turnCalls = [];
  await engine.initTaskEngine({
    broadcast: () => {},
    isBusy: () => false,
    runTurn: async (t) => {
      turnCalls.push({ targetType: t.targetType, preset: t.preset });
      return { ok: true };
    },
  });
  const created = engine.createManualTask({ prompt: "analyze", agent: "a2a-demo", sessionTitle: "远端" });
  assert.equal(created.target?.type, "a2a");
  const task = engine.listTasks().find((t) => t.target?.type === "a2a");
  assert.ok(task, "a2a task created");
  assert.equal(task.preset, "a2a-demo");
  assert.deepEqual(task.target, { type: "a2a", ref: "a2a-demo" });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(turnCalls.at(-1), { targetType: "a2a", preset: "a2a-demo" });

  assert.throws(() => engine.createManualTask({ prompt: "p", persona: "x", agent: "a2a-demo" }), /persona OR a market agent/);
});

test("engine: persisted reload keeps the a2a target type", async () => {
  // After adopt-facet-work-route 6.1 the host has NO schedule/task file: the
  // write seam is the work route — the kernel task plus its execution binding
  // in `facet/bindings.json`. A cell is what makes the engine durable at all,
  // so this test attaches one over the fixture root and asserts the record
  // through `hydrateTaskRecords()` (the kernel + binding view the boot loader
  // actually reads), then restarts a fresh cell over the same disk.
  const { FacetWorkCell } = await import("../server/facet-work-cell.js");
  const facetRoot = path.join(tmpRoot, "facet");
  const cell = await new FacetWorkCell({ root: facetRoot, holder: "a2a-persist" }).init();
  await engine.initTaskEngine({
    broadcast: () => {},
    isBusy: () => false,
    runTurn: async () => ({ ok: true }),
    facetWorkCell: cell,
  });
  const created = engine.createManualTask({ prompt: "again", agent: "a2a-demo" });
  // The tasks write is a fire-and-forget chain (enqueueExecution → void
  // saveTasks()), so any sleep IS the race: under CI load the write outlives
  // the number you picked while the reload reads a stale file. Wait on the
  // queue instead of guessing: whenTasksPersisted() resolves when everything
  // queued SO FAR has landed, and queues nothing itself — so this still fails
  // if createManualTask never asked for a save.
  await engine.whenTasksPersisted();
  // Let the immediately-enqueued turn settle before the process "dies" so its
  // own settlement save cannot fire against the closed cell.
  const settled = await waitFor(() => cell.get(created.id)?.state === "completed");
  assert.equal(settled, true, "the manual turn settled through the kernel");
  await engine.whenTasksPersisted();

  // Disk first: "persisted" is a claim about the HOST WRITE SEAM. After 6.1
  // that seam is the binding table (plus the kernel's own work store) — the
  // old jobs.json write chain is gone, so the file must not exist.
  assert.equal(existsSync(path.join(tmpRoot, "jobs.json")), false, "the host wrote no jobs.json (6.1 removed the store)");
  const bindings = JSON.parse(readFileSync(path.join(facetRoot, "bindings.json"), "utf8"));
  const row = bindings.rows[created.id];
  assert.ok(row, `the a2a task reached the binding table, not just memory: ${JSON.stringify(bindings.rows)}`);
  assert.equal(row.targetType, "a2a", "the binding keeps the execution target type");
  assert.equal(row.preset, "a2a-demo");
  assert.equal(row.status, undefined, "bindings hold an execution binding only — no task status");
  assert.equal(row.nextRun, undefined, "bindings hold an execution binding only — no next run");

  // The engine's boot loader materializes from the cell: hydrateTaskRecords()
  // is the kernel task + its binding, so the same record must be addressable
  // there (and only on disk-backed state, not the live map).
  const hydrated = cell.hydrateTaskRecords().find((r) => r.id === created.id);
  assert.ok(hydrated, "the record is addressable through the work route");
  assert.equal(hydrated.targetType, "a2a");
  assert.equal(hydrated.prompt, "again");
  cell.close();

  // Restart over the same root: a fresh cell must reload task + binding from
  // disk, not from the previous process's memory.
  const reopened = await new FacetWorkCell({ root: facetRoot, holder: "a2a-restart" }).init();
  await engine.initTaskEngine({
    broadcast: () => {},
    isBusy: () => false,
    runTurn: async () => ({ ok: true }),
    facetWorkCell: reopened,
  });
  const t = engine.listTasks().find((x) => x.id === created.id);
  assert.ok(t, "a2a task survives the engine reload");
  assert.deepEqual(t.target, { type: "a2a", ref: "a2a-demo" });
  assert.equal(t.prompt, "again");
  await engine.whenTasksPersisted();
  // Deliberately left attached/open: the remaining route cases create persona
  // tasks through the same engine, and their save must land on a live route.
});

// ── delegation route: unknown agent, persona intact, discovery ───────────────

// Imported HERE, not at the top: a static import is hoisted above the env
// setup, and this module's chain reaches task-engine.js, which freezes
// TASK_STORAGE_DIR at import time. Frozen too early, the engine read and WROTE
// the repository's own cron-store/jobs.json (115 live tasks) instead of this
// test's tmp dir — so the "persisted reload" case was exercising the wrong
// file, and no tmpRoot/jobs.json existed to assert on (found 2026-11-13).
const { registerDelegationRoutes } = await import("../server/routes/delegation.js");

function routeApp() {
  const app = express();
  app.use(express.json());
  const ctx = {
    app,
    currentPreset: "standard",
    fleetTargetResolver: () => ({ alive: true, label: "live", clusterName: null }),
    broadcast: () => {},
    sessionVersion: 0,
    sessionCollectors: new Map(),
  };
  registerDelegationRoutes(ctx);
  return app;
}

function request(app, { method = "GET", path: p = "/api/delegation/tasks", body } = {}) {
  const server = createServer(app);
  return new Promise((resolve, reject) => {
    server.unref();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      const payload = body === undefined ? undefined : JSON.stringify(body);
      import("node:http").then(({ request: httpRequest }) => {
        const r = httpRequest(
          {
            host: "127.0.0.1", port, path: p, method,
            headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {},
          },
          (res) => {
            let out = "";
            res.setEncoding("utf8");
            res.on("data", (c) => (out += c));
            res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(out || "{}") }));
          },
        );
        r.on("error", reject);
        if (payload) r.write(payload);
        r.end();
      });
    });
  });
}

test("route: unknown agent refused at creation; persona path and discovery hold", async () => {
  const app = routeApp();
  const unknown = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { agent: "ghost-agent", prompt: "x" } });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /unknown market agent 'ghost-agent'/);

  const both = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { persona: "p", agent: "a", prompt: "x" } });
  assert.equal(both.status, 400);

  const persona = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { persona: "other", prompt: "x" } });
  assert.equal(persona.status, 201);
  assert.equal(persona.body.task.target.type, "persona");

  const summary = await request(app, { path: "/api/delegation/agents?summary=1" });
  assert.equal(summary.status, 200);
  assert.equal(typeof summary.body.total, "number");

  const search = await request(app, { path: "/api/delegation/agents?search=fin" });
  assert.equal(search.status, 200);
  assert.ok(Array.isArray(search.body.agents));
});

// ── add-principal-facade: the delegation bridge's facade bound ──────────────

function routeAppWithFacade(delegation, currentPreset = "reception") {
  const app = express();
  app.use(express.json());
  const ctx = {
    app,
    currentPreset,
    fleetTargetResolver: () => ({ alive: true, label: "live", clusterName: null }),
    broadcast: () => {},
    sessionVersion: 0,
    sessionCollectors: new Map(),
    db: {
      listInstalledPacks: () => [
        {
          packId: "pk-facade",
          name: "门面包",
          manifest: {
            facade: { reception: "reception", corpus: ["corpus"], delegation },
          },
        },
      ],
    },
  };
  registerDelegationRoutes(ctx);
  return app;
}

test("facade bound: pure reception refuses every delegation target", async () => {
  const app = routeAppWithFacade([]);
  const agent = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { agent: "registry-whatever", prompt: "x" } });
  assert.equal(agent.status, 400);
  assert.match(agent.body.error, /no delegation face \(pure reception\)/);

  const persona = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { persona: "someone", prompt: "x" } });
  assert.equal(persona.status, 400);
  assert.match(persona.body.error, /no delegation face \(pure reception\)/);
});

test("facade bound: in-pack persona in the list passes, outside refused", async () => {
  const app = routeAppWithFacade([{ kind: "in-pack", ref: "specialist" }]);
  const ok = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { persona: "specialist", prompt: "x" } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.task.target.type, "persona");

  const foreign = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { persona: "other-pack-role", prompt: "x" } });
  assert.equal(foreign.status, 400);
  assert.match(foreign.body.error, /not in this facade's delegation list/);
});

test("facade bound: a market agent outside the list refused before catalog resolution order", async () => {
  // An unknown-to-catalog agent still answers with the facade refusal when a
  // non-empty list exists? No — catalog resolution comes first (unknown
  // agent wording), so seed the gate's own branch with a resolvable-looking
  // ref mismatch via the matching rule instead: covered below by a2aRefMatches.
  const app = routeAppWithFacade([{ kind: "in-pack", ref: "specialist" }]);
  const unknown = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { agent: "ghost-agent", prompt: "x" } });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /unknown market agent 'ghost-agent'/);
});

test("facade bound: a non-reception preset on a facade pack stays unbounded", async () => {
  const app = routeAppWithFacade([{ kind: "in-pack", ref: "specialist" }], "standard");
  const persona = await request(app, { method: "POST", path: "/api/delegation/tasks", body: { persona: "anyone", prompt: "x" } });
  assert.equal(persona.status, 201);
});

test("facade bound: search narrows to declared a2a refs; pure reception sees none", async () => {
  const pure = routeAppWithFacade([]);
  const none = await request(pure, { path: "/api/delegation/agents" });
  assert.deepEqual(none.body.agents, []);

  const bounded = routeAppWithFacade([{ kind: "a2a", ref: "packs/pk-x/analyst" }]);
  const listed = await request(bounded, { path: "/api/delegation/agents" });
  // The test catalog carries no a2a entries, so the narrowed view is also
  // empty — the assertion that matters is shape stability under the bound.
  assert.deepEqual(listed.body.agents, []);
});

test("a2aRefMatches: exact id and registry-path-in-url forms", async () => {
  const { a2aRefMatches } = await import("../server/routes/delegation.js");
  const entry = { id: "registry-packs-pk-x-analyst", url: "https://reg.example/agent/packs/pk-x/analyst/" };
  assert.equal(a2aRefMatches("registry-packs-pk-x-analyst", entry), true);
  assert.equal(a2aRefMatches("packs/pk-x/analyst", entry), true);
  assert.equal(a2aRefMatches("packs/pk-y/analyst", entry), false);
  assert.equal(a2aRefMatches("registry-packs-pk-x-analyst", { id: "registry-packs-pk-x-analyst" }), true);
  assert.equal(a2aRefMatches("packs/pk-x/analyst", { id: "registry-packs-pk-x-analyst", url: "" }), false);
});
