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
  appendTaskPlanOutcome,
  summarizeTaskPlanEvent,
  summarizeTaskPlanOutcome,
} from "../lib/capability-assembly-service.js";
import { registryDigestOf, capabilityAtomsFromManifest } from "../packages/facet-kernel/src/capability-assembly.js";
import {
  validateTaskPlanDecision,
  validateTaskPlanOutcome,
  TASK_PLAN_EVENT_SCHEMA,
  TASK_PLAN_OUTCOME_SCHEMA,
} from "../packages/facet-kernel/src/task-plan.js";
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

test("appendTaskPlanOutcome lands in the task_plan ledger and `facet work task-plan-events` exports both schemas", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-plan-outcome-root-"));
  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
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
  const decision = appendTaskPlanEvent({ store, taskId: "plan-out-1", capabilitySet: snapshot, registry, now: T0, domain: "chat" });
  assert.equal(decision.persisted, true);
  const outcome = appendTaskPlanOutcome({
    store,
    eventId: decision.record.event_id,
    taskId: "plan-out-1",
    domain: "chat",
    now: T0 + 1500,
    execution: { status: "done", harness: "doubao", retries: 0, steps: [] },
    measurements: { latency_ms: 1500, tokens: 12 },
  });
  assert.equal(outcome.persisted, true);
  assert.equal(outcome.record.schema, TASK_PLAN_OUTCOME_SCHEMA);
  assert.equal(outcome.record.event_id, decision.record.event_id);
  assert.deepEqual(validateTaskPlanOutcome(outcome.record), []);
  const summary = summarizeTaskPlanOutcome(outcome);
  assert.equal(summary.executionStatus, "done");
  assert.equal(summary.verificationVerdict, "unknown");
  assert.equal(summary.labelSource, "none");
  assert.equal(summary.persisted, true);

  // Decision replay still dedupes against the outcome row sharing the kind.
  const replay = appendTaskPlanEvent({ store, taskId: "plan-out-1", capabilitySet: snapshot, registry, now: T0 + 2000, domain: "chat" });
  assert.equal(replay.deduped, true);
  assert.equal(store.listRecords("task_plan", { taskId: "plan-out-1" }).length, 2);
  store.close();

  const exportFile = path.join(root, "task-plans.jsonl");
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of [
    "FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_PACKS_DIR", "FACET_WORK_PROJECTS",
    "FACET_ROOT", "FACET_ADM", "FACET_ADM_SIDECAR_URL", "FACET_ADM_SIDECAR_CMD", "FACET_ADM_TIMEOUT_MS",
  ]) delete env[key];
  const exported = spawnSync(
    process.execPath,
    [CLI, "work", "task-plan-events", "--root", root, "--task", "plan-out-1", "--out", exportFile],
    { cwd: root, env, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(exported.status, 0, exported.stderr);
  const exportOut = JSON.parse(exported.stdout.trim().split("\n").pop());
  assert.equal(exportOut.count, 2);
  const rows = fs.readFileSync(exportFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => row.schema), [TASK_PLAN_EVENT_SCHEMA, TASK_PLAN_OUTCOME_SCHEMA]);
  assert.equal(rows[1].event_id, rows[0].event_id);
  assert.equal(rows[1].task_id, rows[0].task_id);
  assert.deepEqual(validateTaskPlanDecision(rows[0]), []);
  assert.deepEqual(validateTaskPlanOutcome(rows[1]), []);
});

// Real CLI path: `facet chat` against a fake ACP agent (no model, no network)
// must append a task_plan_outcome/1 envelope after the turn finishes, linked
// to the decision snapshot written before the turn.
test("facet chat (fake ACP) appends task_plan_outcome/1 linked to its decision event", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "chat-plan-outcome-e2e-"));
  const root = path.join(home, "facet-root");
  fs.mkdirSync(root, { recursive: true });
  const fake = path.join(home, "fake-acp.js");
  fs.writeFileSync(fake, `#!${process.execPath}
const { createInterface } = require("node:readline");
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") return send(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: false } });
  if (msg.method === "session/new") return send(msg.id, { sessionId: "fake-acp-session" });
  if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-acp-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } }) + "\\n");
    return send(msg.id, { stopReason: "end_turn" });
  }
  if (msg.id !== undefined) send(msg.id, {});
});
`, { mode: 0o755 });
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  const env = {
    ...process.env,
    HOME: home,
    FACET_HOME: home,
    FACET_ROOT: root,
    FACET_WORK_STORE_BACKEND: "sqlite",
    FACET_ALLOW_LOCAL_WORK_STORE: "1",
    FACET_ACP_BIN: fake,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const key of [
    "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY",
    "FACET_WORK_STORE_URL", "TIDE_TASK_ID", "TIDE_TASK_TITLE", "TIDE_CHANGE_ID",
    "FACET_PG_URI", "FACET_DATA_ROOT", "DATA_ROOT", "PLATFORM_DATA_DIR",
  ]) delete env[key];
  const r = spawnSync(
    process.execPath,
    [CLI, "chat", "--harness", "acp", "--prompt", "帮我修一个 bug", "--json"],
    { cwd: home, env, encoding: "utf8", timeout: 90_000 },
  );
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const out = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(out.ok, true);
  assert.equal(out.taskPlanEvent?.schema, TASK_PLAN_EVENT_SCHEMA);
  assert.equal(out.taskPlanEvent?.persisted, true);
  assert.equal(out.taskPlanOutcome?.schema, TASK_PLAN_OUTCOME_SCHEMA);
  assert.equal(out.taskPlanOutcome?.executionStatus, "done");
  assert.equal(out.taskPlanOutcome?.eventId, out.taskPlanEvent?.eventId);

  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const rows = store.listRecords("task_plan", {});
  store.close();
  const decisions = rows.filter((row) => row.schema === TASK_PLAN_EVENT_SCHEMA);
  const outcomes = rows.filter((row) => row.schema === TASK_PLAN_OUTCOME_SCHEMA);
  assert.equal(decisions.length, 1);
  assert.equal(outcomes.length, 1);
  const [decision] = decisions;
  const [outcome] = outcomes;
  assert.deepEqual(validateTaskPlanDecision(decision), []);
  assert.deepEqual(validateTaskPlanOutcome(outcome), []);
  assert.equal(decision.source, "facet.chat");
  assert.equal(decision.catalog_snapshot.capture_reason, "no_pack");
  assert.equal(outcome.event_id, decision.event_id);
  assert.equal(outcome.task_id, decision.task_id);
  assert.match(outcome.task_id, /^chat:/);
  assert.equal(outcome.domain, decision.domain);
  assert.equal(outcome.source, "facet.chat");
  assert.equal(outcome.execution.status, "done");
  assert.equal(outcome.execution.retries, 0);
  assert.deepEqual(outcome.execution.steps, []);
  assert.ok(typeof outcome.execution.harness === "string" && outcome.execution.harness.length > 0);
  assert.equal(outcome.verification.verdict, "unknown");
  assert.equal(outcome.verification.label_source, "none");
  assert.deepEqual(outcome.attribution, { failure_class: "none" });
  assert.ok(outcome.measurements.latency_ms >= 0);
});
