// board-dispatch route tests (openspec: facet-board-hardening).
//
// Route-level tests over the SAME ledger the route writes: a temp fleets.db,
// injected ACP preflight / dispatch / card-builder seams, and read-back
// assertions on wave_ledger / task_ledger / task_events. These pin the three
// refusal classes (no agent zero residue, duplicate open wave, per-item bad
// card) plus the budget-refusal report and the card-assembly contract that
// 11.5-11.7 component migration must not change.
//
// Run: node --test facet/board-dispatch.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  registerBoardRoutes,
  boardTaskId,
} from "./board-dispatch.js";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";
import { buildTideTaskCard } from "../server/tide-task-card.js";
import {
  createWave,
  listWaves,
  getTask as getLedgerTask,
} from "../lib/wave-ledger.js";
import * as ledgerLib from "../lib/wave-ledger.js";

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-board-repo-"));
  fs.writeFileSync(path.join(dir, "README.md"), "board test repo\n");
  return dir;
}

/** Start the board over a fresh temp fleets.db with injectable seams. */
async function setup({ probeAgent, cardBuilder, dispatch, ledger } = {}) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-board-root-"));
  // The board writes the SHARED tide ledger now (split-brain fix), so the test
  // must hand it a temp TIDE_DB or every case pollutes the operator's real
  // ~/.facet/tide.db (measured 2026-12-11: board-* fixture rows appeared there).
  process.env.TIDE_DB = path.join(dataRoot, "tide.db");
  ledgerLib.configureWaveLedgerDb(process.env.TIDE_DB);
  const repo = makeRepo();
  const fleet = { id: "f1", ownerEmail: "owner@local", workspace: { root: repo } };
  const fleetDb = { getFleet: (id) => (id === fleet.id ? fleet : null), getMember: () => null };

  const app = express();
  app.use(express.json());
  registerBoardRoutes(app, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    fleetDb,
    dataRoot,
    probeAgent,
    cardBuilder,
    dispatch,
    ledger,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    repo,
    fleetId: fleet.id,
    postDispatch: (changes, body = {}) =>
      fetch(`${base}/api/fleets/f1/wave/dispatch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changes, ...body }),
      }).then((r) => r.json().then((j) => ({ status: r.status, body: j }))),
    waveCount: () => listWaves({ fleetId: "f1" }).length,
    ledgerTask: (taskId) => getLedgerTask(taskId),
    teardown: async () => {
      await new Promise((r) => server.close(r));
    },
  };
}

test("no ACP agent: 503 ACP_AGENT_MISSING and zero ledger residue", async () => {
  const h = await setup({
    probeAgent: () => ({ ok: false, missing: "claude-code-acp", error: "no agent" }),
  });
  try {
    const res = await h.postDispatch(["one-change", "two-change"], {
      repo: h.repo,
      baseSha: "abc123",
      branch: "main",
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, "ACP_AGENT_MISSING");
    assert.equal(res.body.missing, "claude-code-acp");
    assert.equal(h.waveCount(), 0);
    assert.equal(h.ledgerTask("board-one-change"), null);
    assert.equal(h.ledgerTask("board-two-change"), null);
  } finally {
    await h.teardown();
  }
});

test("duplicate open wave: existing waveId returned, no second wave", async () => {
  const h = await setup({
    probeAgent: () => ({ ok: true, command: "node", args: [], origin: "test" }),
    cardBuilder: () => { throw new Error("card refused in test"); },
  });
  try {
    const wave = createWave({ fleetId: "f1", capacity: 2 });
    assert.equal(h.waveCount(), 1);
    const res = await h.postDispatch(["x-change"], { repo: h.repo, baseSha: "s", branch: "main" });
    // The route found the open wave and answered with it — never mints a second.
    assert.equal(res.body.waveId, wave.waveId);
    assert.equal(h.waveCount(), 1);
  } finally {
    await h.teardown();
  }
});

test("bad card reported per item, other cards still enter the ledger", async () => {
  const h = await setup({
    probeAgent: () => ({ ok: true, command: "node", args: [], origin: "test" }),
    dispatch: async () => ({ dispatched: 1, results: [{ ok: true, status: "done" }] }),
    cardBuilder: (o) => {
      if (o.title === "bad-change") throw new Error("BAD_CARD");
      return buildTideTaskCard(o);
    },
  });
  try {
    const res = await h.postDispatch(["good-change", "bad-change"], {
      repo: h.repo,
      baseSha: "s",
      branch: "main",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.cards.length, 1);
    assert.equal(res.body.cards[0].change, "good-change");
    assert.equal(res.body.rejected.length, 1);
    assert.equal(res.body.rejected[0].change, "bad-change");
    assert.match(String(res.body.rejected[0].reason), /BAD_CARD/);
    assert.ok(h.ledgerTask("board-good-change"));
    assert.equal(h.ledgerTask("board-bad-change"), null);
  } finally {
    await h.teardown();
  }
});

test("budget refusal: every card reported per item with 429 BOARD_BUDGET_REFUSED", async () => {
  const h = await setup({
    probeAgent: () => ({ ok: true, command: "node", args: [], origin: "test" }),
    dispatch: async () => ({ dispatched: 0, results: [] }),
    ledger: {
      ...ledgerLib,
      admitSession: () => ({
        ok: false,
        reason: "max-live-sessions",
        live: 7,
        openedInWindow: 7,
        liveForHarness: 7,
      }),
    },
    cardBuilder: (o) => buildTideTaskCard(o),
  });
  try {
    const res = await h.postDispatch(["a-change", "b-change"], {
      repo: h.repo,
      baseSha: "s",
      branch: "main",
      limit: 2,
    });
    assert.equal(res.status, 429);
    assert.equal(res.body.code, "BOARD_BUDGET_REFUSED");
    assert.equal(res.body.budgetRefusals.length, 2);
    assert.deepEqual(
      res.body.budgetRefusals.map((r) => r.change).sort(),
      ["a-change", "b-change"],
    );
    assert.ok(res.body.budgetRefusals.every((r) => r.reason && r.taskId));
  } finally {
    await h.teardown();
  }
});

test("card assembly: taskId deterministic, fileWhitelist ./, runCwd and ticks ride the card", async () => {
  const h = await setup({
    probeAgent: () => ({ ok: true, command: "node", args: [], origin: "test" }),
    dispatch: async () => ({ dispatched: 1, results: [{ ok: true, status: "done" }] }),
  });
  try {
    const res = await h.postDispatch(["board-change"], {
      repo: h.repo,
      cwd: h.repo,
      baseSha: "s",
      branch: "main",
    });
    assert.equal(res.status, 200);
    const task = h.ledgerTask("board-board-change");
    assert.ok(task, "task row written");
    const card = task?.card?.source?.tide ?? {};
    assert.deepEqual(card.fileWhitelist, ["./"]);
    assert.equal(card.waveId, res.body.waveId);
    assert.equal(card.runCwd, h.repo);
    assert.deepEqual(task.acceptance, [
      { id: "ticks", kind: "file-contains", target: "openspec/changes/board-change/tasks.md", expect: "- [x]" },
    ]);
    assert.equal(card.repo, h.repo);
    assert.equal(card.baseSha, "s");
    assert.equal(card.branch, "main");
  } finally {
    await h.teardown();
  }
});

test("boardTaskId: deterministic base id, @wave disambiguator when taken", () => {
  assert.equal(boardTaskId("my-change"), "board-my-change");
  assert.equal(boardTaskId("my-change", { taken: true, waveId: "w9" }), "board-my-change@w9");
  assert.equal(boardTaskId("my-change", { taken: true }), "board-my-change@wave");
});

test("mount matrix: write face local-only, read face mounted in both postures", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-board-root-"));
  const repo = makeRepo();
  const fleet = { id: "f1", ownerEmail: "owner@local", workspace: { root: repo } };
  const fleetDb = { getFleet: (id) => (id === fleet.id ? fleet : null), getMember: () => null };
  const tideDb = path.join(dataRoot, "tide.db");
  fs.writeFileSync(tideDb, "");

  /** index.js's two postures, in miniature: local mounts BOTH; hosted mounts read only. */
  const localApp = express();
  localApp.use(express.json());
  registerBoardRoutes(localApp, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    fleetDb,
    dataRoot,
    probeAgent: () => ({ ok: true, command: "node", args: [], origin: "test" }),
  });
  registerTideOverviewRoutes(localApp, { resolveUser: () => ({ email: "owner@local", groups: [] }), dbFile: tideDb });

  const hostedApp = express();
  hostedApp.use(express.json());
  // Hosted resolveUser: anonymous → null (no owner@local fallback), header → user.
  const hostedResolveUser = (req) => (req.headers["x-test-user"] ? { email: req.headers["x-test-user"], groups: [] } : null);
  registerTideOverviewRoutes(hostedApp, { resolveUser: hostedResolveUser, dbFile: tideDb });

  const listen = (app) =>
    new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

  const localServer = await listen(localApp);
  const hostedServer = await listen(hostedApp);
  const localBase = `http://127.0.0.1:${localServer.address().port}`;
  const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
  try {
    // local: write face reachable (route exists → not 404), read face open.
    const localDispatch = await fetch(`${localBase}/api/fleets/f1/wave/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ changes: [], repo, baseSha: "s", branch: "main" }),
    });
    assert.notEqual(localDispatch.status, 404); // route mounted; empty changes → 400
    const localOverview = await fetch(`${localBase}/api/tide/overview`);
    assert.equal(localOverview.status, 200);

    // hosted: write face ABSENT (404), read face 401 anonymous, 200 logged-in.
    const hostedDispatch = await fetch(`${hostedBase}/api/fleets/f1/wave/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ changes: ["x"], repo, baseSha: "s", branch: "main" }),
    });
    assert.equal(hostedDispatch.status, 404);
    const hostedAnon = await fetch(`${hostedBase}/api/tide/overview`);
    assert.equal(hostedAnon.status, 401);
    const hostedAuth = await fetch(`${hostedBase}/api/tide/overview`, { headers: { "x-test-user": "u@hosted" } });
    assert.equal(hostedAuth.status, 200);
  } finally {
    await Promise.all([new Promise((r) => localServer.close(r)), new Promise((r) => hostedServer.close(r))]);
  }
});