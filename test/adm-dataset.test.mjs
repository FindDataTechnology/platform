// ADM dataset builder (adm-dataset/1): projection, rejections, gates G1–G4,
// split group-by-goalHash, and the real CLI path (`facet adm dataset build`).
//
// Run: node --test test/adm-dataset.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { capabilityAtomsFromManifest, resolveCapabilitySet } from "../packages/facet-kernel/src/capability-assembly.js";
import { buildAdmDecisionRecord } from "../packages/facet-kernel/src/adm-decision.js";
import {
  ADM_DATASET_SCHEMA,
  ADM_EXAMPLE_SCHEMA,
  buildAdmDataset,
  collectAdmExamples,
  evaluateAdmGates,
} from "../lib/adm-dataset.js";
import { registryDigestOf } from "../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2026-12-28T00:00:00.000Z");

function lastJson(text) {
  const lines = String(text ?? "").trim().split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  assert.ok(lines.length > 0, `no JSON line in output: ${text}`);
  return JSON.parse(lines[lines.length - 1]);
}

const MANIFEST = {
  id: "demo-pack",
  skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["目标"], triggers: ["新需求"], cost: 300 },
    { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["派发"], triggers: ["派任务"], cost: 200 },
  ],
};
const ATOMS = capabilityAtomsFromManifest(MANIFEST);
const REGISTRY = registryDigestOf(ATOMS);

function snapshotFor(goal) {
  return resolveCapabilitySet({ goal, role: null, catalog: ATOMS, permissions: [], budget: {} });
}

function seedTask(store, taskId, goal, at, outcome = "pass", extraEvidence = []) {
  const snapshot = snapshotFor(goal);
  const card = { schema: "run-card/1", id: taskId, capabilitySet: snapshot };
  store.putTask({ id: taskId, space: "s1", state: outcome === "pass" ? "committed" : "predicate_failed", updatedAt: at, card });
  const decision = buildAdmDecisionRecord({ taskId, snapshot, registry: REGISTRY, mode: "off", now: at });
  store.append("decision", decision);
  if (outcome !== null) {
    store.append("evidence", { taskId, at: at + 10, verdict: { outcome } });
    store.append("ledger", { taskId, at: at + 11, tokens: { in: 12, out: 3 } });
  }
  for (const row of extraEvidence) store.append("evidence", { taskId, at: at + 20, verdict: { outcome: row } });
  return { decision, snapshot };
}

test("buildAdmDataset: valid decisions → package with all gates green, stable digest", () => {
  const store = createWorkStore({ backend: "memory" });
  seedTask(store, "t1", "新需求 目标1", T0, "pass");
  seedTask(store, "t2", "新需求 目标2", T0 + 1000, "fail");
  seedTask(store, "t3", "新需求 目标3", T0 + 2000, "pass");
  seedTask(store, "t4", "新需求 目标4", T0 + 3000, "pass");

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-dataset-"));
  const first = buildAdmDataset({ store, outDir, now: T0 + 5000 });
  assert.equal(first.ok, true);
  assert.equal(first.written, true);
  assert.equal(first.counts.included, 4);
  assert.equal(first.counts.rejected, 0);
  assert.deepEqual(first.gates.map((g) => g.id), ["G1", "G2", "G3", "G4"]);
  assert.equal(first.gates.every((g) => g.ok), true);

  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
  assert.equal(manifest.schema, ADM_DATASET_SCHEMA);
  assert.equal(manifest.datasetDigest, first.datasetDigest);
  assert.equal(manifest.examplesCount, 4);
  assert.equal(manifest.splits.counts.train + manifest.splits.counts.val + manifest.splits.counts.test, 4);
  assert.equal(manifest.splits.counts.train, 3);
  assert.equal(manifest.splits.counts.val, 1);
  assert.equal(manifest.splits.counts.test, 0);
  assert.equal(manifest.distribution.verdicts.pass, 3);
  assert.equal(manifest.distribution.verdicts.fail, 1);
  assert.deepEqual(manifest.registryDigests, [REGISTRY.digest]);

  const lines = fs.readFileSync(path.join(outDir, "examples.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 4);
  const example = JSON.parse(lines[0]);
  assert.equal(example.schema, ADM_EXAMPLE_SCHEMA);
  assert.equal(example.state.goalHash.length > 0, true);
  assert.deepEqual(example.target.selectedIds, ["demo-pack:alpha"]);
  assert.ok(example.options.some((o) => o.id === "demo-pack:alpha" && o.status === "selected"));
  assert.ok(example.options.some((o) => o.id === "demo-pack:beta" && o.status === "deferred"));
  assert.equal(example.labels.verdict, "pass");
  assert.deepEqual(example.labels.tokens, { in: 12, out: 3 });

  const second = buildAdmDataset({ store, outDir: fs.mkdtempSync(path.join(os.tmpdir(), "adm-dataset2-")), now: T0 + 9999 });
  assert.equal(second.datasetDigest, first.datasetDigest, "datasetDigest must ignore build wall-clock");
});

test("G2 label coverage: no evidence labels → gate fails, no package written", () => {
  const store = createWorkStore({ backend: "memory" });
  seedTask(store, "t1", "新需求 目标1", T0, null);
  seedTask(store, "t2", "新需求 目标2", T0 + 1000, null);
  const outDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "adm-dataset-g2-")), "pkg");
  const result = buildAdmDataset({ store, outDir, now: T0 + 5000 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "ADM_DATASET_GATE_FAILED");
  assert.equal(result.written, false);
  assert.equal(result.gates.find((g) => g.id === "G2").ok, false);
  assert.equal(fs.existsSync(outDir), false);
});

