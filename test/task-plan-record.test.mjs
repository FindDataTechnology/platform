// task_plan_event/1 decision snapshot through the real work-store + CLI path.
// Run: node --test test/task-plan-record.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  appendTaskPlanEvent,
  summarizeTaskPlanEvent,
} from "../lib/capability-assembly-service.js";
import { registryDigestOf, capabilityAtomsFromManifest } from "../packages/facet-kernel/src/capability-assembly.js";
import { validateTaskPlanDecision, TASK_PLAN_EVENT_SCHEMA } from "../packages/facet-kernel/src/task-plan.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2027-01-02T00:00:00.000Z");

const MANIFEST = {
  id: "demo-pack",
  skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["目标"], triggers: ["新需求"], cost: 300 },
    { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["派发"], triggers: ["派任务"], cost: 200 },
  ],
};

function makePacksDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-plan-packs-"));
  const packDir = path.join(dir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "beta"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST));
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "# alpha\n");
  fs.writeFileSync(path.join(packDir, "skills", "beta", "SKILL.md"), "# beta\n");
  return dir;
}

function card(id) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + 60_000).toISOString() },
  };
}

test("appendTaskPlanEvent: valid snapshot, idempotent replay, separate from adm-decision rows", () => {
  const store = createWorkStore({ backend: "memory" });
  const atoms = capabilityAtomsFromManifest(MANIFEST);
  const snapshot = {
    schema: "capability-set/1",
    goal: "来了一个新需求",
    role: null,
    selected: [{ id: "demo-pack:alpha", pack: "demo-pack", kind: "skill", ref: "alpha", summary: "甲", cost: 300, why: "match", score: 5 }],
    deferred: [],
    excluded: [],
    budget: { maxTokens: 8000, usedTokens: 300, remainingTokens: 7700 },
    catalogDigest: "sha256:" + "c".repeat(64),
    digest: "sha256:" + "a".repeat(64),
  };
  const registry = registryDigestOf(atoms);
  const first = appendTaskPlanEvent({ store, taskId: "t1", capabilitySet: snapshot, registry, now: T0, domain: "law-workbench" });
  assert.equal(first.persisted, true);
  assert.equal(first.record.schema, TASK_PLAN_EVENT_SCHEMA);
  assert.deepEqual(validateTaskPlanDecision(first.record), []);
  assert.equal(first.record.decision.plan_id, first.record.candidates[0].plan_id);
  assert.equal(first.record.domain, "law-workbench");
  assert.equal(first.record.catalog_snapshot.ability_count, atoms.length);

  const second = appendTaskPlanEvent({ store, taskId: "t1", capabilitySet: snapshot, registry, now: T0 + 5 });
  assert.equal(second.persisted, false);
  assert.equal(second.deduped, true);
  assert.equal(second.record.event_id, first.record.event_id);
  assert.equal(store.listRecords("task_plan", { taskId: "t1" }).length, 1);
  assert.equal(store.listRecords("decision", { taskId: "t1" }).length, 0);

  const summary = summarizeTaskPlanEvent(first);
  assert.equal(summary.schema, TASK_PLAN_EVENT_SCHEMA);
  assert.equal(summary.candidateCount, 1);
  assert.equal(summary.planId, first.record.decision.plan_id);
});

test("facet work declare --goal writes a task_plan_event/1 row; replay dedupes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-plan-work-root-"));
  const packsDir = makePacksDir();
  const cardFile = path.join(root, "card.json");
  fs.writeFileSync(cardFile, JSON.stringify(card("plan-cli-1")));
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of [
    "FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_PACKS_DIR", "FACET_WORK_PROJECTS",
    "FACET_ROOT", "FACET_ADM", "FACET_ADM_SIDECAR_URL", "FACET_ADM_SIDECAR_CMD", "FACET_ADM_TIMEOUT_MS",
  ]) delete env[key];
  const run = (nowIso) =>
    spawnSync(
      process.execPath,
      [CLI, "work", "declare", "--root", root, "--card", cardFile, "--goal", "来了一个新需求", "--packs-dir", packsDir, "--now", nowIso],
      { cwd: root, env, encoding: "utf8", timeout: 60_000 },
    );

  const declare = run(new Date(T0).toISOString());
  assert.equal(declare.status, 0, declare.stderr);
  const out = JSON.parse(declare.stdout.trim().split("\n").pop());
  assert.equal(out.ok, true);
  assert.equal(out.taskPlanEvent?.schema, TASK_PLAN_EVENT_SCHEMA);
  assert.equal(out.taskPlanEvent.persisted, true);
  assert.equal(out.taskPlanEvent.candidateCount, 1);
  assert.equal(out.admDecision?.persisted, true);

  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const plans = store.listRecords("task_plan", { taskId: "plan-cli-1" });
  assert.equal(plans.length, 1);
  assert.deepEqual(validateTaskPlanDecision(plans[0]), []);
  assert.equal(plans[0].decision.plan_id, plans[0].candidates[0].plan_id);
  // ADM decision path remains intact and separate.
  assert.equal(store.listRecords("decision", { taskId: "plan-cli-1" }).length, 1);
  store.close();

  const exportFile = path.join(root, "task-plans.jsonl");
  const exported = spawnSync(
    process.execPath,
    [CLI, "work", "task-plan-events", "--root", root, "--task", "plan-cli-1", "--out", exportFile],
    { cwd: root, env, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(exported.status, 0, exported.stderr);
  const exportOut = JSON.parse(exported.stdout.trim().split("\n").pop());
  assert.equal(exportOut.count, 1);
  const exportedRows = fs.readFileSync(exportFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(exportedRows.length, 1);
  assert.equal(exportedRows[0].schema, TASK_PLAN_EVENT_SCHEMA);
  assert.deepEqual(validateTaskPlanDecision(exportedRows[0]), []);

  const replay = run(new Date(T0 + 1000).toISOString());
  assert.equal(replay.status, 0, replay.stderr);
  const replayOut = JSON.parse(replay.stdout.trim().split("\n").pop());
  assert.equal(replayOut.taskPlanEvent.deduped, true);
  const reopened = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  assert.equal(reopened.listRecords("task_plan", { taskId: "plan-cli-1" }).length, 1);
  reopened.close();
});
