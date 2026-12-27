// facet work projects (facet-work-fleet extension): a node declares the
// projects it hosts (`projects`: id → workspace path); a card's
// `requires.project` only lands on a node that hosts it, `requires.node` pins
// one node id, and the harness session for a project-carded task runs in that
// project's workspace directory on the claiming node.
//
//   node --test test/facet-work-projects.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkEngine, createWorkStore } from "../packages/facet-kernel/src/work.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const FAKE_AGENT = path.join(REPO_ROOT, "scripts/lib/dsh-contracts/fake-acp-agent.mjs");

const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const T0_ISO = new Date(T0).toISOString();

function card(id, { requires = {}, input = {}, allowed = [], cadence = { at: T0_ISO } } = {}) {
  return {
    schema: "run-card/1",
    id,
    title: id,
    input: { prompt: "say ok", ...input },
    requires: { kinds: ["tool"], capabilities: [], ...requires },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: allowed,
    cadence,
  };
}

function countingExecutor(name, seen, key) {
  return {
    name,
    kind: "tool",
    capabilities: [],
    async execute() {
      seen[key] = (seen[key] ?? 0) + 1;
      return { success: true, output: `${key} done`, facts: {} };
    },
  };
}

test("fleet: requires.project routes only to a node that hosts the project", async () => {
  const store = createWorkStore({ backend: "memory" });
  const seen = {};
  const engineA = createWorkEngine({
    store,
    node: "node-a",
    capabilities: ["windows"],
    projects: { facet: "/ws/facet" },
    executors: [countingExecutor("tool-a", seen, "a")],
  });
  const engineB = createWorkEngine({
    store,
    node: "node-b",
    capabilities: ["windows"],
    projects: { "fd-wire": "/ws/fd-wire" },
    executors: [countingExecutor("tool-b", seen, "b")],
  });
  engineA.declare(card("wire-task", { requires: { project: "fd-wire" } }), { now: T0 - 60_000 });

  const tickA = await engineA.tick(T0);
  assert.equal(tickA.triggers.length, 0, "node-a does not host fd-wire and must not claim it");
  assert.equal(seen.a ?? 0, 0);
  const stillPending = store.getTask("wire-task");
  assert.equal(stillPending.state, "pending", "the foreign task is untouched");
  assert.equal(stillPending.card.requires.project, "fd-wire", "requires.project survives normalization");

  const tickB = await engineB.tick(T0);
  assert.equal(tickB.triggers.length, 1);
  assert.deepEqual(tickB.settled.map((s) => [s.taskId, s.state]), [["wire-task", "committed"]]);
  assert.equal(seen.b, 1);
  assert.equal(seen.a ?? 0, 0);
  assert.equal(store.getTask("wire-task").leaseHolder, null, "lease released after commit");
  assert.equal(store.listRecords("run", { taskId: "wire-task" })[0].executor, "tool-b", "claimed and run by the node that hosts the project");
  assert.equal(store.getTask("wire-task").lastHolder, "node-b", "settled task keeps the machine that executed it (leaseHolder cleared, lastHolder kept)");
});

test("fleet: requires.node pins one node id even when both nodes host the same project", async () => {
  const store = createWorkStore({ backend: "memory" });
  const seen = {};
  const engineA = createWorkEngine({
    store,
    node: "node-a",
    capabilities: [],
    projects: { facet: "/ws/a/facet" },
    executors: [countingExecutor("tool-a", seen, "a")],
  });
  const engineB = createWorkEngine({
    store,
    node: "node-b",
    capabilities: [],
    projects: { facet: "/ws/b/facet" },
    executors: [countingExecutor("tool-b", seen, "b")],
  });
  engineA.declare(card("pinned", { requires: { project: "facet", node: "node-b" } }), { now: T0 - 60_000 });

  const tickA = await engineA.tick(T0);
  assert.equal(tickA.triggers.length, 0, "pinned to node-b: node-a must skip");
  const tickB = await engineB.tick(T0);
  assert.equal(tickB.triggers.length, 1);
  assert.equal(store.listRecords("run", { taskId: "pinned" })[0].executor, "tool-b", "ran on the pinned node");
  assert.equal(seen.a ?? 0, 0);
  assert.equal(seen.b, 1);
});