test("G3 ambiguity: conflicting evidence outcomes exceed threshold → gate fails", () => {
  const store = createWorkStore({ backend: "memory" });
  seedTask(store, "t1", "新需求 目标1", T0, "pass");
  seedTask(store, "t2", "新需求 目标2", T0 + 1000, "pass", ["fail"]);
  const result = buildAdmDataset({ store, now: T0 + 5000 });
  assert.equal(result.ok, false);
  assert.equal(result.gates.find((g) => g.id === "G3").ok, false);
  assert.equal(result.metrics.ambiguityRate, 0.5);
});

test("G1 snapshot integrity: digest-mismatched sample is rejected and counted", () => {
  const store = createWorkStore({ backend: "memory" });
  seedTask(store, "t1", "新需求 目标1", T0, "pass");
  seedTask(store, "t2", "新需求 目标2", T0 + 1000, "pass");
  // Replace t2's card snapshot with a valid snapshot for a different goal:
  // verifyCapabilitySetSnapshot passes, but its digest no longer matches the decision.
  const t2 = store.getTask("t2");
  store.putTask({ ...t2, card: { ...t2.card, capabilitySet: snapshotFor("派任务") } });
  const collected = collectAdmExamples({ store });
  assert.equal(collected.sampled, 2);
  assert.equal(collected.examples.length, 1);
  assert.deepEqual(collected.rejected.map((r) => r.reason), ["snapshot_digest_mismatch"]);
  const result = buildAdmDataset({ store, now: T0 + 5000 });
  assert.equal(result.gates.find((g) => g.id === "G1").ok, false);
});

