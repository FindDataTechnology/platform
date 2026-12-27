// ADM incremental retrain (us-adm-incremental-retrain):
//   registryDigest 变 → 固定 50–100 条 probe 重放 → 掉点超阈值才派生重训 work
//   卡（20–30% 分层 replay + KL anchor）→ eval gate 过前 active 指针不动 →
//   新适配器记录 parentAdapterId 与 trainingWindow。
//
// Run: node --test test/adm-registry-smoke.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import { archiveCatalogSnapshot } from "../lib/capability-assembly-service.js";
import { registryDigestOf } from "../packages/facet-kernel/src/capability-assembly.js";
import {
  ADM_PROBE_COUNT_MAX,
  ADM_PROBE_COUNT_MIN,
  ADM_PROBE_SET_SCHEMA,
  composeKlAnchorConfig,
  composeRetrainDatasetRecipe,
  diffRegistryAtoms,
  evaluateEvalGate,
  loadFixedProbeSet,
  readActiveAdapterPointer,
  readAdapterRecord,
  readRegistryState,
  registerRetrainedAdapter,
  replayFixedProbes,
  resolveActiveAdapterFile,
  resolveRegistryStateFile,
  runAdmRegistryDiff,
  runAdmRegistryPatrol,
  validateProbeSet,
} from "../lib/adm-registry-smoke.js";
import { validateRunCard } from "../packages/facet-kernel/src/work.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const REPO_PACKS = path.join(REPO_ROOT, "packs");
const T0 = Date.parse("2026-12-28T00:00:00.000Z");

function lastJson(text) {
  const lines = String(text ?? "").trim().split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  assert.ok(lines.length > 0, `no JSON line in output: ${text}`);
  return JSON.parse(lines[lines.length - 1]);
}

