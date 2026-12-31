#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// ability-decision-model 故事 us-adm-adapter-registry 场景判据
// （openspec: facet-adm-adapter-registry-evidence）。
//
// 证据对象是真实用户面：隔离临时根 + 真实 packs 目录，全部经
// `node facet/cli/facet.js adm adapter register|promote|rollback` CLI 子进程
// 落盘与读取，不 mock CLI/存储：
//   ac-adm-adapter-promote
//     · 已过 eval gate 的候选适配器记录带 baseModel / datasetDigest /
//       registryDigest / eval report，初始状态 candidate；
//     · promote --stage shadow|canary|active 严格按 candidate→shadow→canary→active
//       逐级迁移并写 append-only 审计；只有 active 推进 active 指针；
//     · 跳过阶段 / 未过 gate 的适配器被拒绝且不改记录、指针与审计；
//     · registryDigest 不在训练覆盖内的适配器禁止 promote 到 active
//       （ADM_ADAPTER_REGISTRY_UNCOVERED，状态与指针不动、不写迁移审计）；
//     · rollback 后 active 指针指回旧适配器，新旧适配器记录均保留，并写 rollback 审计。
//
// 用法：node scripts/test-adm-adapter-registry.mjs --story us-adm-adapter-registry --scenario <id> | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import { registryDigestOf } from "../packages/facet-kernel/src/capability-assembly.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "facet/cli/facet.js");
const STORY = "us-adm-adapter-registry";
const SCENARIOS = ["ac-adm-adapter-promote"];
const T0 = Date.parse("2026-12-28T00:00:00.000Z");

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
  console.error(`usage: node scripts/test-adm-adapter-registry.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
  process.exit(2);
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

const manifestOf = ({ alphaTriggers = ["甲需求"], betaTriggers = ["乙需求"] } = {}) => ({
  id: "demo-pack",
  name: "Demo Pack",
  skills: [
    { name: "alpha", description: "甲技能" },
    { name: "beta", description: "乙技能" },
  ],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["甲产出"], triggers: alphaTriggers, cost: 300 },
    { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["乙产出"], triggers: betaTriggers, cost: 200 },
  ],
});

function writePacks(dir, opts = {}) {
  const packDir = path.join(dir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "beta"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(manifestOf(opts), null, 2));
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "---\nname: alpha\n---\n甲技能正文\n");
  fs.writeFileSync(path.join(packDir, "skills", "beta", "SKILL.md"), "---\nname: beta\n---\n乙技能正文\n");
  return dir;
}

function registryDigestOfPacks(packsDir) {
  return registryDigestOf(catalogFromPacksDir(packsDir).atoms).digest;
}

const stateFiles = (root) => ({
  pointer: path.join(root, "adm", "active-adapter.json"),
  audit: path.join(root, "adm", "adapter-audit.jsonl"),
  record: (adapterId) => path.join(root, "adm", "adapters", `${adapterId}.json`),
});

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function readAudit(root) {
  const file = stateFiles(root).audit;
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function candidateSpec(adapterId, registryDigest, overrides = {}) {
  return {
    adapterId,
    deferActivation: true,
    parentAdapterId: "adm-parent",
    trainingWindow: { since: new Date(T0).toISOString(), until: new Date(T0 + 3600_000).toISOString() },
    registryDigest,
    datasetDigest: "sha256:cli-dataset",
    baseModel: "Qwen3.5-0.8B",
    eval: { schema: "adm-eval/1", score: 0.93, baselineScore: 0.9, passed: true },
    ...overrides,
  };
}

function registerAdapter({ root, name, spec, at }) {
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(spec, null, 2));
  const { res, json } = cli(root, [
    "adm", "adapter", "register",
    "--root", root,
    "--file", file,
    "--now", new Date(at).toISOString(),
    "--json",
  ]);
  assert.equal(res.status, 0, `adapter register ${name} failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true, `adapter register ${name} did not return ok:true`);
  return json;
}

