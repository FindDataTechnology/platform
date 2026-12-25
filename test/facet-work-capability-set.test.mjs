// Work kernel × capability-set/1: a card may carry an assembly snapshot; the
// kernel validates it (shape + digest), carries it verbatim, and copies its
// digest + selected ids into the evidence and ledger rows at settlement, so
// "which capability set ran → what came out" becomes joinable data. Cards
// without a snapshot keep byte-identical records.
//
// Run: node --test test/facet-work-capability-set.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import {
  capabilityAtomsFromManifest,
  resolveCapabilitySet,
  verifyCapabilitySetSnapshot,
} from "../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const MIN = 60_000;

const MANIFEST = {
  id: "demo-pack",
  skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["目标"], triggers: ["新需求"], cost: 300 },
    { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["派发"], triggers: ["派任务"], cost: 200 },
  ],
};

function snapshotFor(goal) {
  return resolveCapabilitySet({ goal, catalog: capabilityAtomsFromManifest(MANIFEST) });
}

function card(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

function okExecutor() {
  return {
    name: "ok",
    kind: "tool",
    capabilities: [],
    async execute() {
      return { success: true, output: "done", facts: {}, usage: { provider: "p", model: "m", tokensIn: 1, tokensOut: 1, costUsd: 0.01 } };
    },
  };
}

test("declare carries a valid capabilitySet snapshot on the task", () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A" });
  const set = snapshotFor("来了一个新需求");
  assert.deepEqual(verifyCapabilitySetSnapshot(set), { ok: true, errors: [] });
  const task = engine.declare(card("with-set", { capabilitySet: set }), { now: T0 });
  assert.equal(task.card.capabilitySet.digest, set.digest);
  assert.deepEqual(task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha"]);
  assert.equal(task.state, "pending");
});

test("declare rejects a tampered or malformed capabilitySet snapshot", () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A" });
  const set = snapshotFor("来了一个新需求");
  const tampered = { ...set, selected: [...set.selected, { id: "demo-pack:beta", pack: "demo-pack", kind: "skill", ref: "beta", summary: "", cost: 200, why: "match", score: 9 }] };
  assert.throws(
    () => engine.declare(card("bad-digest", { capabilitySet: tampered }), { now: T0 }),
    (err) => err.code === "INVALID_CARD" && /digest does not match/.test(err.message),
  );
  assert.throws(
    () => engine.declare(card("bad-schema", { capabilitySet: { ...set, schema: "capability-set/0" } }), { now: T0 }),
    (err) => err.code === "INVALID_CARD",
  );
  assert.equal(engine.list().length, 0, "nothing was declared");
});

test("settlement copies the snapshot ref into the evidence and ledger rows", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [okExecutor()] });
  const set = snapshotFor("来了一个新需求并派任务");
  engine.declare(card("with-set", { capabilitySet: set }), { now: T0 });
  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");

  const expectedRef = {
    digest: set.digest,
    goal: set.goal,
    role: null,
    selected: [...set.selected.map((s) => s.id)].sort(),
  };
  const evidence = store.listRecords("evidence", { taskId: "with-set" });
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].capabilitySet.digest, expectedRef.digest);
  assert.equal(evidence[0].capabilitySet.goal, expectedRef.goal);
  assert.equal(evidence[0].capabilitySet.role, null);
  assert.deepEqual([...evidence[0].capabilitySet.selected].sort(), expectedRef.selected);

  const ledger = store.listRecords("ledger", { taskId: "with-set" });
  assert.equal(ledger.length, 1);
  assert.deepEqual(ledger[0].capabilitySet, evidence[0].capabilitySet);
});

test("cards without a capabilitySet keep records without the field (no new null columns)", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [okExecutor()] });
  engine.declare(card("plain"), { now: T0 });
  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");
  const evidence = store.listRecords("evidence", { taskId: "plain" });
  const ledger = store.listRecords("ledger", { taskId: "plain" });
  assert.equal(Object.hasOwn(evidence[0], "capabilitySet"), false);
  assert.equal(Object.hasOwn(ledger[0], "capabilitySet"), false);
});

test("facet work declare/show: the snapshot is visible on the task through the CLI", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-capset-"));
  const set = snapshotFor("来了一个新需求");
  const cardFile = path.join(root, "card.json");
  fs.writeFileSync(cardFile, JSON.stringify({ ...card("cli-set", { capabilitySet: set }), cadence: { at: new Date(T0 + MIN).toISOString() } }));
  const env = { ...process.env };
  for (const key of ["FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG", "FACET_WORK_TICK_MS"]) delete env[key];

  const run = (args) =>
    spawnSync(process.execPath, [CLI, "work", ...args], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
  const declare = run(["declare", "--root", root, "--card", cardFile, "--now", new Date(T0).toISOString()]);
  assert.equal(declare.status, 0, declare.stderr);
  const declared = JSON.parse(declare.stdout.trim().split("\n").pop());
  assert.equal(declared.task.card.capabilitySet.digest, set.digest);

  const show = run(["show", "cli-set", "--root", root, "--now", new Date(T0).toISOString()]);
  assert.equal(show.status, 0, show.stderr);
  const shown = JSON.parse(show.stdout.trim().split("\n").pop());
  assert.equal(shown.task.card.capabilitySet.digest, set.digest);
  assert.deepEqual(shown.task.card.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha"]);
});