test("fleet: node registry advertises hosted project ids; malformed project declarations fail closed", async () => {
  const store = createWorkStore({ backend: "memory" });
  const node = createWorkEngine({ store, node: "win-xinru2", capabilities: ["windows"], projects: { facet: "C:\\\\facet\\\\ws\\\\facet", "fd-wire": "C:\\\\facet\\\\ws\\\\fd-wire" } });
  await node.tick(T0);
  const record = store.getNode("win-xinru2");
  assert.deepEqual(record.projects, ["facet", "fd-wire"], "heartbeat carries sorted project ids");
  const listed = node.nodes({ now: T0 })[0];
  assert.deepEqual(listed.projects, ["facet", "fd-wire"]);
  assert.equal(node.projectPath("facet"), "C:\\\\facet\\\\ws\\\\facet");
  assert.equal(node.projectPath("nope"), null);
  const legacy = createWorkEngine({ store, node: "legacy-node", capabilities: ["windows"] });
  await legacy.tick(T0);
  assert.deepEqual(store.getNode("legacy-node").projects, [], "a node with no projects advertises []");

  assert.throws(() => createWorkEngine({ store, node: "x", projects: { facet: "" } }), (err) => err.code === "INVALID_PROJECTS");
  assert.throws(() => createWorkEngine({ store, node: "x", projects: ["facet"] }), (err) => err.code === "INVALID_PROJECTS");
  assert.throws(
    () => createWorkEngine({ store }).declare(card("bad", { requires: { project: "   " } }), { now: T0 }),
    (err) => err.code === "INVALID_CARD",
  );
  assert.throws(
    () => createWorkEngine({ store }).declare(card("bad-node", { requires: { node: 42 } }), { now: T0 }),
    (err) => err.code === "INVALID_CARD",
  );
});

test("cli: a project-carded task opens the harness session in the project's workspace on the claiming node", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-proj-"));
  try {
    const projA = path.join(root, "ws", "facet");
    fs.mkdirSync(projA, { recursive: true });
    const acpLog = path.join(root, "acp.log");
    const spec = JSON.stringify({
      command: process.execPath,
      args: [FAKE_AGENT, "--mode=normal"],
      env: { FAKE_ACP_REPLY: "project cwd ok", FAKE_ACP_LOG: acpLog },
      harness: "fake",
    });
    const env = { ...process.env, FACET_WORK_ACP_SPEC: spec, FACET_ROOT: root, HOME: root, FACET_HOME: root };
    for (const k of ["FACET_WORK_STORE_URL", "FACET_WORK_PG_URL", "FACET_WORK_SPACE", "FACET_WORK_PROJECTS", "FACET_WORK_CAPABILITIES", "FACET_WORK_NODE"]) delete env[k];
    env.FACET_WORK_STORE_BACKEND = "sqlite";

    const dueIso = new Date(Date.now() + 3_600_000).toISOString();
    const cardFile = path.join(root, "card.json");
    fs.writeFileSync(cardFile, JSON.stringify(card("proj-demo", {
      requires: { kinds: ["harness"], project: "facet" },
      input: { prompt: "reply ok", harness: "fake" },
      allowed: ["fake"],
      cadence: { at: dueIso },
    })));
    const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, env, encoding: "utf8", timeout: 60_000 });

    const declared = run(["work", "declare", "--card", cardFile, "--space", "projtest", "--root", root, "--json"]);
    assert.equal(declared.status, 0, declared.stderr);
    const declaredJson = JSON.parse(declared.stdout.trim().split("\n").pop());
    assert.equal(declaredJson.task.card.requires.project, "facet");

    const projects = JSON.stringify({ facet: projA });
    const tick = run(["work", "tick", "--once", "--space", "projtest", "--root", root, "--now", dueIso, "--projects", projects, "--json"]);
    assert.equal(tick.status, 0, tick.stderr);
    const ticked = JSON.parse(tick.stdout.trim().split("\n").pop());
    assert.deepEqual(ticked.triggers.map((t) => t.taskId), ["proj-demo"]);

    const show = run(["work", "show", "proj-demo", "--space", "projtest", "--root", root, "--json"]);
    const shown = JSON.parse(show.stdout.trim().split("\n").pop());
    assert.equal(shown.task.state, "committed", `expected committed, got ${shown.task.state}`);

    const events = fs.readFileSync(acpLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const opened = events.filter((e) => e.event === "session/new");
    assert.equal(opened.length, 1);
    assert.equal(opened[0].cwd, projA, "the harness session cwd is the declared project workspace, not --cwd/process cwd");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});