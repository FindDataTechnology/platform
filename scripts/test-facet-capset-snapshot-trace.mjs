#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// facet-capability-assembly 故事 us-capset-snapshot-trace 场景判据
// （openspec: facet-capset-snapshot-trace-evidence）。
//
// 证据对象是真实用户面与真实内核路径，不 mock CLI/存储：
//   ac-capset-card-valid    真实 `facet capability resolve` 产物作为 run card 的 capabilitySet，
//                           经 `facet work declare` 声明、`facet work show` 读回 digest 一致且 pending
//   ac-capset-card-tampered 篡改 selected 或 schema 错的卡经 `facet work declare` 被拒：
//                           错误码 INVALID_CARD（信息含 digest does not match / schema），store 无任务
//   ac-capset-settle-ref    两张卡（一带合法快照、一无快照）由同一确定性 executor 在 tick 结算，
//                           evidence 与 ledger 仅带快照的记录含 capabilitySet{digest,goal,role,selected[]}
//
// 用法：node scripts/test-facet-capset-snapshot-trace.mjs --story us-capset-snapshot-trace --scenario <id> | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Hermetic acceptance probe: local JSONL work book is an explicit test fixture.
process.env.FACET_ALLOW_LOCAL_WORK_STORE = process.env.FACET_ALLOW_LOCAL_WORK_STORE || "1";
const CLI = path.join(ROOT, "facet/cli/facet.js");
const STORY = "us-capset-snapshot-trace";
const SCENARIOS = ["ac-capset-card-valid", "ac-capset-card-tampered", "ac-capset-settle-ref"];
const T0 = Date.parse("2026-12-28T00:00:00.000Z");
const MIN = 60_000;
const GOAL = "来了一个新需求";
const MANIFEST = {
  id: "demo-pack",
  name: "Demo Pack",
  skills: [
    { name: "alpha", description: "甲技能" },
    { name: "beta", description: "乙技能" },
  ],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["目标"], triggers: ["新需求"], cost: 300 },
    { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["派发"], triggers: ["派任务"], cost: 200 },
  ],
};
const CLEAN_ENV_KEYS = [
  "FACET_WORK_ACP_SPEC",
  "FACET_ACP_BIN",
  "FACET_WORK_SPACE",
  "FACET_HARNESS_CONFIG",
  "FACET_WORK_TICK_MS",
  "FACET_PACKS_DIR",
  "FACET_WORK_STORE_URL",
  "FACET_WORK_STORE_BACKEND",
  "FACET_WORK_PROJECTS",
];

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error(`usage: node scripts/test-facet-capset-snapshot-trace.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
  process.exit(0);
}
if (!all && story !== STORY) {
  console.error(`unknown story '${story}' (expected ${STORY})`);
  process.exit(2);
}
if (!all && !SCENARIOS.includes(scenario)) {
  console.error(`unknown scenario '${scenario}' (expected ${SCENARIOS.join("|")})`);
  process.exit(2);
}

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of CLEAN_ENV_KEYS) delete env[key];
  // Work book is Postgres-only by default: an explicitly rooted isolated temp
  // book must opt into a local backend for the cross-process CLI scenarios.
  return { ...env, FACET_WORK_STORE_BACKEND: "sqlite" };
}

function lastJson(text) {
  const lines = String(text || "").split("\n").map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* keep scanning */
    }
  }
  throw new Error(`expected a JSON line, got: ${String(text).slice(0, 400)}`);
}

function cli(cwd, args) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: cleanEnv(),
    encoding: "utf8",
    timeout: 60_000,
  });
  let json = null;
  try {
    json = lastJson(res.status === 0 ? res.stdout : res.stderr || res.stdout);
  } catch {
    /* surfaced by the assertion that needs it */
  }
  return { res, json };
}

function writePacks(root) {
  const packsDir = path.join(root, "packs");
  const packDir = path.join(packsDir, MANIFEST.id);
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "beta"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST, null, 2));
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "---\nname: alpha\n---\n甲技能正文\n");
  fs.writeFileSync(path.join(packDir, "skills", "beta", "SKILL.md"), "---\nname: beta\n---\n乙技能正文\n");
  return packsDir;
}

function resolveViaCli(root, packsDir) {
  const { res, json } = cli(root, ["capability", "resolve", "--goal", GOAL, "--packs-dir", packsDir, "--json"]);
  assert.equal(res.status, 0, `capability resolve failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true, "capability resolve did not return ok:true");
  const snapshot = json.capabilitySet;
  assert.equal(snapshot?.schema, "capability-set/1");
  assert.ok(Array.isArray(snapshot.selected) && snapshot.selected.length > 0, "resolve selected no capability");
  assert.equal(typeof snapshot.digest, "string");
  assert.ok(snapshot.digest.length > 0);
  return snapshot;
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

function writeCard(root, id, extra = {}) {
  const file = path.join(root, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify(card(id, extra)));
  return file;
}

// ── ac-capset-card-valid ────────────────────────────────────────────────────