function makeTempRoot(prefix = "adm-smoke-root-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePacks(dir, { alphaTriggers = ["甲需求"], betaTriggers = ["乙需求"], extra = null } = {}) {
  fs.mkdirSync(path.join(dir, "demo-pack", "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(dir, "demo-pack", "skills", "beta"), { recursive: true });
  const manifest = {
    id: "demo-pack",
    skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["甲产出"], triggers: alphaTriggers, cost: 300 },
      { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["乙产出"], triggers: betaTriggers, cost: 200 },
      ...(extra ? [extra] : []),
    ],
  };
  fs.writeFileSync(path.join(dir, "demo-pack", "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "demo-pack", "skills", "alpha", "SKILL.md"), "# alpha\n");
  fs.writeFileSync(path.join(dir, "demo-pack", "skills", "beta", "SKILL.md"), "# beta\n");
  return dir;
}

function makeProbes() {
  const probes = [];
  for (let i = 0; i < 30; i += 1) {
    const suffix = String(i).padStart(2, "0");
    probes.push({
      id: `p-a-${suffix}`,
      domain: "coding",
      stratum: "alpha",
      goal: `甲需求 任务${i}`,
      expectedSelected: ["demo-pack:alpha"],
    });
    probes.push({
      id: `p-b-${suffix}`,
      domain: "coding",
      stratum: "beta",
      goal: `乙需求 任务${i}`,
      expectedSelected: ["demo-pack:beta"],
    });
  }
  return probes;
}

function writeProbesFile(dir) {
  const file = path.join(dir, "probes.json");
  fs.writeFileSync(file, JSON.stringify({ schema: ADM_PROBE_SET_SCHEMA, probes: makeProbes() }, null, 2));
  return file;
}

test("fixed probe set: 50–100 probes, unique ids, stable digest, replay on repo packs scores 1.0", () => {
  const set = loadFixedProbeSet();
  assert.equal(set.schema, ADM_PROBE_SET_SCHEMA);
  assert.ok(set.probeCount >= ADM_PROBE_COUNT_MIN && set.probeCount <= ADM_PROBE_COUNT_MAX, `probeCount=${set.probeCount}`);
  assert.equal(new Set(set.probes.map((p) => p.id)).size, set.probeCount);
  assert.match(set.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(loadFixedProbeSet().digest, set.digest, "probe set digest is stable");

  const catalog = catalogFromPacksDir(REPO_PACKS);
  const replay = replayFixedProbes({ probes: set.probes, atoms: catalog.atoms });
  assert.equal(replay.probeCount, set.probeCount);
  assert.equal(replay.passed, set.probeCount, JSON.stringify(replay.failures));
  assert.equal(replay.score, 1);

  assert.equal(validateProbeSet({ schema: ADM_PROBE_SET_SCHEMA, probes: set.probes.slice(0, 49) }).ok, false);
  assert.equal(validateProbeSet({ schema: ADM_PROBE_SET_SCHEMA, probes: Array.from({ length: 101 }, (_, i) => ({ id: `x${i}`, goal: "g", expectedSelected: ["a"] })) }).ok, false);
  assert.equal(validateProbeSet({ schema: ADM_PROBE_SET_SCHEMA, probes: [...set.probes, set.probes[0]] }).ok, false);
  assert.throws(
    () => replayFixedProbes({ probes: set.probes.slice(0, 10), atoms: catalog.atoms }),
    (err) => err.code === "ADM_PROBE_SET_INVALID",
  );
});

test("diffRegistryAtoms: field-level diff matches registryDigestOf; order invariant", () => {
  const catalog = catalogFromPacksDir(REPO_PACKS);
  const atoms = catalog.atoms;
  const same = diffRegistryAtoms({ previousAtoms: atoms, nextAtoms: [...atoms].reverse() });
  assert.equal(same.changed, false);
  assert.equal(same.previous.digest, same.next.digest);
  assert.deepEqual(same.added, []);
  assert.deepEqual(same.changedAtoms, []);

  const edited = atoms.map((a) => (a.id === "tide-guide:tide-dispatch" ? { ...a, triggers: a.triggers.filter((t) => t !== "派活") } : a));
  const diff = diffRegistryAtoms({ previousAtoms: atoms, nextAtoms: edited });
  assert.equal(diff.changed, true);
  assert.notEqual(diff.previous.digest, diff.next.digest);
  assert.equal(diff.next.digest, registryDigestOf(edited).digest);
  assert.deepEqual(diff.changedAtoms, [{ id: "tide-guide:tide-dispatch", fields: ["triggers"] }]);
  assert.equal(diff.counts.changed, 1);

  const added = diffRegistryAtoms({
    previousAtoms: atoms,
    nextAtoms: [...atoms, {
      id: "demo:gamma", pack: "demo", localId: "gamma", kind: "skill", ref: "gamma", summary: "丙",
      provides: [], triggers: ["丙"], requires: [], roles: [], permissions: [], verifiers: [], cost: 100, origin: "declared",
    }],
  });
  assert.deepEqual(added.added, ["demo:gamma"]);
  assert.equal(added.changed, true);

  const removed = diffRegistryAtoms({ previousAtoms: atoms, nextAtoms: atoms.filter((a) => a.id !== "tide-guide:tide-ask") });
  assert.deepEqual(removed.removed, ["tide-guide:tide-ask"]);
  assert.equal(removed.changed, true);
});

test("replayFixedProbes: removing an atom's triggers/provides drops the fixed probes above 5%", () => {
  const set = loadFixedProbeSet();
  const catalog = catalogFromPacksDir(REPO_PACKS);
  const edited = catalog.atoms.map((a) => (a.id === "tide-guide:tide-dispatch" ? { ...a, triggers: [], provides: [] } : a));
  const replay = replayFixedProbes({ probes: set.probes, atoms: edited });
  assert.equal(replay.probeCount, 64);
  assert.equal(replay.passed, 60);
  assert.equal(replay.failed, 4);
  assert.equal(replay.score, 0.9375);
  assert.ok(replay.failures.every((f) => f.expectedSelected.includes("tide-guide:tide-dispatch")));
  assert.ok(1 - replay.score > 0.05, "drop must exceed the default threshold");
});

test("retrain recipe enforces 20–30% stratified replay and a KL anchor config", () => {
  const recipe = composeRetrainDatasetRecipe({ registryDigest: "sha256:b", previousRegistryDigest: "sha256:a", parentDatasetDigest: "sha256:d" });
  assert.equal(recipe.replayRatio, 0.25);
  assert.ok(recipe.replayRatio >= 0.2 && recipe.replayRatio <= 0.3);
  assert.equal(recipe.replay.stratified, true);
  assert.deepEqual(recipe.replay.strata, ["verdict", "domain"]);
  assert.equal(recipe.freshRatio, 0.75);
  assert.equal(composeRetrainDatasetRecipe({ replayRatio: 0.2 }).replayRatio, 0.2);
  assert.equal(composeRetrainDatasetRecipe({ replayRatio: 0.3 }).replayRatio, 0.3);
  assert.throws(() => composeRetrainDatasetRecipe({ replayRatio: 0.19 }), (err) => err.code === "ADM_REPLAY_RATIO_INVALID");
  assert.throws(() => composeRetrainDatasetRecipe({ replayRatio: 0.31 }), (err) => err.code === "ADM_REPLAY_RATIO_INVALID");

  const anchor = composeKlAnchorConfig({ parentAdapterId: "adm-parent" });
  assert.equal(anchor.schema, "adm-kl-anchor/1");
  assert.equal(anchor.enabled, true);
  assert.equal(anchor.parentAdapterId, "adm-parent");
  assert.equal(anchor.reference, "parent_adapter_logits");
  assert.equal(anchor.coefficient, 0.5);
  assert.equal(anchor.temperature, 2);
  const rootAnchor = composeKlAnchorConfig({ parentAdapterId: null });
  assert.equal(rootAnchor.parentAdapterId, null);
  assert.equal(rootAnchor.reference, "rule_kernel_distribution");
});

function adapterSpec(overrides = {}) {
  return {
    adapterId: "adm-parent",
    rootBaseline: true,
    parentAdapterId: null,
    trainingWindow: { since: "2026-12-27T00:00:00.000Z", until: "2026-12-28T00:00:00.000Z" },
    registryDigest: "sha256:registry-v1",
    datasetDigest: "sha256:dataset-v1",
    baseModel: "Qwen3.5-0.8B",
    eval: { schema: "adm-eval/1", score: 0.9, baselineScore: 0.88, passed: true },
    ...overrides,
  };
}

test("eval gate: fail-closed; explicit passed:false or low score / regression never passes", () => {
  assert.equal(evaluateEvalGate({ report: { schema: "adm-eval/1", score: 0.9 } }).ok, true);
  assert.equal(evaluateEvalGate({ report: { schema: "adm-eval/1", score: 0.5 } }).ok, false);
  assert.equal(evaluateEvalGate({ report: { schema: "adm-eval/1", score: 0.95, passed: false } }).ok, false);
  assert.equal(evaluateEvalGate({ report: { schema: "adm-eval/1", score: 0.8, baselineScore: 0.95 } }).ok, false);
  assert.equal(evaluateEvalGate({ report: null }).ok, false);
  assert.equal(evaluateEvalGate({ report: { score: 0.99 } }).ok, false, "schema is required");
});

test("registerRetrainedAdapter: failing gate keeps active pointer untouched; passing gate moves it; records parentAdapterId + trainingWindow", () => {
  const root = makeTempRoot();
  const first = registerRetrainedAdapter({ root, adapter: adapterSpec(), now: T0 });
  assert.equal(first.gate.ok, true);
  assert.equal(first.adapter.status, "active");
  assert.equal(first.activated, true);
  const pointerFile = resolveActiveAdapterFile({ root });
  const pointerBefore = fs.readFileSync(pointerFile, "utf8");
  assert.equal(JSON.parse(pointerBefore).activeAdapterId, "adm-parent");

  const failing = registerRetrainedAdapter({
    root,
    adapter: adapterSpec({
      adapterId: "adm-candidate-1",
      rootBaseline: false,
      parentAdapterId: "adm-parent",
      trainingWindow: { since: "2026-12-28T00:00:00.000Z", until: "2026-12-28T06:00:00.000Z" },
      registryDigest: "sha256:registry-v2",
      datasetDigest: "sha256:dataset-v2",
      eval: { schema: "adm-eval/1", score: 0.6, baselineScore: 0.9 },
    }),
    now: T0 + 1000,
  });
  assert.equal(failing.gate.ok, false);
  assert.equal(failing.activated, false);
  assert.equal(failing.adapter.status, "candidate");
  assert.equal(failing.adapter.parentAdapterId, "adm-parent");
  assert.equal(failing.adapter.trainingWindow.since, "2026-12-28T00:00:00.000Z");
  assert.equal(failing.adapter.trainingWindow.until, "2026-12-28T06:00:00.000Z");
  assert.equal(fs.readFileSync(pointerFile, "utf8"), pointerBefore, "pointer file must be byte-identical before eval gate passes");
  assert.equal(readActiveAdapterPointer({ root }).activeAdapterId, "adm-parent");
  assert.ok(readAdapterRecord({ root, adapterId: "adm-candidate-1" }), "candidate record is retained");

  const passing = registerRetrainedAdapter({
    root,
    adapter: adapterSpec({
      adapterId: "adm-next",
      rootBaseline: false,
      parentAdapterId: "adm-parent",
      trainingWindow: { since: "2026-12-28T00:00:00.000Z", until: "2026-12-28T06:00:00.000Z" },
      registryDigest: "sha256:registry-v2",
      datasetDigest: "sha256:dataset-v2",
      eval: { schema: "adm-eval/1", score: 0.93, baselineScore: 0.9 },
    }),
    now: T0 + 2000,
  });
  assert.equal(passing.gate.ok, true);
  assert.equal(passing.activated, true);
  assert.equal(passing.adapter.status, "active");
  assert.equal(passing.adapter.parentAdapterId, "adm-parent");
  assert.equal(passing.adapter.trainingWindow.schema, "adm-training-window/1");
  assert.equal(readActiveAdapterPointer({ root }).activeAdapterId, "adm-next");
  assert.ok(readAdapterRecord({ root, adapterId: "adm-parent" }), "previous adapter must be retained");

  assert.throws(
    () => registerRetrainedAdapter({ root, adapter: adapterSpec({ adapterId: "adm-bad", rootBaseline: false, parentAdapterId: null }), now: T0 }),
    (err) => err.code === "ADM_PARENT_REQUIRED",
  );
  assert.throws(
    () => registerRetrainedAdapter({ root, adapter: adapterSpec({ adapterId: "adm-bad2", rootBaseline: true, parentAdapterId: null, trainingWindow: undefined }), now: T0 }),
    (err) => err.code === "ADM_TRAINING_WINDOW_INVALID",
  );
});

test("runAdmRegistryDiff: change → fixed probe replay → drop > threshold derives retrain card with replay + KL anchor; active pointer untouched", () => {
  const root = makeTempRoot();
  const packsDir = writePacks(makeTempRoot("adm-smoke-packs-"));
  const v1Catalog = catalogFromPacksDir(packsDir);
  const v1Registry = registryDigestOf(v1Catalog.atoms);
  const store = createWorkStore({ backend: "memory" });
  archiveCatalogSnapshot({ store, atoms: v1Catalog.atoms, now: T0 - 5000 });
  const registered = registerRetrainedAdapter({
    root,
    adapter: adapterSpec({ registryDigest: v1Registry.digest, datasetDigest: "sha256:dataset-v1" }),
    now: T0 - 1000,
  });
  assert.equal(registered.gate.ok, true);
  const pointerFile = resolveActiveAdapterFile({ root });
  const pointerBefore = fs.readFileSync(pointerFile, "utf8");

  // Same registry → no change, no replay, no retrain card, no state write.
  const unchanged = runAdmRegistryDiff({ root, store, packsDir, probeSet: makeProbes(), now: T0 });
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.smoke, null);
  assert.equal(unchanged.retrainCard.derived, false);
  assert.equal(readRegistryState({ root }), null);

  // Capability atom change: drop alpha's triggers → registryDigest changes and
  // half of the fixed probes miss.
  writePacks(packsDir, { alphaTriggers: [] });
  const v2Catalog = catalogFromPacksDir(packsDir);
  const v2Registry = registryDigestOf(v2Catalog.atoms);
  assert.notEqual(v2Registry.digest, v1Registry.digest);
  archiveCatalogSnapshot({ store, atoms: v2Catalog.atoms, now: T0 + 1000 });

  const result = runAdmRegistryDiff({
    root,
    space: "s1",
    store,
    packsDir,
    probeSet: makeProbes(),
    now: T0 + 2000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.baselineEstablished, false);
  assert.equal(result.diff.changed, true);
  assert.deepEqual(result.diff.changedAtoms, [{ id: "demo-pack:alpha", fields: ["triggers"] }]);
  assert.equal(result.smoke.probeCount, 60);
  assert.equal(result.smoke.baselineScore, 1);
  assert.equal(result.smoke.score, 0.5);
  assert.equal(result.smoke.drop, 0.5);
  assert.equal(result.smoke.exceeded, true);
  assert.equal(result.smoke.baselineSource, "previous_snapshot");

  assert.equal(result.retrainCard.derived, true);
  assert.match(result.retrainCard.cardId, /^adm-retrain-/);
  const dataset = result.retrainCard.dataset;
  assert.ok(dataset.replayRatio >= 0.2 && dataset.replayRatio <= 0.3, `replayRatio=${dataset.replayRatio}`);
  assert.equal(dataset.replay.stratified, true);
  assert.deepEqual(dataset.replay.strata, ["verdict", "domain"]);
  const kl = result.retrainCard.klAnchor;
  assert.equal(kl.enabled, true);
  assert.equal(kl.parentAdapterId, "adm-parent");
  assert.equal(kl.coefficient, 0.5);
  assert.equal(kl.temperature, 2);
  assert.equal(result.retrainCard.parentAdapterId, "adm-parent");
  assert.equal(result.retrainCard.trainingWindow.schema, "adm-training-window/1");
  assert.ok(Date.parse(result.retrainCard.trainingWindow.since) <= Date.parse(result.retrainCard.trainingWindow.until));

  // The retrain work card is really persisted in the work book and valid.
  const task = store.getTask(result.retrainCard.cardId);
  assert.ok(task, "retrain work card must be declared in the work store");
  assert.equal(task.state, "pending");
  assert.equal(validateRunCard(task.card).id, result.retrainCard.cardId);
  assert.equal(task.card.input.kind, "adm.retrain");
  const retrain = task.card.input.retrain;
  assert.equal(retrain.schema, "adm-retrain-card/1");
  assert.equal(retrain.registryDiff.previousDigest, v1Registry.digest);
  assert.equal(retrain.registryDiff.nextDigest, v2Registry.digest);
  assert.equal(retrain.dataset.replayRatio, dataset.replayRatio);
  assert.equal(retrain.klAnchor.schema, "adm-kl-anchor/1");
  assert.equal(retrain.parentAdapterId, "adm-parent");
  assert.equal(retrain.trainingWindow.schema, "adm-training-window/1");
  assert.ok(Array.isArray(retrain.registryDiff.changedAtoms) && retrain.registryDiff.changedAtoms.length === 1);

  // active 指针在过 eval gate 前不动。
  assert.equal(fs.readFileSync(pointerFile, "utf8"), pointerBefore);
  assert.equal(readActiveAdapterPointer({ root }).activeAdapterId, "adm-parent");

  // State records the new registry + pending retrain card; re-running is unchanged.
  const state = readRegistryState({ root });
  assert.equal(state.registryDigest, v2Registry.digest);
  assert.equal(state.baselineScore, 0.5);
  assert.equal(state.lastSmoke.retrainCardId, result.retrainCard.cardId);
  const tasksBefore = store.listTasks().length;
  const again = runAdmRegistryDiff({ root, space: "s1", store, packsDir, probeSet: makeProbes(), now: T0 + 3000 });
  assert.equal(again.changed, false);
  assert.equal(again.retrainCard.derived, false);
  assert.equal(store.listTasks().length, tasksBefore, "no duplicate card on re-run");
  store.close();
});

test("runAdmRegistryDiff: registry change without a probe drop does not derive a retrain card", () => {
  const root = makeTempRoot();
  const packsDir = writePacks(makeTempRoot("adm-smoke-packs-minor-"));
  const store = createWorkStore({ backend: "memory" });
  archiveCatalogSnapshot({ store, atoms: catalogFromPacksDir(packsDir).atoms, now: T0 - 1000 });

  // First observation establishes the baseline (state file), no retrain.
  const first = runAdmRegistryDiff({ root, space: "s1", store, packsDir, probeSet: makeProbes(), now: T0 });
  assert.equal(first.changed, false);
  assert.equal(first.baselineEstablished, true);
  assert.equal(first.smoke.baselineScore, 1);
  assert.equal(first.smoke.drop, 0);
  assert.equal(first.retrainCard.derived, false);
  assert.equal(readRegistryState({ root }).registryDigest, first.registry.digest);

  // Add a new atom unrelated to the fixed probes: registryDigest changes, probe
  // score stays 1.0 → drop 0 ≤ threshold → no retrain card.
  writePacks(packsDir, {
    extra: { id: "gamma", kind: "skill", ref: "gamma", summary: "丙", provides: ["丙产出"], triggers: ["丙需求"], cost: 100 },
  });
  const second = runAdmRegistryDiff({ root, space: "s1", store, packsDir, probeSet: makeProbes(), now: T0 + 1000 });
  assert.equal(second.changed, true);
  assert.deepEqual(second.diff.added, ["demo-pack:gamma"]);
  assert.equal(second.smoke.probeCount, 60);
  assert.equal(second.smoke.score, 1);
  assert.equal(second.smoke.drop, 0);
  assert.equal(second.smoke.exceeded, false);
  assert.equal(second.retrainCard.derived, false);
  assert.equal(second.retrainCard.reason, "drop_within_threshold");
  assert.equal(store.listTasks().length, 0);
  store.close();
});

test("runAdmRegistryPatrol: disabled by default; enabled runs smoke on change and derives card; throttled in between", () => {
  const root = makeTempRoot();
  const packsDir = writePacks(makeTempRoot("adm-smoke-packs-patrol-"));
  const probesFile = writeProbesFile(makeTempRoot("adm-smoke-probes-"));
  const store = createWorkStore({ backend: "memory" });

  const disabled = runAdmRegistryPatrol({ root, env: {}, home: root, now: T0, store });
  assert.equal(disabled.action, "disabled");
  assert.equal(fs.existsSync(path.join(root, "adm")), false, "disabled patrol writes nothing");

  const policyFile = path.join(root, "adm", "registry-patrol.json");
  fs.mkdirSync(path.dirname(policyFile), { recursive: true });
  fs.writeFileSync(policyFile, JSON.stringify({
    schema: "adm-registry-patrol-policy/1",
    enabled: true,
    minIntervalMs: 60_000,
    packsDir,
    dropThreshold: 0.05,
    replayRatio: 0.25,
  }));

  const first = runAdmRegistryPatrol({ root, env: { FACET_WORK_SPACE: "s1" }, home: root, now: T0, store, probeSetFile: probesFile });
  assert.equal(first.action, "unchanged");
  assert.equal(first.result.baselineEstablished, true);
  assert.equal(first.result.smoke.score, 1);
  assert.ok(fs.existsSync(path.join(root, "adm", "registry-patrol-state.json")));

  const throttled = runAdmRegistryPatrol({ root, env: {}, home: root, now: T0 + 1000, store, probeSetFile: probesFile });
  assert.equal(throttled.action, "throttled");

  writePacks(packsDir, { alphaTriggers: [] });
  const due = runAdmRegistryPatrol({ root, env: {}, home: root, now: T0 + 120_000, store, probeSetFile: probesFile });
  assert.equal(due.action, "retrain_derived");
  assert.equal(due.result.smoke.exceeded, true);
  assert.ok(due.result.retrainCard.derived);
  assert.equal(readActiveAdapterPointer({ root }), null, "patrol never creates/moves the active pointer");
  store.close();
});

test("CLI: facet adm registry diff + facet adm adapter register (real command path, sqlite work book)", async () => {
  const root = makeTempRoot("adm-smoke-cli-root-");
  const packsDir = writePacks(makeTempRoot("adm-smoke-cli-packs-"));
  const probesFile = writeProbesFile(makeTempRoot("adm-smoke-cli-probes-"));
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of ["FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_PACKS_DIR", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG", "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_ROOT"]) delete env[key];
  const { admMain } = await import("../facet/cli/adm-commands.mjs");
  const runCli = async (args) => {
    const outLines = [];
    const errLines = [];
    const status = await admMain(args, {
      env,
      home: root,
      log: (line) => outLines.push(line),
      logError: (line) => errLines.push(line),
    });
    return { status, stdout: outLines.join("\n"), stderr: errLines.join("\n") };
  };

  const baseline = await runCli(["registry", "diff", "--root", root, "--packs-dir", packsDir, "--probes", probesFile, "--now", new Date(T0).toISOString(), "--json"]);
  assert.equal(baseline.status, 0, baseline.stderr);
  const baseOut = lastJson(baseline.stdout);
  assert.equal(baseOut.ok, true);
  assert.equal(baseOut.baselineEstablished, true);
  assert.equal(baseOut.changed, false);
  assert.equal(baseOut.smoke.probeCount, 60);
  assert.equal(baseOut.smoke.score, 1);

  writePacks(packsDir, { alphaTriggers: [] });
  const v2Registry = registryDigestOf(catalogFromPacksDir(packsDir).atoms);
  const diff = await runCli(["registry", "diff", "--root", root, "--packs-dir", packsDir, "--probes", probesFile, "--now", new Date(T0 + 1000).toISOString(), "--json"]);
  assert.equal(diff.status, 0, diff.stderr);
  const out = lastJson(diff.stdout);
  assert.equal(out.changed, true);
  assert.equal(out.smoke.exceeded, true);
  assert.equal(out.smoke.drop, 0.5);
  assert.equal(out.retrainCard.derived, true);
  assert.ok(out.retrainCard.dataset.replayRatio >= 0.2 && out.retrainCard.dataset.replayRatio <= 0.3);
  assert.equal(out.retrainCard.dataset.replay.stratified, true);
  assert.equal(out.retrainCard.klAnchor.enabled, true);
  assert.equal(out.activeAdapterId, null);
  assert.equal(fs.existsSync(path.join(root, "adm", "active-adapter.json")), false);

  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const task = store.getTask(out.retrainCard.cardId);
  assert.ok(task, "CLI derived retrain card must be in the work book");
  assert.equal(task.card.input.retrain.dataset.replayRatio, out.retrainCard.dataset.replayRatio);
  assert.equal(task.card.input.retrain.klAnchor.parentAdapterId, null);
  assert.ok(task.card.input.retrain.trainingWindow.since && task.card.input.retrain.trainingWindow.until);
  store.close();

  // adapter register: failing eval gate records candidate but does not create/move the pointer.
  const failFile = path.join(root, "adapter-fail.json");
  fs.writeFileSync(failFile, JSON.stringify({
    adapterId: "adm-cand",
    parentAdapterId: "adm-parent",
    trainingWindow: { since: new Date(T0).toISOString(), until: new Date(T0 + 3600_000).toISOString() },
    registryDigest: v2Registry.digest,
    datasetDigest: "sha256:cli-dataset",
    eval: { schema: "adm-eval/1", score: 0.4, baselineScore: 0.9 },
  }));
  const regFail = await runCli(["adapter", "register", "--root", root, "--file", failFile, "--now", new Date(T0 + 2000).toISOString(), "--json"]);
  assert.equal(regFail.status, 0, regFail.stderr);
  const failOut = lastJson(regFail.stdout);
  assert.equal(failOut.gate.ok, false);
  assert.equal(failOut.status, "candidate");
  assert.equal(failOut.activated, false);
  assert.equal(failOut.activeAdapterId, null);
  assert.equal(fs.existsSync(path.join(root, "adm", "active-adapter.json")), false);

  // adapter register: passing eval gate moves the active pointer.
  const passFile = path.join(root, "adapter-pass.json");
  fs.writeFileSync(passFile, JSON.stringify({
    adapterId: "adm-next",
    parentAdapterId: "adm-cand",
    trainingWindow: { since: new Date(T0).toISOString(), until: new Date(T0 + 3600_000).toISOString() },
    registryDigest: v2Registry.digest,
    datasetDigest: "sha256:cli-dataset",
    eval: { schema: "adm-eval/1", score: 0.93, baselineScore: 0.9 },
  }));
  const regPass = await runCli(["adapter", "register", "--root", root, "--file", passFile, "--now", new Date(T0 + 3000).toISOString(), "--json"]);
  assert.equal(regPass.status, 0, regPass.stderr);
  const passOut = lastJson(regPass.stdout);
  assert.equal(passOut.gate.ok, true);
  assert.equal(passOut.status, "active");
  assert.equal(passOut.activated, true);
  assert.equal(passOut.activeAdapterId, "adm-next");
  const pointer = JSON.parse(fs.readFileSync(path.join(root, "adm", "active-adapter.json"), "utf8"));
  assert.equal(pointer.activeAdapterId, "adm-next");
  const nextRecord = JSON.parse(fs.readFileSync(path.join(root, "adm", "adapters", "adm-next.json"), "utf8"));
  assert.equal(nextRecord.parentAdapterId, "adm-cand");
  assert.equal(nextRecord.trainingWindow.since, new Date(T0).toISOString());
  assert.equal(nextRecord.trainingWindow.until, new Date(T0 + 3600_000).toISOString());

  // Usage error: replay ratio outside 20–30% is rejected.
  const badRatio = await runCli(["registry", "diff", "--root", root, "--packs-dir", packsDir, "--replay-ratio", "0.5", "--json"]);
  assert.equal(badRatio.status, 2);
  assert.equal(lastJson(badRatio.stderr).error.code, "USAGE");
});