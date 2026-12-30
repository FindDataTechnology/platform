#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// ability-decision-model 故事 us-adm-decision-dataset 场景判据
// （openspec: facet-adm-decision-dataset-evidence）。
//
// 证据对象是真实用户面与真实内核路径：隔离临时根 + sqlite work book，全部经
// 真实 `facet work declare --goal … --role …` / `facet adm dataset build --since …`
// CLI 子进程落盘与读取，不 mock CLI/存储：
//   ac-adm-decision-record    declare 后读 work_records(kind=decision)：存在一条
//                             adm-decision/1，含 state / registry.registryDigest /
//                             decision.snapshotDigest；同 task 重放幂等不重复；
//                             registryDigestOf 对 summary/triggers/roles/permissions/cost
//                             任一改动都会变化
//   ac-adm-dataset-manifest   `facet adm dataset build --since …` 产出 adm-dataset/1
//                             manifest.json + examples.jsonl（datasetDigest/counts/splits/
//                             distribution/registryDigests）；verifyCapabilitySetSnapshot
//                             不 ok 或 digest 不匹配的样本被剔除并计数；G1–G4 任一不过
//                             → 非零退出且不出包
//
// 用法：node scripts/test-adm-decision-dataset.mjs --story us-adm-decision-dataset --scenario <id> | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  capabilityAtomsFromManifest,
  registryDigestOf,
  resolveCapabilitySet,
  verifyCapabilitySetSnapshot,
} from "../packages/facet-kernel/src/capability-assembly.js";
import { validateAdmDecisionRecord, ADM_DECISION_SCHEMA } from "../packages/facet-kernel/src/adm-decision.js";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import {
  ADM_DATASET_SCHEMA,
  ADM_EXAMPLE_SCHEMA,
  evaluateAdmGates,
} from "../lib/adm-dataset.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "facet/cli/facet.js");
const STORY = "us-adm-decision-dataset";
const SCENARIOS = ["ac-adm-decision-record", "ac-adm-dataset-manifest"];
const T0 = Date.parse("2026-12-28T00:00:00.000Z");
const MIN = 60_000;
const GOAL = "来了一个新需求";
const ROLE = "planner";
const MANIFEST = {
  id: "demo-pack",
  name: "Demo Pack",
  skills: [
    { name: "alpha", description: "甲技能" },
    { name: "beta", description: "乙技能" },
  ],
  capabilities: [
    {
      id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐",
      provides: ["目标对齐"], triggers: ["新需求"], roles: [ROLE], cost: 300,
    },
    {
      id: "beta", kind: "skill", ref: "beta", summary: "乙：验收",
      provides: ["验收"], triggers: ["验收"], cost: 200,
    },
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
  console.error(`usage: node scripts/test-adm-decision-dataset.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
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

function card(id, at = T0 + MIN) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(at).toISOString() },
  };
}

function declareCard({ root, packsDir, id, goal, role = null, nowMs }) {
  const cardFile = path.join(root, `${id}.card.json`);
  fs.writeFileSync(cardFile, JSON.stringify(card(id, nowMs + MIN)));
  const args = [
    "work", "declare",
    "--root", root,
    "--card", cardFile,
    "--goal", goal,
    "--packs-dir", packsDir,
    "--now", new Date(nowMs).toISOString(),
  ];
  if (role) args.push("--role", role);
  const { res, json } = cli(root, args);
  assert.equal(res.status, 0, `work declare failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true, "work declare did not return ok:true");
  assert.ok(json?.task?.id, "work declare did not return a task");
  return json;
}

function openStore(root) {
  return createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
}

function scenarioDecisionRecord() {
  const root = tmp("adm-ev-decision-");
  const packsDir = writePacks(root);
  const declared = declareCard({
    root, packsDir, id: "adm-ev-decision-1", goal: GOAL, role: ROLE, nowMs: T0,
  });
  const taskId = declared.task.id;
  const snapshot = declared.task.card.capabilitySet;
  const expectedRegistry = registryDigestOf(catalogFromPacksDir(packsDir).atoms);

  assert.equal(snapshot.role, ROLE);
  assert.ok(snapshot.selected.some((row) => row.id === "demo-pack:alpha"));
  assert.equal(declared.capabilitySet.registryDigest, expectedRegistry.digest);
  assert.equal(declared.admDecision.schema, ADM_DECISION_SCHEMA);
  assert.equal(declared.admDecision.mode, "off");
  assert.equal(declared.admDecision.persisted, true);
  assert.equal(declared.admDecision.snapshotDigest, snapshot.digest);
  assert.equal(declared.admDecision.registryDigest, expectedRegistry.digest);

  const store = openStore(root);
  try {
    const rows = store.listRecords("decision", { taskId });
    assert.equal(rows.length, 1, "expected exactly one kind=decision row in the work book");
    const record = rows[0];
    assert.equal(record.schema, ADM_DECISION_SCHEMA);
    assert.deepEqual(validateAdmDecisionRecord(record), { ok: true, errors: [] });
    assert.equal(record.state.goal, GOAL);
    assert.equal(record.state.role, ROLE);
    assert.match(record.state.goalHash, /^sha256:[0-9a-f]{64}$/);
    assert.equal(record.registry.registryDigest, record.registry.digest);
    assert.equal(record.registry.registryDigest, expectedRegistry.digest);
    assert.equal(record.decision.snapshotDigest, record.snapshot.digest);
    assert.equal(record.decision.snapshotDigest, snapshot.digest);
    assert.deepEqual(record.decision.selectedIds, snapshot.selected.map((row) => row.id));
    assert.deepEqual(record.decision.selectedIds, ["demo-pack:alpha"]);
  } finally {
    store.close();
  }

  // Same task + same snapshot + same registry replay: idempotent, no duplicate row.
  const replay = declareCard({
    root, packsDir, id: "adm-ev-decision-1", goal: GOAL, role: ROLE, nowMs: T0 + 1000,
  });
  assert.equal(replay.admDecision.deduped, true);
  assert.equal(replay.admDecision.persisted, false);
  assert.equal(replay.admDecision.decisionId, declared.admDecision.decisionId);
  const reopened = openStore(root);
  try {
    assert.equal(reopened.listRecords("decision", { taskId }).length, 1);
  } finally {
    reopened.close();
  }

  // registryDigestOf must change when ANY of summary/triggers/roles/permissions/cost changes.
  const atoms = capabilityAtomsFromManifest(MANIFEST);
  const base = registryDigestOf(atoms).digest;
  const variants = [
    atoms.map((a, i) => (i === 0 ? { ...a, summary: `${a.summary}（改）` } : a)),
    atoms.map((a, i) => (i === 0 ? { ...a, triggers: ["新需求", "目标"] } : a)),
    atoms.map((a, i) => (i === 0 ? { ...a, roles: [ROLE, "verifier"] } : a)),
    atoms.map((a, i) => (i === 0 ? { ...a, permissions: ["git.push"] } : a)),
    atoms.map((a, i) => (i === 0 ? { ...a, cost: a.cost + 1 } : a)),
  ];
  for (const changed of variants) {
    assert.notEqual(registryDigestOf(changed).digest, base, "registry digest must change when a declared field changes");
  }
}

function scenarioDatasetManifest() {
  // A. Valid batch: --since window selects a subset; manifest + examples package.
  const root = tmp("adm-ev-dataset-");
  const packsDir = writePacks(root);
  const declaredIds = [];
  for (let i = 0; i < 5; i += 1) {
    const out = declareCard({
      root,
      packsDir,
      id: `adm-ev-ds-${i}`,
      goal: `新需求 目标${i + 1}`,
      nowMs: T0 + i * 1000,
    });
    declaredIds.push(out.task.id);
  }
  const store = openStore(root);
  try {
    for (const [i, taskId] of declaredIds.entries()) {
      store.append("evidence", { taskId, at: T0 + 10_000 + i, verdict: { outcome: i === 2 ? "fail" : "pass" } });
      store.append("ledger", { taskId, at: T0 + 10_100 + i, tokens: { in: 12, out: 3 } });
    }
  } finally {
    store.close();
  }

  const sinceMs = T0 + 500;
  const outDir = path.join(root, "pkg");
  const built = cli(root, [
    "adm", "dataset", "build",
    "--root", root,
    "--out", outDir,
    "--since", new Date(sinceMs).toISOString(),
    "--json",
  ]);
  assert.equal(built.res.status, 0, `adm dataset build failed: ${built.res.stderr || built.res.stdout}`);
  const summary = built.json;
  assert.equal(summary?.ok, true);
  assert.equal(summary.written, true);
  assert.equal(summary.counts.sampled, 4);
  assert.equal(summary.counts.included, 4);
  assert.equal(summary.counts.rejected, 0);

  const manifestFile = path.join(outDir, "manifest.json");
  const examplesFile = path.join(outDir, "examples.jsonl");
  assert.equal(fs.existsSync(manifestFile), true);
  assert.equal(fs.existsSync(examplesFile), true);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  assert.equal(manifest.schema, ADM_DATASET_SCHEMA);
  assert.equal(manifest.filters.since, sinceMs);
  assert.equal(manifest.datasetDigest, summary.datasetDigest);
  assert.match(manifest.datasetDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(manifest.examplesCount, 4);
  assert.equal(manifest.counts.included, 4);
  assert.equal(manifest.counts.rejected, 0);
  assert.equal(manifest.counts.sampled, 4);
  assert.equal(manifest.splits.counts.train + manifest.splits.counts.val + manifest.splits.counts.test, 4);
  assert.equal(manifest.distribution.verdicts.pass, 3);
  assert.equal(manifest.distribution.verdicts.fail, 1);
  const expectedRegistry = registryDigestOf(catalogFromPacksDir(packsDir).atoms);
  assert.deepEqual(manifest.registryDigests, [expectedRegistry.digest]);

  const lines = fs.readFileSync(examplesFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.equal(line.schema, ADM_EXAMPLE_SCHEMA);
    assert.ok(["train", "val", "test"].includes(line.split));
    assert.equal(line.taskId === declaredIds[0], false, "--since must exclude decisions before the window");
  }
  assert.equal(lines.some((line) => line.labels?.verdict === "fail"), true);

  // B. Rejected samples: verifyCapabilitySetSnapshot not ok OR digest mismatch are
  //    dropped and counted; with max-rejected raised a package still builds from the rest.
  const root2 = tmp("adm-ev-dataset-rej-");
  const packs2 = writePacks(root2);
  const ids2 = [];
  for (let i = 0; i < 3; i += 1) {
    const out = declareCard({
      root: root2,
      packsDir: packs2,
      id: `adm-ev-rej-${i}`,
      goal: `新需求 坏样本${i + 1}`,
      nowMs: T0 + i * 1000,
    });
    ids2.push(out.task.id);
  }
  const store2 = openStore(root2);
  try {
    for (const [i, taskId] of ids2.entries()) {
      store2.append("evidence", { taskId, at: T0 + 20_000 + i, verdict: { outcome: "pass" } });
    }
    // Task 1: snapshot verifies ok but its digest no longer matches the decision record.
    const t1 = store2.getTask(ids2[1]);
    const otherSnapshot = resolveCapabilitySet({
      goal: "派任务",
      role: null,
      catalog: catalogFromPacksDir(packs2).atoms,
      permissions: [],
      budget: {},
    });
    assert.equal(verifyCapabilitySetSnapshot(otherSnapshot).ok, true);
    assert.notEqual(otherSnapshot.digest, t1.card.capabilitySet.digest);
    store2.putTask({ ...t1, card: { ...t1.card, capabilitySet: otherSnapshot } });
    // Task 2: tamper snapshot contents so verifyCapabilitySetSnapshot returns not ok.
    const t2 = store2.getTask(ids2[2]);
    const tampered = JSON.parse(JSON.stringify(t2.card.capabilitySet));
    tampered.selected[0].summary = `${tampered.selected[0].summary}（篡改）`;
    assert.equal(verifyCapabilitySetSnapshot(tampered).ok, false);
    store2.putTask({ ...t2, card: { ...t2.card, capabilitySet: tampered } });
  } finally {
    store2.close();
  }

  const out2 = path.join(root2, "pkg-kept");
  const built2 = cli(root2, [
    "adm", "dataset", "build",
    "--root", root2,
    "--out", out2,
    "--max-rejected", "1",
    "--json",
  ]);
  assert.equal(built2.res.status, 0, `adm dataset build (max-rejected 1) failed: ${built2.res.stderr || built2.res.stdout}`);
  assert.equal(built2.json.counts.sampled, 3);
  assert.equal(built2.json.counts.included, 1);
  assert.equal(built2.json.counts.rejected, 2);
  assert.equal(built2.json.rejectedReasons.snapshot_invalid, 1);
  assert.equal(built2.json.rejectedReasons.snapshot_digest_mismatch, 1);
  const manifest2 = JSON.parse(fs.readFileSync(path.join(out2, "manifest.json"), "utf8"));
  assert.equal(manifest2.counts.rejected, 2);
  assert.equal(manifest2.counts.included, 1);
  assert.equal(manifest2.distribution.rejectedReasons.snapshot_invalid, 1);
  assert.equal(manifest2.distribution.rejectedReasons.snapshot_digest_mismatch, 1);
  const lines2 = fs.readFileSync(path.join(out2, "examples.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines2.length, 1);
  assert.equal(lines2[0].taskId, ids2[0]);

  // C. Gate failures: non-zero exit and NO package written.
  // G1 (snapshot integrity): default max-rejected 0.05 rejects 2/3 samples → fail.
  const outG1 = path.join(root2, "pkg-g1");
  const g1 = cli(root2, ["adm", "dataset", "build", "--root", root2, "--out", outG1, "--json"]);
  assert.equal(g1.res.status, 1);
  assert.equal(g1.json?.error?.code, "ADM_DATASET_GATE_FAILED");
  assert.equal(g1.json.error.details.gates.find((g) => g.id === "G1").ok, false);
  assert.equal(fs.existsSync(outG1), false);

  // G2 (label coverage): a declared card with no settlement evidence → 0% labeled.
  const root3 = tmp("adm-ev-dataset-g2-");
  const packs3 = writePacks(root3);
  declareCard({ root: root3, packsDir: packs3, id: "adm-ev-g2-1", goal: "新需求 无标签", nowMs: T0 });
  const outG2 = path.join(root3, "pkg");
  const g2 = cli(root3, ["adm", "dataset", "build", "--root", root3, "--out", outG2, "--json"]);
  assert.equal(g2.res.status, 1);
  assert.equal(g2.json?.error?.code, "ADM_DATASET_GATE_FAILED");
  assert.equal(g2.json.error.details.gates.find((g) => g.id === "G2").ok, false);
  assert.equal(fs.existsSync(outG2), false);

  // G3 (ambiguity): conflicting pass/fail evidence for the same task.
  const root4 = tmp("adm-ev-dataset-g3-");
  const packs4 = writePacks(root4);
  const declared4 = declareCard({ root: root4, packsDir: packs4, id: "adm-ev-g3-1", goal: "新需求 冲突", nowMs: T0 });
  const store4 = openStore(root4);
  try {
    store4.append("evidence", { taskId: declared4.task.id, at: T0 + 30_000, verdict: { outcome: "pass" } });
    store4.append("evidence", { taskId: declared4.task.id, at: T0 + 30_001, verdict: { outcome: "fail" } });
  } finally {
    store4.close();
  }
  const outG3 = path.join(root4, "pkg");
  const g3 = cli(root4, ["adm", "dataset", "build", "--root", root4, "--out", outG3, "--json"]);
  assert.equal(g3.res.status, 1);
  assert.equal(g3.json?.error?.code, "ADM_DATASET_GATE_FAILED");
  assert.equal(g3.json.error.details.gates.find((g) => g.id === "G3").ok, false);
  assert.equal(fs.existsSync(outG3), false);

  // G4 (split leakage): the gate rejects the same goalHash spanning splits.
  const g4 = evaluateAdmGates({
    sampled: 2,
    rejected: [],
    examples: [
      { state: { goalHash: "sha256:same-goal" }, split: "train", labels: { labeled: true, ambiguous: false } },
      { state: { goalHash: "sha256:same-goal" }, split: "val", labels: { labeled: true, ambiguous: false } },
    ],
  });
  assert.equal(g4.gates.find((g) => g.id === "G4").ok, false);
  assert.equal(g4.ok, false);
}

const scenarios = {
  "ac-adm-decision-record": scenarioDecisionRecord,
  "ac-adm-dataset-manifest": scenarioDatasetManifest,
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