test("G4 split leakage: same goalHash never spans splits (grouped assignment)", () => {
  const store = createWorkStore({ backend: "memory" });
  // Two tasks share the same goal text at opposite ends of the time window.
  seedTask(store, "t1", "新需求 同目标", T0, "pass");
  seedTask(store, "t2", "新需求 目标2", T0 + 1000, "pass");
  seedTask(store, "t3", "新需求 目标3", T0 + 2000, "pass");
  seedTask(store, "t4", "新需求 同目标", T0 + 3000, "fail");
  const { examples } = collectAdmExamples({ store });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-dataset-g4-"));
  const result = buildAdmDataset({ store, outDir, now: T0 + 5000 });
  assert.equal(result.ok, true);
  assert.equal(result.gates.find((g) => g.id === "G4").ok, true);
  const lines = fs.readFileSync(result.examplesFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const byGoal = new Map();
  for (const ex of lines) {
    if (!byGoal.has(ex.state.goalHash)) byGoal.set(ex.state.goalHash, new Set());
    byGoal.get(ex.state.goalHash).add(ex.split);
  }
  for (const splits of byGoal.values()) assert.equal(splits.size, 1);
  assert.ok(examples.length === 4);
});

test("evaluateAdmGates: empty dataset fails closed", () => {
  const gates = evaluateAdmGates({ examples: [], rejected: [], sampled: 0 });
  assert.equal(gates.ok, false);
  assert.equal(gates.gates.every((g) => g.ok === false), true);
});

test("facet adm dataset build CLI: reads real work book, writes package; gate failure exits 1 with no package", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "adm-cli-root-"));
  const packsDir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-cli-packs-"));
  const packDir = path.join(packsDir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST));
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "# alpha\n");
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of [
    "FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_PACKS_DIR", "FACET_WORK_PROJECTS",
    "FACET_ROOT", "FACET_ADM", "FACET_ADM_SIDECAR_URL", "FACET_ADM_SIDECAR_CMD", "FACET_ADM_TIMEOUT_MS",
  ]) delete env[key];

  const runCli = (args) =>
    spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
  const declared = [];
  for (const [i, goal] of ["目标1", "目标2", "目标3"].entries()) {
    const cardFile = path.join(root, `card-${i}.json`);
    fs.writeFileSync(cardFile, JSON.stringify({
      schema: "run-card/1",
      id: `adm-cli-ds-${i}`,
      input: { prompt: "p" },
      requires: { kinds: ["tool"], capabilities: [] },
      acceptance: [{ id: "ran", kind: "command-succeeds" }],
      budget: {},
      deadline: { seconds_max: 60 },
      allowed_harnesses: [],
      cadence: { at: new Date(T0 + 60_000 + i * 1000).toISOString() },
    }));
    const res = runCli(["work", "declare", "--root", root, "--card", cardFile, "--goal", `新需求 ${goal}`, "--packs-dir", packsDir, "--now", new Date(T0 + i * 1000).toISOString()]);
    assert.equal(res.status, 0, res.stderr);
    declared.push(lastJson(res.stdout).task.id);
  }
  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  for (const [i, taskId] of declared.entries()) {
    store.append("evidence", { taskId, at: T0 + 10_000 + i, verdict: { outcome: i === 1 ? "fail" : "pass" } });
  }
  store.close();

  const outDir = path.join(root, "pkg");
  const built = runCli(["adm", "dataset", "build", "--root", root, "--out", outDir, "--json"]);
  assert.equal(built.status, 0, built.stderr);
  const summary = lastJson(built.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.counts.included, 3);
  assert.equal(summary.written, true);
  assert.equal(fs.existsSync(path.join(outDir, "manifest.json")), true);
  assert.equal(fs.existsSync(path.join(outDir, "examples.jsonl")), true);

  const failRoot = fs.mkdtempSync(path.join(os.tmpdir(), "adm-cli-fail-"));
  const cardFile = path.join(failRoot, "card.json");
  fs.writeFileSync(cardFile, JSON.stringify({
    schema: "run-card/1",
    id: "adm-cli-nolabel",
    input: { prompt: "p" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + 60_000).toISOString() },
  }));
  const decl = spawnSync(process.execPath, [CLI, "work", "declare", "--root", failRoot, "--card", cardFile, "--goal", "新需求 x", "--packs-dir", packsDir, "--now", new Date(T0).toISOString()], { cwd: failRoot, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(decl.status, 0, decl.stderr);
  const failOut = path.join(failRoot, "pkg");
  const failed = spawnSync(process.execPath, [CLI, "adm", "dataset", "build", "--root", failRoot, "--out", failOut, "--json"], { cwd: failRoot, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(failed.status, 1);
  const err = lastJson(failed.stderr);
  assert.equal(err.error.code, "ADM_DATASET_GATE_FAILED");
  assert.equal(fs.existsSync(failOut), false);
});