#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// ability-decision-model 故事 us-adm-incremental-retrain 场景判据
// （openspec: facet-adm-incremental-retrain-evidence）。
//
// 证据对象是真实用户面：隔离临时根 + 真实 packs 副本 + 真实 sqlite work book，全部经
// `node facet/cli/facet.js adm registry diff|adapter register` CLI 子进程落盘与读取，
// 另有真实巡检入口 runAdmRegistryPatrol 落盘策略/状态；固定 probe 集直接使用仓库自带的
// lib/adm-smoke-probes.json（64 条，50–100 内），不 mock CLI / 存储 / 装配内核：
//   ac-adm-registry-smoke
//     Given  packs 的 capability atoms 变化导致 registryDigest 变；
//     When   巡检（runAdmRegistryPatrol）或 `facet adm registry diff` 触发；
//     Then   先跑 50–100 条固定 probe 重放（probeCount=64、probeSetDigest 稳定）；
//            掉点未超阈值不派生重训卡；掉点超阈值才派生重训 work 卡（dataset 含
//            20–30% 分层 replay + KL anchor 配置）；未过 eval gate 前 active 指针
//            一个字节都不动；过 gate 后新适配器记录 parentAdapterId 与训练窗口。
//
// 用法：node scripts/test-adm-registry-smoke.mjs --story us-adm-incremental-retrain --scenario <id> | --all
// 退出码：0=pass（无参按 lane-skip 打印 usage）｜1=fail（具名）｜2=用法/未知场景

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import { registryDigestOf } from "../packages/facet-kernel/src/capability-assembly.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { archiveCatalogSnapshot } from "../lib/capability-assembly-service.js";
import { validateRunCard } from "../packages/facet-kernel/src/work.js";
import {
  ADM_PROBE_COUNT_MAX,
  ADM_PROBE_COUNT_MIN,
  ADM_REPLAY_RATIO_MAX,
  ADM_REPLAY_RATIO_MIN,
  loadFixedProbeSet,
  runAdmRegistryPatrol,
} from "../lib/adm-registry-smoke.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "facet/cli/facet.js");
const STORY = "us-adm-incremental-retrain";
const SCENARIOS = ["ac-adm-registry-smoke"];
const T0 = Date.parse("2026-12-29T00:00:00.000Z");
const DAY_MS = 24 * 3600_000;
const REUSED_PACKS = ["tide-guide", "architecture-artifacts"];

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
  "FACET_ROOT",
  "FACET_ADM",
  "FACET_ADM_SIDECAR_URL",
  "FACET_ADM_SIDECAR_CMD",
  "FACET_ADM_TIMEOUT_MS",
];

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error(`usage: node scripts/test-adm-registry-smoke.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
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

const iso = (ms) => new Date(ms).toISOString();

function cleanEnv() {
  const env = { ...process.env };
  for (const key of CLEAN_ENV_KEYS) delete env[key];
  // Isolated temp root + explicit sqlite work book fixture (never the shared ledger).
  return { ...env, FACET_WORK_STORE_BACKEND: "sqlite", PLATFORM_ALLOW_SQLITE_TESTS: "1" };
}

process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";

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
    timeout: 120_000,
  });
  let json = null;
  try {
    json = lastJson(res.status === 0 ? res.stdout : (res.stderr || res.stdout));
  } catch {
    /* surfaced by the assertion that needs it */
  }
  return { res, json };
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Real packs copy: the fixed probe set targets tide-guide + architecture-artifacts atoms. */
function copyPacks() {
  const dir = tmp("adm-ev-smoke-packs-");
  for (const pack of REUSED_PACKS) {
    fs.cpSync(path.join(ROOT, "packs", pack), path.join(dir, pack), { recursive: true });
  }
  return dir;
}

function mutateGuideManifest(packsDir, mutate) {
  const file = path.join(packsDir, "tide-guide", "manifest.json");
  const manifest = readJson(file);
  mutate(manifest);
  writeJson(file, manifest);
}

function registryDigestOfPacks(packsDir) {
  return registryDigestOf(catalogFromPacksDir(packsDir).atoms).digest;
}

function withWorkStore(root, fn) {
  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

function archiveSnapshot(root, packsDir, now) {
  const atoms = catalogFromPacksDir(packsDir).atoms;
  withWorkStore(root, (store) => archiveCatalogSnapshot({ store, atoms, now }));
}

function scenarioRegistrySmoke() {
  const fixed = loadFixedProbeSet();
  assert.ok(
    fixed.probeCount >= ADM_PROBE_COUNT_MIN && fixed.probeCount <= ADM_PROBE_COUNT_MAX,
    `repository fixed probe set must stay within 50–100 probes (got ${fixed.probeCount})`,
  );
  assert.equal(fixed.probeCount, 64);

  const root = tmp("adm-ev-smoke-");
  const packsDir = copyPacks();
  const files = {
    pointer: path.join(root, "adm", "active-adapter.json"),
    state: path.join(root, "adm", "registry-state.json"),
    adapter: (id) => path.join(root, "adm", "adapters", `${id}.json`),
  };
  const v1 = registryDigestOfPacks(packsDir);

  // ── 1. Baseline: first registry diff establishes state, replays 50–100 fixed probes,
  //       derives no retrain card and never creates an active pointer.
  let { res, json } = cli(root, [
    "adm", "registry", "diff",
    "--root", root, "--packs-dir", packsDir,
    "--now", iso(T0), "--json",
  ]);
  assert.equal(res.status, 0, `baseline registry diff failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true);
  assert.equal(json.baselineEstablished, true);
  assert.equal(json.changed, false);
  assert.equal(json.registryDigest, v1);
  assert.ok(json.smoke.probeCount >= 50 && json.smoke.probeCount <= 100, `probeCount=${json.smoke.probeCount}`);
  assert.equal(json.smoke.probeCount, fixed.probeCount);
  assert.equal(json.smoke.probeSetDigest, fixed.digest, "must replay the repository fixed probe set");
  assert.equal(json.smoke.score, 1);
  assert.equal(json.smoke.drop, 0);
  assert.equal(json.retrainCard.derived, false);
  assert.equal(json.activeAdapterId, null);
  assert.equal(fs.existsSync(files.pointer), false, "baseline diff must not create the active pointer");
  assert.ok(fs.existsSync(files.state), "baseline diff persists the observed registry state");
  archiveSnapshot(root, packsDir, T0);

  // ── 2. Active parent adapter (root baseline) passes the eval gate and becomes active.
  const parentFile = path.join(root, "adapter-parent.json");
  writeJson(parentFile, {
    adapterId: "adm-parent",
    rootBaseline: true,
    parentAdapterId: null,
    trainingWindow: { since: iso(T0 - 2 * DAY_MS), until: iso(T0 - DAY_MS) },
    registryDigest: v1,
    datasetDigest: "sha256:dataset-v1",
    baseModel: "Qwen3.5-0.8B",
    eval: { schema: "adm-eval/1", score: 0.9, baselineScore: 0.88, passed: true },
  });
  ({ res, json } = cli(root, [
    "adm", "adapter", "register",
    "--root", root, "--file", parentFile,
    "--now", iso(T0 + 1000), "--json",
  ]));
  assert.equal(res.status, 0, `adapter register parent failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true);
  assert.equal(json.adapterId, "adm-parent");
  assert.equal(json.status, "active");
  assert.equal(json.activated, true);
  assert.equal(json.gate.ok, true);
  assert.equal(json.activeAdapterId, "adm-parent");
  assert.ok(fs.existsSync(files.pointer));
  const pointerBefore = fs.readFileSync(files.pointer, "utf8");
  assert.equal(JSON.parse(pointerBefore).activeAdapterId, "adm-parent");

  // ── 3. Capability atom added (registryDigest changes) without any probe drop:
  //       fixed probes are replayed, drop 0 ≤ threshold, NO retrain card is derived.
  mutateGuideManifest(packsDir, (manifest) => {
    manifest.capabilities.push({
      id: "gamma", kind: "skill", ref: "gamma", summary: "丙",
      provides: [], triggers: ["丙需求"], cost: 100,
    });
  });
  const v2 = registryDigestOfPacks(packsDir);
  assert.notEqual(v2, v1, "adding a capability atom must change registryDigest");
  archiveSnapshot(root, packsDir, T0 + 1500);
  ({ res, json } = cli(root, [
    "adm", "registry", "diff",
    "--root", root, "--packs-dir", packsDir,
    "--now", iso(T0 + 2000), "--json",
  ]));
  assert.equal(res.status, 0, `minor registry diff failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true);
  assert.equal(json.changed, true);
  assert.equal(json.registryDigest, v2);
  assert.equal(json.previousRegistryDigest, v1);
  assert.ok(json.diff.added.includes("tide-guide:gamma"), `added=${JSON.stringify(json.diff.added)}`);
  assert.equal(json.smoke.probeCount, fixed.probeCount);
  assert.equal(json.smoke.probeSetDigest, fixed.digest);
  assert.equal(json.smoke.score, 1);
  assert.equal(json.smoke.drop, 0);
  assert.equal(json.smoke.exceeded, false);
  assert.equal(json.retrainCard.derived, false);
  assert.equal(json.retrainCard.reason, "drop_within_threshold");
  assert.equal(json.activeAdapterId, "adm-parent");
  assert.equal(fs.readFileSync(files.pointer, "utf8"), pointerBefore);
  assert.equal(withWorkStore(root, (store) => store.listTasks("local").length), 0, "no retrain card below threshold");

  // ── 4. Capability atom mutates (tide-dispatch triggers + provides emptied) so the
  //       fixed probes drop 4/64 = 6.25% > 5% threshold → retrain work card derived
  //       with 20–30% stratified replay + KL anchor; active pointer stays untouched.
  mutateGuideManifest(packsDir, (manifest) => {
    const atom = manifest.capabilities.find((cap) => cap.id === "tide-dispatch");
    assert.ok(atom, "tide-guide manifest must declare tide-dispatch");
    atom.triggers = [];
    atom.provides = [];
  });
  const v3 = registryDigestOfPacks(packsDir);
  assert.notEqual(v3, v2, "mutating a capability atom must change registryDigest");
  archiveSnapshot(root, packsDir, T0 + 2500);
  ({ res, json } = cli(root, [
    "adm", "registry", "diff",
    "--root", root, "--packs-dir", packsDir,
    "--drop-threshold", "0.05", "--replay-ratio", "0.25",
    "--kl-coefficient", "0.5", "--kl-temperature", "2.0",
    "--now", iso(T0 + 3000), "--json",
  ]));
  assert.equal(res.status, 0, `breaking registry diff failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true);
  assert.equal(json.changed, true);
  assert.equal(json.registryDigest, v3);
  assert.equal(json.previousRegistryDigest, v2);
  const changedAtom = json.diff.changedAtoms.find((entry) => entry.id === "tide-guide:tide-dispatch");
  assert.ok(changedAtom, `changedAtoms=${JSON.stringify(json.diff.changedAtoms)}`);
  assert.deepEqual([...changedAtom.fields].sort(), ["provides", "triggers"]);

  assert.ok(json.smoke.probeCount >= 50 && json.smoke.probeCount <= 100);
  assert.equal(json.smoke.probeCount, 64);
  assert.equal(json.smoke.probeSetDigest, fixed.digest);
  assert.equal(json.smoke.passed, 60);
  assert.equal(json.smoke.failed, 4);
  assert.equal(json.smoke.score, 0.9375);
  assert.equal(json.smoke.baselineScore, 1);
  assert.equal(json.smoke.drop, 0.0625);
  assert.equal(json.smoke.threshold, 0.05);
  assert.ok(json.smoke.drop > json.smoke.threshold);
  assert.equal(json.smoke.exceeded, true);

  assert.equal(json.retrainCard.derived, true);
  assert.match(json.retrainCard.cardId, /^adm-retrain-/);
  const dataset = json.retrainCard.dataset;
  assert.equal(dataset.schema, "adm-retrain-dataset/1");
  assert.ok(
    dataset.replayRatio >= ADM_REPLAY_RATIO_MIN && dataset.replayRatio <= ADM_REPLAY_RATIO_MAX,
    `replayRatio=${dataset.replayRatio} must stay within 20–30%`,
  );
  assert.equal(dataset.replayRatio, 0.25);
  assert.equal(dataset.replay.stratified, true);
  assert.equal(dataset.replay.ratio, 0.25);
  assert.deepEqual(dataset.replay.strata, ["verdict", "domain"]);
  assert.equal(dataset.freshRatio, 0.75);
  assert.equal(dataset.registryDigest, v3);
  assert.equal(dataset.previousRegistryDigest, v2);

  const kl = json.retrainCard.klAnchor;
  assert.equal(kl.schema, "adm-kl-anchor/1");
  assert.equal(kl.enabled, true);
  assert.equal(kl.parentAdapterId, "adm-parent");
  assert.equal(kl.reference, "parent_adapter_logits");
  assert.equal(kl.coefficient, 0.5);
  assert.equal(kl.temperature, 2);

  assert.equal(json.retrainCard.parentAdapterId, "adm-parent");
  assert.equal(json.retrainCard.trainingWindow.schema, "adm-training-window/1");
  assert.ok(
    Date.parse(json.retrainCard.trainingWindow.since) <= Date.parse(json.retrainCard.trainingWindow.until),
    "trainingWindow.since must not be after until",
  );

  // active 指针在过 eval gate 前不动（逐字节相同）。
  assert.equal(json.activeAdapterId, "adm-parent");
  assert.equal(fs.readFileSync(files.pointer, "utf8"), pointerBefore);

  // The retrain work card is really persisted in the sqlite work book and valid.
  withWorkStore(root, (store) => {
    const tasks = store.listTasks("local");
    assert.equal(tasks.length, 1, "exactly one retrain work card derived");
    const task = store.getTask(json.retrainCard.cardId);
    assert.ok(task, "derived retrain card must exist in the work book");
    assert.equal(task.state, "pending");
    assert.equal(validateRunCard(task.card).id, json.retrainCard.cardId);
    assert.equal(task.card.input.kind, "adm.retrain");
    const retrain = task.card.input.retrain;
    assert.equal(retrain.schema, "adm-retrain-card/1");
    assert.equal(retrain.registryDiff.previousDigest, v2);
    assert.equal(retrain.registryDiff.nextDigest, v3);
    assert.ok(retrain.registryDiff.changedAtoms.some((entry) => entry.id === "tide-guide:tide-dispatch"));
    assert.equal(retrain.dataset.replayRatio, 0.25);
    assert.equal(retrain.dataset.replay.stratified, true);
    assert.equal(retrain.klAnchor.schema, "adm-kl-anchor/1");
    assert.equal(retrain.klAnchor.enabled, true);
    assert.equal(retrain.klAnchor.parentAdapterId, "adm-parent");
    assert.equal(retrain.parentAdapterId, "adm-parent");
    assert.equal(retrain.trainingWindow.schema, "adm-training-window/1");
  });

  // ── 5. Eval gate: failing report records a candidate with parentAdapterId +
  //       trainingWindow but leaves the active pointer byte-identical.
  const trainingWindow = { since: iso(T0 + 3000), until: iso(T0 + 9000) };
  const candidateFile = path.join(root, "adapter-candidate.json");
  writeJson(candidateFile, {
    adapterId: "adm-retrain-candidate-1",
    parentAdapterId: "adm-parent",
    trainingWindow,
    registryDigest: v3,
    datasetDigest: "sha256:dataset-v2",
    baseModel: "Qwen3.5-0.8B",
    eval: { schema: "adm-eval/1", score: 0.4, baselineScore: 0.9, passed: false },
  });
  ({ res, json } = cli(root, [
    "adm", "adapter", "register",
    "--root", root, "--file", candidateFile,
    "--now", iso(T0 + 4000), "--json",
  ]));
  assert.equal(res.status, 0, `adapter register (failing gate) failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true);
  assert.equal(json.gate.ok, false);
  assert.equal(json.status, "candidate");
  assert.equal(json.activated, false);
  assert.equal(json.activeAdapterId, "adm-parent");
  assert.equal(fs.readFileSync(files.pointer, "utf8"), pointerBefore, "active pointer must not move before the eval gate passes");
  const candidateRecord = readJson(files.adapter("adm-retrain-candidate-1"));
  assert.equal(candidateRecord.schema, "adm-adapter/1");
  assert.equal(candidateRecord.status, "candidate");
  assert.equal(candidateRecord.parentAdapterId, "adm-parent");
  assert.equal(candidateRecord.trainingWindow.schema, "adm-training-window/1");
  assert.equal(candidateRecord.trainingWindow.since, trainingWindow.since);
  assert.equal(candidateRecord.trainingWindow.until, trainingWindow.until);
  assert.equal(candidateRecord.registryDigest, v3);
  assert.equal(candidateRecord.eval.gate.ok, false);

  // ── 6. Eval gate passes → the active pointer moves to the new adapter; the new
  //       adapter records parentAdapterId + trainingWindow and the parent stays.
  const passFile = path.join(root, "adapter-pass.json");
  writeJson(passFile, {
    adapterId: "adm-retrain-1",
    parentAdapterId: "adm-parent",
    trainingWindow,
    registryDigest: v3,
    datasetDigest: "sha256:dataset-v2",
    baseModel: "Qwen3.5-0.8B",
    eval: { schema: "adm-eval/1", score: 0.93, baselineScore: 0.9, passed: true },
  });
  ({ res, json } = cli(root, [
    "adm", "adapter", "register",
    "--root", root, "--file", passFile,
    "--now", iso(T0 + 5000), "--json",
  ]));
  assert.equal(res.status, 0, `adapter register (passing gate) failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true);
  assert.equal(json.gate.ok, true);
  assert.equal(json.status, "active");
  assert.equal(json.activated, true);
  assert.equal(json.activeAdapterId, "adm-retrain-1");
  const pointerAfter = readJson(files.pointer);
  const pointerAfterRaw = fs.readFileSync(files.pointer, "utf8");
  assert.equal(pointerAfter.schema, "adm-active-adapter/1");
  assert.equal(pointerAfter.activeAdapterId, "adm-retrain-1");
  assert.equal(pointerAfter.previousActiveAdapterId, "adm-parent");
  const passRecord = readJson(files.adapter("adm-retrain-1"));
  assert.equal(passRecord.status, "active");
  assert.equal(passRecord.parentAdapterId, "adm-parent");
  assert.equal(passRecord.trainingWindow.schema, "adm-training-window/1");
  assert.equal(passRecord.trainingWindow.since, trainingWindow.since);
  assert.equal(passRecord.trainingWindow.until, trainingWindow.until);
  assert.equal(passRecord.registryDigest, v3);
  assert.ok(fs.existsSync(files.adapter("adm-parent")), "previous adapter record must be retained");

  // ── 7. Replay ratio outside 20–30% is refused at the CLI boundary (usage error).
  ({ res, json } = cli(root, [
    "adm", "registry", "diff",
    "--root", root, "--packs-dir", packsDir,
    "--replay-ratio", "0.5", "--json",
  ]));
  assert.equal(res.status, 2);
  assert.equal(json?.error?.code, "USAGE");
  assert.equal(fs.readFileSync(files.pointer, "utf8"), pointerAfterRaw);

  // ── 8. Patrol entry (巡检): disabled by default; enabled replays the fixed probes
  //       on registry change, throttles within minIntervalMs, and derives the retrain
  //       card on a threshold exceed — still never creating/moving the active pointer.
  const patrolRoot = tmp("adm-ev-smoke-patrol-");
  const patrolPacks = copyPacks();
  const disabled = runAdmRegistryPatrol({ root: patrolRoot, env: {}, home: patrolRoot, now: T0 });
  assert.equal(disabled.action, "disabled");
  assert.equal(fs.existsSync(path.join(patrolRoot, "adm")), false, "disabled patrol writes nothing");

  fs.mkdirSync(path.join(patrolRoot, "adm"), { recursive: true });
  writeJson(path.join(patrolRoot, "adm", "registry-patrol.json"), {
    schema: "adm-registry-patrol-policy/1",
    enabled: true,
    minIntervalMs: 60_000,
    packsDir: patrolPacks,
    dropThreshold: 0.05,
    replayRatio: 0.25,
  });
  const patrolEnv = { FACET_WORK_STORE_BACKEND: "sqlite", PLATFORM_ALLOW_SQLITE_TESTS: "1", FACET_WORK_SPACE: "s1" };
  const patrolBaseline = runAdmRegistryPatrol({ root: patrolRoot, env: patrolEnv, home: patrolRoot, now: T0 });
  assert.equal(patrolBaseline.action, "unchanged");
  assert.equal(patrolBaseline.result.baselineEstablished, true);
  assert.equal(patrolBaseline.result.smoke.probeCount, 64);
  assert.equal(patrolBaseline.result.smoke.score, 1);
  assert.equal(patrolBaseline.result.smoke.drop, 0);

  mutateGuideManifest(patrolPacks, (manifest) => {
    manifest.capabilities.push({
      id: "gamma", kind: "skill", ref: "gamma", summary: "丙",
      provides: [], triggers: ["丙需求"], cost: 100,
    });
  });
  const throttled = runAdmRegistryPatrol({ root: patrolRoot, env: patrolEnv, home: patrolRoot, now: T0 + 1000 });
  assert.equal(throttled.action, "throttled");

  mutateGuideManifest(patrolPacks, (manifest) => {
    const atom = manifest.capabilities.find((cap) => cap.id === "tide-dispatch");
    atom.triggers = [];
    atom.provides = [];
  });
  const due = runAdmRegistryPatrol({ root: patrolRoot, env: patrolEnv, home: patrolRoot, now: T0 + 120_000 });
  assert.equal(due.action, "retrain_derived");
  assert.equal(due.result.changed, true);
  assert.equal(due.result.smoke.probeCount, 64);
  assert.equal(due.result.smoke.exceeded, true);
  assert.equal(due.result.retrainCard.derived, true);
  assert.ok(
    due.result.retrainCard.dataset.replayRatio >= ADM_REPLAY_RATIO_MIN
      && due.result.retrainCard.dataset.replayRatio <= ADM_REPLAY_RATIO_MAX,
  );
  assert.equal(due.result.retrainCard.dataset.replay.stratified, true);
  assert.equal(due.result.retrainCard.klAnchor.enabled, true);
  assert.equal(due.result.retrainCard.klAnchor.reference, "rule_kernel_distribution");
  assert.equal(fs.existsSync(path.join(patrolRoot, "adm", "active-adapter.json")), false, "patrol never creates or moves the active pointer");
  withWorkStore(patrolRoot, (store) => {
    assert.equal(store.listTasks("s1").length, 1);
    const task = store.getTask(due.result.retrainCard.cardId);
    assert.ok(task, "patrol-derived retrain card must exist in the work book");
    assert.equal(task.card.input.kind, "adm.retrain");
  });
}

const scenarios = {
  "ac-adm-registry-smoke": scenarioRegistrySmoke,
};

const toRun = all ? SCENARIOS : [scenario];
for (const id of toRun) {
  try {
    scenarios[id]();
    console.log(`pass ${STORY}.${id}`);
  } catch (err) {
    console.error(`fail ${STORY}.${id}: ${err?.message || String(err)}`);
    if (err?.stack) console.error(err.stack);
    process.exit(1);
  }
}