function promoteAdapterCli({ root, packsDir, adapterId, stage, at, by = null, expectOk = true }) {
  const args = [
    "adm", "adapter", "promote",
    "--root", root,
    "--id", adapterId,
    "--stage", stage,
    "--packs-dir", packsDir,
    "--now", new Date(at).toISOString(),
    "--json",
  ];
  if (by) args.splice(args.indexOf("--now"), 0, "--by", by);
  const { res, json } = cli(root, args);
  if (expectOk) {
    assert.equal(res.status, 0, `adapter promote ${adapterId} → ${stage} failed: ${res.stderr || res.stdout}`);
    assert.equal(json?.ok, true, `adapter promote ${adapterId} → ${stage} did not return ok:true`);
  } else {
    assert.equal(res.status, 1, `adapter promote ${adapterId} → ${stage} should fail: ${res.stdout}`);
  }
  return { res, json };
}

function scenarioAdapterPromote() {
  const root = tmp("adm-ev-adapter-");
  const packsDir = writePacks(tmp("adm-ev-adapter-packs-"));
  const files = stateFiles(root);
  const v1 = registryDigestOfPacks(packsDir);

  // Gate-failed candidates stay candidate and can never be promoted.
  const failedReg = registerAdapter({
    root,
    name: "failed",
    spec: candidateSpec("adm-failed", v1, {
      eval: { schema: "adm-eval/1", score: 0.4, baselineScore: 0.9, passed: false },
    }),
    at: T0,
  });
  assert.equal(failedReg.status, "candidate");
  assert.equal(failedReg.gate.ok, false);
  const failedPromote = promoteAdapterCli({
    root, packsDir, adapterId: "adm-failed", stage: "shadow", at: T0 + 1000, expectOk: false,
  });
  assert.equal(failedPromote.json?.error?.code, "ADM_ADAPTER_GATE_REQUIRED");
  assert.equal(readJson(files.record("adm-failed")).status, "candidate");
  assert.equal(fs.existsSync(files.pointer), false);

  // Gate-passed candidate record carries baseModel / datasetDigest /
  // registryDigest / eval report and starts at candidate (no pointer move).
  const candReg = registerAdapter({
    root,
    name: "cand",
    spec: candidateSpec("adm-cand", v1),
    at: T0 + 2000,
  });
  assert.equal(candReg.status, "candidate");
  assert.equal(candReg.activated, false);
  assert.equal(candReg.gate.ok, true);
  assert.equal(candReg.activeAdapterId, null);
  assert.equal(fs.existsSync(files.pointer), false);
  const candRecord = readJson(files.record("adm-cand"));
  assert.equal(candRecord.schema, "adm-adapter/1");
  assert.equal(candRecord.status, "candidate");
  assert.equal(candRecord.baseModel, "Qwen3.5-0.8B");
  assert.equal(candRecord.datasetDigest, "sha256:cli-dataset");
  assert.equal(candRecord.registryDigest, v1);
  assert.equal(candRecord.eval.report.schema, "adm-eval/1");
  assert.equal(candRecord.eval.report.score, 0.93);
  assert.equal(candRecord.eval.gate.ok, true);

  // Skipping a stage is refused and leaves record/pointer/audit untouched.
  const skip = promoteAdapterCli({
    root, packsDir, adapterId: "adm-cand", stage: "canary", at: T0 + 3000, expectOk: false,
  });
  assert.equal(skip.json?.error?.code, "ADM_ADAPTER_STAGE_TRANSITION_INVALID");
  assert.equal(readJson(files.record("adm-cand")).status, "candidate");
  assert.equal(fs.existsSync(files.pointer), false);

  // Stage progression: candidate → shadow → canary → active, audit per step,
  // active pointer moves only on the active transition.
  const auditBeforePromote = readAudit(root).length;
  const stages = ["shadow", "canary", "active"];
  for (const [i, stage] of stages.entries()) {
    const { json } = promoteAdapterCli({
      root, packsDir, adapterId: "adm-cand", stage, at: T0 + 4000 + i * 1000, by: "operator-1",
    });
    assert.equal(json.fromStage, stages[i - 1] ?? "candidate");
    assert.equal(json.toStage, stage);
    assert.equal(json.transitioned, true);
    assert.equal(json.adapter.status, stage);
    assert.equal(readJson(files.record("adm-cand")).status, stage);
    assert.equal(json.activated, stage === "active");
    if (stage !== "active") {
      assert.equal(fs.existsSync(files.pointer), false, "active pointer must not move before active");
      assert.equal(json.activeAdapterId, null);
    } else {
      assert.equal(json.activeAdapterId, "adm-cand");
      const pointer = readJson(files.pointer);
      assert.equal(pointer.schema, "adm-active-adapter/1");
      assert.equal(pointer.activeAdapterId, "adm-cand");
      assert.equal(pointer.previousActiveAdapterId, null);
    }
  }
  const auditAfterStages = readAudit(root);
  assert.equal(auditAfterStages.length, auditBeforePromote + 3, "each transition appends exactly one audit line");
  const promoteEntries = auditAfterStages.filter((e) => e.action === "promote" && e.adapterId === "adm-cand");
  assert.deepEqual(promoteEntries.map((e) => [e.fromStage, e.toStage]), [
    ["candidate", "shadow"],
    ["shadow", "canary"],
    ["canary", "active"],
  ]);
  assert.ok(promoteEntries.every((e) => e.operator === "operator-1"));
  assert.equal(promoteEntries[0].activeAdapterIdAfter, null);
  assert.equal(promoteEntries[1].activeAdapterIdAfter, null);
  assert.equal(promoteEntries[2].activeAdapterIdAfter, "adm-cand");
  assert.ok(promoteEntries.every((e) => e.registryDigest === v1));

  // Re-promoting to the same stage is an idempotent no-op (no extra audit line).
  const auditCountBeforeNoop = readAudit(root).length;
  const noop = promoteAdapterCli({
    root, packsDir, adapterId: "adm-cand", stage: "active", at: T0 + 8000,
  });
  assert.equal(noop.json.unchanged, true);
  assert.equal(readAudit(root).length, auditCountBeforeNoop);

  // Registry coverage + rollback flow.
  const root2 = tmp("adm-ev-adapter-rollback-");
  const packsDir2 = writePacks(tmp("adm-ev-adapter-packs-rollback-"));
  const files2 = stateFiles(root2);
  const oldRegistry = registryDigestOfPacks(packsDir2);

  // Old adapter is active (root baseline, gate passed, no deferral).
  const oldReg = registerAdapter({
    root: root2,
    name: "old",
    spec: candidateSpec("adm-old", oldRegistry, {
      deferActivation: false,
      rootBaseline: true,
      parentAdapterId: null,
    }),
    at: T0,
  });
  assert.equal(oldReg.status, "active");
  assert.equal(oldReg.activeAdapterId, "adm-old");
  assert.equal(readJson(files2.pointer).activeAdapterId, "adm-old");
  assert.ok(fs.existsSync(files2.record("adm-old")));

  // Packs registry changes → current registryDigest is now v2, old adapter
  // was trained on v1.
  writePacks(packsDir2, { alphaTriggers: [] });
  const newRegistry = registryDigestOfPacks(packsDir2);
  assert.notEqual(newRegistry, oldRegistry);

  // A candidate trained on v1 cannot be promoted to active while the current
  // registry is v2: it can still go shadow→canary, refused at active.
  registerAdapter({
    root: root2,
    name: "stale",
    spec: candidateSpec("adm-stale", oldRegistry, { parentAdapterId: "adm-old" }),
    at: T0 + 1000,
  });
  for (const [i, stage] of ["shadow", "canary"].entries()) {
    const { json } = promoteAdapterCli({
      root: root2, packsDir: packsDir2, adapterId: "adm-stale", stage, at: T0 + 2000 + i * 1000, by: "operator-1",
    });
    assert.equal(json.adapter.status, stage);
  }
  assert.equal(readJson(files2.pointer).activeAdapterId, "adm-old");
  const auditBeforeBlocked = readAudit(root2).length;
  const blocked = promoteAdapterCli({
    root: root2, packsDir: packsDir2, adapterId: "adm-stale", stage: "active", at: T0 + 5000, by: "operator-1", expectOk: false,
  });
  const blockedErr = blocked.json?.error;
  assert.equal(blockedErr?.code, "ADM_ADAPTER_REGISTRY_UNCOVERED");
  assert.equal(blockedErr.details.adapterRegistryDigest, oldRegistry);
  assert.deepEqual(blockedErr.details.currentRegistryDigests, [newRegistry]);
  assert.equal(readJson(files2.record("adm-stale")).status, "canary");
  assert.equal(readJson(files2.pointer).activeAdapterId, "adm-old");
  assert.equal(readAudit(root2).length, auditBeforeBlocked, "blocked promote writes no transition audit");

  // A candidate whose training coverage includes the current registryDigest
  // may traverse all stages to active; old adapter record is retained.
  registerAdapter({
    root: root2,
    name: "next",
    spec: candidateSpec("adm-next", oldRegistry, {
      parentAdapterId: "adm-old",
      coveredRegistryDigests: [newRegistry],
    }),
    at: T0 + 6000,
  });
  for (const [i, stage] of ["shadow", "canary", "active"].entries()) {
    const { json } = promoteAdapterCli({
      root: root2, packsDir: packsDir2, adapterId: "adm-next", stage, at: T0 + 7000 + i * 1000, by: "operator-2",
    });
    assert.equal(json.adapter.status, stage);
    if (stage === "active") {
      assert.equal(json.activated, true);
      assert.equal(json.activeAdapterId, "adm-next");
      assert.equal(json.previousActiveAdapterId, "adm-old");
    }
  }
  assert.equal(readJson(files2.pointer).activeAdapterId, "adm-next");
  assert.equal(readJson(files2.pointer).previousActiveAdapterId, "adm-old");
  assert.ok(fs.existsSync(files2.record("adm-old")), "previous adapter record must be retained");

  // Rollback points the active pointer back to the old adapter; both records
  // remain on disk and a rollback audit line is appended.
  const rollback = cli(root2, [
    "adm", "adapter", "rollback",
    "--root", root2,
    "--by", "operator-2",
    "--now", new Date(T0 + 12_000).toISOString(),
    "--json",
  ]);
  assert.equal(rollback.res.status, 0, `adapter rollback failed: ${rollback.res.stderr || rollback.res.stdout}`);
  const rb = rollback.json;
  assert.equal(rb?.ok, true);
  assert.equal(rb.rolledBackAdapterId, "adm-next");
  assert.equal(rb.restoredAdapterId, "adm-old");
  assert.equal(rb.activeAdapterId, "adm-old");
  const pointerAfter = readJson(files2.pointer);
  assert.equal(pointerAfter.activeAdapterId, "adm-old");
  assert.equal(pointerAfter.previousActiveAdapterId, "adm-next");
  assert.equal(pointerAfter.rolledBackFromAdapterId, "adm-next");
  assert.ok(fs.existsSync(files2.record("adm-old")));
  assert.ok(fs.existsSync(files2.record("adm-next")));

  const oldRecord = readJson(files2.record("adm-old"));
  const nextRecord = readJson(files2.record("adm-next"));
  assert.equal(oldRecord.status, "active");
  assert.equal(oldRecord.eval.gate.ok, true);
  assert.equal(oldRecord.baseModel, "Qwen3.5-0.8B");
  assert.equal(oldRecord.datasetDigest, "sha256:cli-dataset");
  assert.equal(oldRecord.registryDigest, oldRegistry);
  assert.equal(nextRecord.status, "rolled_back");
  assert.equal(nextRecord.eval.gate.ok, true);
  assert.equal(nextRecord.baseModel, "Qwen3.5-0.8B");
  assert.equal(nextRecord.datasetDigest, "sha256:cli-dataset");
  assert.equal(nextRecord.registryDigest, oldRegistry);

  const audit = readAudit(root2);
  const rollbackEntry = audit[audit.length - 1];
  assert.equal(rollbackEntry.schema, "adm-adapter-audit/1");
  assert.equal(rollbackEntry.action, "rollback");
  assert.equal(rollbackEntry.adapterId, "adm-next");
  assert.equal(rollbackEntry.restoredAdapterId, "adm-old");
  assert.equal(rollbackEntry.activeAdapterIdBefore, "adm-next");
  assert.equal(rollbackEntry.activeAdapterIdAfter, "adm-old");
  assert.equal(rollbackEntry.operator, "operator-2");
}

const scenarios = {
  "ac-adm-adapter-promote": scenarioAdapterPromote,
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