function checkCardValid() {
  const root = tmp("capset-valid-");
  const snapshot = resolveViaCli(root, writePacks(root));
  const cardFile = writeCard(root, "valid-card", { capabilitySet: snapshot });
  const now = new Date(T0).toISOString();

  const declare = cli(root, ["work", "declare", "--root", root, "--card", cardFile, "--now", now]);
  assert.equal(declare.res.status, 0, declare.res.stderr || declare.res.stdout);
  assert.equal(declare.json?.ok, true);
  assert.equal(declare.json.task.state, "pending", "valid card must enter pending");
  assert.equal(declare.json.task.card.capabilitySet.digest, snapshot.digest, "declare digest must match resolve output");
  assert.deepEqual(
    declare.json.task.card.capabilitySet.selected.map((s) => s.id),
    snapshot.selected.map((s) => s.id),
  );

  const show = cli(root, ["work", "show", "valid-card", "--root", root, "--now", now]);
  assert.equal(show.res.status, 0, show.res.stderr || show.res.stdout);
  assert.equal(show.json?.ok, true);
  assert.equal(show.json.task.state, "pending");
  assert.equal(show.json.task.card.capabilitySet.digest, snapshot.digest, "show digest must match resolve output");
  assert.deepEqual(
    show.json.task.card.capabilitySet.selected.map((s) => s.id),
    snapshot.selected.map((s) => s.id),
  );

  const list = cli(root, ["work", "list", "--root", root, "--json"]);
  assert.equal(list.res.status, 0, list.res.stderr || list.res.stdout);
  assert.equal(list.json.tasks.length, 1);
  assert.equal(list.json.tasks[0].state, "pending");
}

// ── ac-capset-card-tampered ────────────────────────────────────────────────

function checkCardTampered() {
  const root = tmp("capset-tampered-");
  const snapshot = resolveViaCli(root, writePacks(root));
  const now = new Date(T0).toISOString();

  const tampered = structuredClone(snapshot);
  tampered.selected[0] = { ...tampered.selected[0], summary: `${tampered.selected[0].summary} (tampered)` };
  const wrongSchema = { ...structuredClone(snapshot), schema: "capability-set/0" };

  for (const [id, badSnapshot, pattern] of [
    ["tampered-selected", tampered, /digest does not match/],
    ["wrong-schema", wrongSchema, /schema/],
  ]) {
    const cardFile = writeCard(root, id, { capabilitySet: badSnapshot });
    const declare = cli(root, ["work", "declare", "--root", root, "--card", cardFile, "--now", now]);
    assert.notEqual(declare.res.status, 0, `${id}: declare must be rejected`);
    assert.equal(declare.json?.ok, false, `${id}: error payload must have ok:false`);
    assert.equal(declare.json.error.code, "INVALID_CARD", `${id}: expected INVALID_CARD`);
    assert.match(declare.json.error.message, pattern, `${id}: message ${declare.json.error.message}`);
  }

  const list = cli(root, ["work", "list", "--root", root, "--json"]);
  assert.equal(list.res.status, 0, list.res.stderr || list.res.stdout);
  assert.equal(list.json.tasks.length, 0, "rejected cards must not leave task records");
}

// ── ac-capset-settle-ref ───────────────────────────────────────────────────

async function checkSettleRef() {
  const root = tmp("capset-settle-");
  const snapshot = resolveViaCli(root, writePacks(root));
  const workDir = path.join(root, "work");
  const store = createWorkStore({ dir: workDir, backend: "jsonl" });
  const calls = [];
  const deterministic = {
    name: "deterministic",
    kind: "tool",
    capabilities: [],
    async execute(task) {
      calls.push(task.id);
      return {
        success: true,
        output: "done",
        facts: {},
        usage: { provider: "p", model: "m", tokensIn: 1, tokensOut: 1, costUsd: 0.01 },
      };
    },
  };
  const engine = createWorkEngine({ store, holder: "probe", space: "local", executors: [deterministic] });
  engine.declare(card("with-snapshot", { capabilitySet: snapshot }), { now: T0 });
  engine.declare(card("without-snapshot"), { now: T0 });
  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled.length, 2, "both cards must settle on the same tick");
  assert.deepEqual(result.settled.map((s) => s.state), ["committed", "committed"]);
  assert.deepEqual([...calls].sort(), ["with-snapshot", "without-snapshot"], "same deterministic executor must run both cards");
  store.close();

  // Reopen the on-disk work book: records are read back after settlement.
  const reopened = createWorkStore({ dir: workDir, backend: "jsonl" });
  const expectedRef = {
    digest: snapshot.digest,
    goal: snapshot.goal,
    role: snapshot.role ?? null,
    selected: snapshot.selected.map((s) => s.id),
  };
  for (const kind of ["evidence", "ledger"]) {
    const withSnapshot = reopened.listRecords(kind, { taskId: "with-snapshot" });
    assert.equal(withSnapshot.length, 1, `${kind}: expected one row for with-snapshot`);
    const ref = withSnapshot[0].capabilitySet;
    assert.ok(ref && typeof ref === "object", `${kind}: with-snapshot row must carry capabilitySet`);
    assert.deepEqual(Object.keys(ref).sort(), ["digest", "goal", "role", "selected"]);
    assert.equal(ref.digest, expectedRef.digest);
    assert.equal(ref.goal, expectedRef.goal);
    assert.equal(ref.role, expectedRef.role);
    assert.ok(Array.isArray(ref.selected), `${kind}: selected must be an array`);
    assert.deepEqual(ref.selected, expectedRef.selected);

    const withoutSnapshot = reopened.listRecords(kind, { taskId: "without-snapshot" });
    assert.equal(withoutSnapshot.length, 1, `${kind}: expected one row for without-snapshot`);
    assert.equal(
      Object.hasOwn(withoutSnapshot[0], "capabilitySet"),
      false,
      `${kind}: without-snapshot row must omit capabilitySet`,
    );
  }
  reopened.close();
}

const CHECKS = {
  "ac-capset-card-valid": checkCardValid,
  "ac-capset-card-tampered": checkCardTampered,
  "ac-capset-settle-ref": checkSettleRef,
};

const selectedScenarios = all ? SCENARIOS : [scenario];
let failed = false;
for (const id of selectedScenarios) {
  try {
    await CHECKS[id]();
    console.log(`pass ${STORY}.${id}`);
  } catch (err) {
    failed = true;
    console.error(`FAIL ${STORY}.${id}: ${err?.message ?? err}`);
  }
}
process.exit(failed ? 1 : 0);