// ── Facet cross-node tide card dispatch tests (us-mm-facet-dispatch) ─────────
//
// Pins the two blueprint scenarios:
//   A1 given an online node with harness capabilities, dispatching an implement
//      card to xinru2-win leaves it claimed in the shared ledger by that node
//      and produces a delivery commit in that node's own worktree;
//   A2 given an offline target (or one lacking the card's declared harness),
//      dispatch keeps the card offered and records node_unavailable /
//      capability_missing — never silently reassigns it to the local machine.
//
//   node --test facet/tide-node-dispatch.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import {
  buildTideTaskCard,
  configureWaveLedgerDb,
  createWave,
  getTask,
  listTaskEvents,
} from "../packages/facet-runtime/src/index.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  cardDispatchRequirements,
  checkNodeForCard,
  dispatchTideCardToNode,
  nodeWorktreePath,
  planLaneCommit,
  registerTideNodeDispatchRoutes,
  runTideNodeTick,
} from "./tide-node-dispatch.js";

const OWNER = "owner@x";
const headerIdentity = (req) => {
  const email = req.headers["x-test-user"];
  return typeof email === "string" && email ? { email, groups: [] } : null;
};
const as = { "x-test-user": OWNER };

const servers = [];
const tempDirs = [];
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
}

function makeRepo() {
  const dir = tempDir("tide-node-repo-");
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  fs.writeFileSync(path.join(dir, "README.md"), "base\n");
  fs.writeFileSync(path.join(dir, "delivery.txt"), "before\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "init"]);
  const baseSha = git(dir, ["rev-parse", "HEAD"]).trim();
  return { dir, baseSha };
}

function freshLedger() {
  const dir = tempDir("tide-node-ledger-");
  configureWaveLedgerDb(path.join(dir, "tide.db"), { explicit: true });
  const wave = createWave({ capacity: 2, customId: `wave-node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
  return { dir, wave };
}

function implementCard({ waveId, repo, baseSha, taskId = "impl-1", harness = "doubao-cdp", changeId = "us-mm-facet-dispatch" }) {
  const card = buildTideTaskCard({
    taskId,
    title: "跨节点交付",
    prompt: "写一个交付文件并提交",
    waveId,
    changeId,
    repo,
    baseSha,
    branch: "main",
    fileWhitelist: ["delivery.txt"],
    acceptance: [{ id: "ok", kind: "command-succeeds", target: "true" }],
    deadlineSeconds: 120,
  });
  if (harness) card.source.tide.harness = harness;
  return card;
}

function registry() {
  const store = createWorkStore({ backend: "memory" });
  const control = createWorkEngine({ store, space: "tide" });
  const xinru2 = createWorkEngine({
    store,
    space: "tide",
    node: "xinru2-win",
    capabilities: ["windows", "doubao-cdp"],
    harness: "doubao-cdp",
  });
  const chengsi = createWorkEngine({
    store,
    space: "tide",
    node: "win-chengsi",
    capabilities: ["windows", "marvis-cdp"],
    harness: "marvis-cdp",
  });
  return { store, control, xinru2, chengsi };
}

async function mount({ listNodes, now } = {}) {
  const app = express();
  registerTideNodeDispatchRoutes(app, { resolveUser: headerIdentity, ...(listNodes ? { listNodes } : {}), ...(now ? { now } : {}) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function call(url, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, body: json };
}

test("pure: card requirements, node eligibility and delivery whitelist", () => {
  const card = {
    id: "c1",
    input: { prompt: "p" },
    requires: { capabilities: ["windows"] },
    source: { tide: { harness: "doubao-cdp" } },
  };
  assert.deepEqual(cardDispatchRequirements(card), {
    harness: "doubao-cdp",
    harnesses: ["doubao-cdp"],
    capabilities: ["windows"],
  });
  const online = { nodeId: "xinru2-win", status: "online", harness: "doubao-cdp", capabilities: ["windows", "doubao-cdp"] };
  assert.equal(checkNodeForCard({ node: online, card }).ok, true);
  const missingCapability = checkNodeForCard({
    node: { nodeId: "linux-box", status: "online", harness: "doubao-cdp", capabilities: ["doubao-cdp"] },
    card,
  });
  assert.equal(missingCapability.code, "capability_missing");
  assert.deepEqual(missingCapability.detail.missingCapabilities, ["windows"]);
  const missingHarness = checkNodeForCard({
    node: { ...online, harness: "marvis-cdp", capabilities: ["windows", "marvis-cdp"] },
    card,
  });
  assert.equal(missingHarness.ok, false);
  assert.equal(missingHarness.code, "capability_missing");
  assert.deepEqual(missingHarness.detail.missingHarnesses, ["doubao-cdp"]);
  const offline = checkNodeForCard({ node: { ...online, status: "stale" }, card });
  assert.equal(offline.code, "node_unavailable");
  const unregistered = checkNodeForCard({ node: null, nodeId: "ghost", card });
  assert.equal(unregistered.code, "node_unavailable");
  assert.equal(unregistered.reason, "node_not_registered");
  assert.deepEqual(
    planLaneCommit({ dirty: ["delivery.txt", "src/a.js", "node_modules/x.js"], whitelist: ["delivery.txt", "src"] }),
    ["delivery.txt", "src/a.js"],
  );
});

test("routes: anonymous callers are refused before touching the registry or ledger", async () => {
  const base = await mount({ listNodes: () => [] });
  assert.equal((await call(`${base}/api/facet/tide-dispatch/nodes`)).status, 401);
  const posted = await call(`${base}/api/facet/tide-dispatch/cards`, {
    method: "POST",
    body: { node: "xinru2-win", taskId: "nope" },
  });
  assert.equal(posted.status, 401);
  assert.equal(posted.body.error, "Authentication required");
});

test("A1: implement card dispatched to xinru2-win is claimed by that node and commits in its worktree", async () => {
  const { wave } = freshLedger();
  const repo = makeRepo();
  const reg = registry();
  const T0 = Date.parse("2026-12-27T10:00:00Z");
  await reg.xinru2.tick(T0);
  await reg.chengsi.tick(T0);

  const listNodes = ({ now }) => reg.xinru2.nodes({ now });
  const base = await mount({ listNodes, now: () => T0 });

  const nodes = await call(`${base}/api/facet/tide-dispatch/nodes`, { headers: as });
  assert.equal(nodes.status, 200);
  assert.deepEqual(
    nodes.body.nodes.map((n) => [n.node, n.status, n.online, n.harness, [...n.capabilities].sort()]),
    [
      ["win-chengsi", "online", true, "marvis-cdp", ["marvis-cdp", "windows"]],
      ["xinru2-win", "online", true, "doubao-cdp", ["doubao-cdp", "windows"]],
    ],
  );

  const card = implementCard({ waveId: wave.waveId, repo: repo.dir, baseSha: repo.baseSha, taskId: "impl-a1" });
  const posted = await call(`${base}/api/facet/tide-dispatch/cards`, {
    method: "POST",
    headers: as,
    body: { node: "xinru2-win", card },
  });
  assert.equal(posted.status, 201, JSON.stringify(posted.body));
  assert.equal(posted.body.ok, true);
  assert.equal(posted.body.taskId, "impl-a1");
  assert.equal(posted.body.node, "xinru2-win");
  assert.equal(posted.body.status, "offered");

  // Facet's dispatch only offers/assigns; no claim exists yet and the facet
  // host has not run anything locally.
  let task = getTask("impl-a1");
  assert.equal(task.status, "offered");
  assert.equal(task.assignTo, "xinru2-win");
  assert.equal(listTaskEvents("impl-a1", { kinds: ["task.claimed"] }).length, 0);

  const worktreeRoot = tempDir("tide-node-wt-");
  const runner = {
    name: "fake-doubao-cdp",
    calls: [],
    async runTask(taskArg, ctx) {
      this.calls.push({ taskId: taskArg.taskId, cwd: ctx.cwd });
      fs.writeFileSync(path.join(ctx.cwd, "delivery.txt"), "delivered by xinru2-win\n");
      return { text: "done", stopReason: "end_turn" };
    },
  };
  const tick = await runTideNodeTick({
    nodeId: "xinru2-win",
    harness: "doubao-cdp",
    capabilities: ["windows", "doubao-cdp"],
    runner,
    worktreeRoot,
    now: T0 + 1000,
    gateWire: false,
    heartbeatMs: 0,
    turnDeadlineMs: 0,
  });
  assert.equal(tick.results.length, 1);
  const result = tick.results[0];
  assert.equal(result.taskId, "impl-a1");
  assert.equal(result.claimAgent, "xinru2-win", "ledger claim names the target node");
  assert.equal(result.commit.committed, true);
  assert.equal(result.commit.files.includes("delivery.txt"), true);

  // Claim row in the shared ledger is for the node, not the local host.
  const claimed = listTaskEvents("impl-a1", { kinds: ["task.claimed"] });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].detail.agent, "xinru2-win");
  assert.ok(!claimed.some((e) => e.detail.agent === "owner@local" || e.detail.agent === "tide-worker"));

  // The node's own worktree carries the delivery commit (real git).
  const expectedWt = nodeWorktreePath({ worktreeRoot, nodeId: "xinru2-win", taskId: "impl-a1" });
  assert.equal(result.worktree, expectedWt);
  assert.equal(runner.calls[0].cwd, expectedWt);
  assert.equal(fs.readFileSync(path.join(expectedWt, "delivery.txt"), "utf8"), "delivered by xinru2-win\n");
  const head = git(expectedWt, ["rev-parse", "HEAD"]).trim();
  assert.notEqual(head, repo.baseSha);
  assert.equal(head, result.commit.sha);
  const subject = git(expectedWt, ["log", "-1", "--pretty=%s"]).trim();
  assert.match(subject, /tide-node\(xinru2-win\): deliver impl-a1/);
  assert.equal(git(expectedWt, ["rev-parse", "--abbrev-ref", "HEAD"]).trim(), "tide-node/xinru2-win/impl-a1");
  const listed = git(repo.dir, ["worktree", "list", "--porcelain"]);
  assert.ok(listed.includes(expectedWt), "worktree is registered on the target node's repo");
  const commitEvents = listTaskEvents("impl-a1", { kinds: ["task.node_delivery_commit"] });
  assert.equal(commitEvents.length, 1);
  assert.equal(commitEvents[0].detail.sha, result.commit.sha);
  assert.equal(commitEvents[0].detail.nodeId, "xinru2-win");
  task = getTask("impl-a1");
  assert.notEqual(task.status, "offered");
});

test("A2: offline target keeps the card offered with node_unavailable and never falls back locally", async () => {
  const { wave } = freshLedger();
  const repo = makeRepo();
  const reg = registry();
  const T0 = Date.parse("2026-12-27T10:00:00Z");
  await reg.xinru2.tick(T0); // heartbeat at T0, goes stale later
  await reg.chengsi.tick(T0); // second online node must NOT be used as a fallback
  const later = T0 + 400_000; // > default 3 × tickTtl (180s)

  const listNodes = ({ now }) => reg.xinru2.nodes({ now });
  const base = await mount({ listNodes, now: () => later });
  const card = implementCard({ waveId: wave.waveId, repo: repo.dir, baseSha: repo.baseSha, taskId: "impl-a2-offline" });
  const posted = await call(`${base}/api/facet/tide-dispatch/cards`, {
    method: "POST",
    headers: as,
    body: { node: "xinru2-win", card },
  });
  assert.equal(posted.status, 409);
  assert.equal(posted.body.ok, false);
  assert.equal(posted.body.code, "node_unavailable");
  assert.equal(posted.body.event, "node_unavailable");
  assert.equal(posted.body.taskId, "impl-a2-offline");

  const task = getTask("impl-a2-offline");
  assert.equal(task.status, "offered", "card stays offered");
  assert.equal(task.assignTo, "xinru2-win", "still pinned to the requested node — no silent retarget to chengsi/local");
  assert.equal(listTaskEvents("impl-a2-offline", { kinds: ["task.claimed"] }).length, 0);
  const rejected = listTaskEvents("impl-a2-offline", { kinds: ["node_unavailable"] });
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].detail.nodeId, "xinru2-win");
  assert.equal(rejected[0].detail.nodeStatus, "stale");

  // Unknown node is the same named refusal.
  const ghost = await dispatchTideCardToNode({
    taskId: "impl-a2-offline",
    nodeId: "ghost-node",
    listNodes,
    now: later,
  });
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, "node_unavailable");
  assert.equal(ghost.detail.reason, "node_not_registered");
  assert.equal(getTask("impl-a2-offline").status, "offered");
  assert.equal(listTaskEvents("impl-a2-offline", { kinds: ["task.claimed"] }).length, 0);
});

test("A2: node lacking the card-declared harness keeps it offered with capability_missing; no local claim", async () => {
  const { wave } = freshLedger();
  const repo = makeRepo();
  const reg = registry();
  const T0 = Date.parse("2026-12-27T10:00:00Z");
  await reg.xinru2.tick(T0);
  await reg.chengsi.tick(T0);

  const listNodes = ({ now }) => reg.xinru2.nodes({ now });
  const base = await mount({ listNodes, now: () => T0 });
  const card = implementCard({
    waveId: wave.waveId,
    repo: repo.dir,
    baseSha: repo.baseSha,
    taskId: "impl-a2-cap",
    harness: "doubao-cdp",
  });
  const posted = await call(`${base}/api/facet/tide-dispatch/cards`, {
    method: "POST",
    headers: as,
    body: { node: "win-chengsi", card },
  });
  assert.equal(posted.status, 409, JSON.stringify(posted.body));
  assert.equal(posted.body.code, "capability_missing");
  assert.equal(posted.body.event, "capability_missing");
  assert.deepEqual(posted.body.detail.missingHarnesses, ["doubao-cdp"]);

  let task = getTask("impl-a2-cap");
  assert.equal(task.status, "offered");
  assert.equal(task.assignTo, "win-chengsi");
  const events = listTaskEvents("impl-a2-cap", { kinds: ["capability_missing"] });
  assert.equal(events.length, 1);
  assert.equal(events[0].detail.nodeHarness, "marvis-cdp");
  assert.equal(listTaskEvents("impl-a2-cap", { kinds: ["task.claimed"] }).length, 0);

  // Even if chengsi's own worker ticks, it must not claim a card whose harness
  // it does not have.
  const worktreeRoot = tempDir("tide-node-wt-cap-");
  const runner = {
    name: "never",
    async runTask() {
      throw new Error("must not run");
    },
  };
  const tick = await runTideNodeTick({
    nodeId: "win-chengsi",
    harness: "marvis-cdp",
    capabilities: ["windows", "marvis-cdp"],
    runner,
    worktreeRoot,
    now: T0 + 1000,
    gateWire: false,
    heartbeatMs: 0,
    turnDeadlineMs: 0,
  });
  assert.equal(tick.results.length, 0);
  assert.deepEqual(tick.skipped.map((s) => [s.taskId, s.code]), [["impl-a2-cap", "capability_missing"]]);
  assert.equal(listTaskEvents("impl-a2-cap", { kinds: ["task.claimed"] }).length, 0);
  task = getTask("impl-a2-cap");
  assert.equal(task.status, "offered");

  // Re-dispatching the same offered card to a capable node is explicit and works.
  const retarget = await call(`${base}/api/facet/tide-dispatch/cards`, {
    method: "POST",
    headers: as,
    body: { node: "xinru2-win", taskId: "impl-a2-cap" },
  });
  assert.equal(retarget.status, 201, JSON.stringify(retarget.body));
  assert.equal(retarget.body.node, "xinru2-win");
  task = getTask("impl-a2-cap");
  assert.equal(task.status, "offered");
  assert.equal(task.assignTo, "xinru2-win");
});