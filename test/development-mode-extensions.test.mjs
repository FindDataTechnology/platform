import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { loadDevModeSnapshot, listDevModes } from "../lib/development-modes.js";
import { buildSprintPlan, buildPacketPrompt } from "../lib/facet-sprint.js";
import { normalizeBindings, resolveAbilityBinding, bindingPromptLines, buildPackInventory } from "../lib/development-bindings.js";
import {
  startExperiment,
  loadExperiments,
  evaluateExperiment,
  assignExperimentVariant,
  emptyExperimentsState,
  saveExperiments,
} from "../lib/development-mode-experiments.js";
import {
  recordStageOverride,
  normalizeStageOverrideRequest,
} from "../lib/development-stage-overrides.js";
import { deriveStageProgress, deriveStageResponsibility } from "../lib/development-gates.js";
import { methodPromptLines } from "../lib/development-methods.js";
import {
  readRegistry,
  resolveInstallPlan,
  templateExists,
  satisfiesVersion,
  sha256Hex,
} from "../lib/development-mode-market.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";
import { registerSprintRoutes, readSprintSnapshot } from "../facet/sprint-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function callMode(argv, deps = {}) {
  const out = [];
  const errs = [];
  const code = await modeMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line), ...deps });
  return { code, out: out.map((line) => JSON.parse(line)), errs: errs.map((line) => JSON.parse(line)) };
}

async function callSprint(argv) {
  const out = [];
  const errs = [];
  const code = await sprintMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) });
  return { code, out: out.map((line) => JSON.parse(line)), errs: errs.map((line) => JSON.parse(line)) };
}

test("ability bindings validate packs/skills, resolve availability, and flow into packet prompts", () => {
  const errors = [];
  const bindings = normalizeBindings({
    abilities: { packs: ["knowledge"], skills: ["knowledge-admin", "missing-skill"], note: "先查知库" },
  }, { errors });
  assert.deepEqual(errors, []);
  assert.deepEqual(bindings.abilities.packs, ["knowledge"]);
  assert.deepEqual(bindings.abilities.skills, ["knowledge-admin", "missing-skill"]);

  const invalidErrors = [];
  normalizeBindings({ abilities: { packs: ["../escape"], skills: [] } }, { errors: invalidErrors });
  assert.ok(invalidErrors.some((e) => e.includes("abilities.packs[0]")));
  const emptyErrors = [];
  normalizeBindings({ abilities: {} }, { errors: emptyErrors });
  assert.ok(emptyErrors.some((e) => e.includes("must declare non-empty packs or skills")));

  const resolved = resolveAbilityBinding(bindings, { repoRoot: REPO_ROOT });
  assert.deepEqual(resolved.availablePacks, ["knowledge"]);
  assert.deepEqual(resolved.missingPacks, []);
  assert.deepEqual(resolved.availableSkills, ["knowledge-admin"]);
  assert.deepEqual(resolved.missingSkills, ["missing-skill"]);
  // Skills-only declarations resolve against the repository pack inventory (no owning pack required).
  const skillsOnly = normalizeBindings({ abilities: { skills: ["tide-flow", "knowledge-admin", "missing-skill"] } }, { errors: [] });
  const resolvedSkillsOnly = resolveAbilityBinding(skillsOnly, { repoRoot: REPO_ROOT });
  assert.deepEqual(resolvedSkillsOnly.availableSkills, ["tide-flow", "knowledge-admin"]);
  assert.deepEqual(resolvedSkillsOnly.missingSkills, ["missing-skill"]);
  const withInventory = resolveAbilityBinding(skillsOnly, { inventory: buildPackInventory(REPO_ROOT) });
  assert.deepEqual(withInventory.availableSkills, ["tide-flow", "knowledge-admin"]);
  assert.deepEqual(withInventory.missingSkills, ["missing-skill"]);

  const prompt = bindingPromptLines(bindings).join("\n");
  assert.match(prompt, /Facet 能力装配绑定：packs=knowledge；skills=knowledge-admin、missing-skill；先查知库/);
  assert.match(prompt, /不得假装可用/);

  // End-to-end packet snapshot + prompt through buildSprintPlan.
  const tmp = tmpDir("facet-ability-");
  try {
    const modesDir = path.join(tmp, "modes");
    fs.cpSync(path.join(REPO_ROOT, "modes", "fast-sprint"), path.join(modesDir, "ability-demo"), { recursive: true });
    const manifestFile = path.join(modesDir, "ability-demo", "mode.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    manifest.id = "ability-demo";
    manifest.method.bindings = {
      ...(manifest.method.bindings ?? {}),
      abilities: { packs: ["knowledge"], skills: ["knowledge-admin", "nope"], note: "能力装配测试" },
    };
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
    const snapshot = loadDevModeSnapshot("ability-demo", { repoRoot: REPO_ROOT, dir: modesDir });
    const sprint = buildSprintPlan({
      repoRoot: REPO_ROOT,
      sprintId: "sprint-ability-1",
      baseSha: "abcdef1234567890",
      limit: 1,
      capacity: 1,
      modeSnapshot: snapshot,
      candidates: [{
        id: "story:ability-1",
        title: "能力装配测试任务",
        metadata: { blueprint: "bp-ability", source: "blueprint_story" },
        evidence: [],
        scope: [],
        acceptance: [],
      }],
    });
    assert.equal(sprint.packets.length, 1);
    const packet = sprint.packets[0];
    assert.deepEqual(packet.abilityBinding.packs, ["knowledge"]);
    assert.deepEqual(packet.abilityBinding.availablePacks, ["knowledge"]);
    assert.deepEqual(packet.abilityBinding.missingSkills, ["nope"]);
    const packetPrompt = buildPacketPrompt(packet, { sprint, modeSnapshot: snapshot });
    assert.match(packetPrompt, /Facet 能力装配绑定：packs=knowledge；skills=knowledge-admin、nope/);
    assert.match(packetPrompt, /能力装配缺失提示（计划期检查）：skills=nope/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("cross-sprint mode experiments assign deterministically, isolate stats, enforce guardrails and fall back", async () => {
  const state = emptyExperimentsState();
  const { experiment } = startExperiment({
    id: "exp-guardrail",
    modes: [{ mode: "bdd", weight: 1 }, { mode: "tdd", weight: 1 }],
    goal: "compare bdd vs tdd",
    minSamples: 1,
    fallbackMode: "fast-sprint",
    guardrail: { minCompletionRate: 0.5, maxAttentionRate: 0.2, maxRetryRate: 0.8 },
  }, state);
  assert.equal(state.activeExperimentId, "exp-guardrail");
  const first = assignExperimentVariant(experiment, "sprint-1");
  const again = assignExperimentVariant(experiment, "sprint-1");
  assert.equal(again.reused, true);
  assert.equal(again.mode, first.mode);
  assert.ok(["bdd", "tdd"].includes(first.mode));
  // Find one sprint assigned to bdd and one to tdd deterministically.
  let bddSid = null;
  let tddSid = null;
  for (let i = 0; i < 200 && (!bddSid || !tddSid); i += 1) {
    const sid = `sprint-probe-${i}`;
    const a = assignExperimentVariant(experiment, sid);
    if (a.assignedVariant === "bdd" && !bddSid) bddSid = sid;
    if (a.assignedVariant === "tdd" && !tddSid) tddSid = sid;
  }
  assert.ok(bddSid && tddSid, "deterministic assignment must reach both variants");

  // No guardrail before enough samples.
  const expSmall = startExperiment({
    id: "exp-small",
    modes: [{ mode: "bdd", weight: 1 }, { mode: "tdd", weight: 1 }],
    minSamples: 3,
    fallbackMode: "fast-sprint",
    guardrail: { minCompletionRate: 0.5, maxAttentionRate: 0.2 },
  }, emptyExperimentsState()).experiment;
  assert.equal(evaluateExperiment(expSmall, []).variants[0].guardrail.breached, false);

  // One failed sprint breaches bdd's guardrail; next bdd assignment falls back.
  const records = [{
    sprintId: bddSid,
    mode: "bdd",
    modeExperiment: { experimentId: experiment.id, variant: "bdd", assignedVariant: "bdd" },
    packets: [{ status: "failed", attempts: 1 }],
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:01.000Z",
  }, {
    sprintId: tddSid,
    mode: "tdd",
    modeExperiment: { experimentId: experiment.id, variant: "tdd", assignedVariant: "tdd" },
    packets: [{ status: "integrated", attempts: 1 }],
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:01.000Z",
  }];
  const evaluation = evaluateExperiment(experiment, records);
  const bddEval = evaluation.variants.find((v) => v.mode === "bdd");
  assert.equal(bddEval.guardrail.breached, true);
  assert.equal(bddEval.metrics.completionRate, 0);
  assert.equal(bddEval.metrics.attentionRate, 1);
  const tddEval = evaluation.variants.find((v) => v.mode === "tdd");
  assert.equal(tddEval.guardrail.breached, false);
  assert.equal(tddEval.metrics.completionRate, 1);
  assert.equal(evaluation.verdict.kind, "guardrail_breached");
  assert.equal(evaluation.verdict.decision, null);

  // Verdict: sample gap -> collecting; better metrics -> prefer; tie -> inconclusive.
  const expCollect = startExperiment({
    id: "exp-verdict",
    modes: [{ mode: "bdd", weight: 1 }, { mode: "tdd", weight: 1 }],
    minSamples: 2,
    guardrail: { minCompletionRate: 0, maxAttentionRate: 1, maxRetryRate: 1 },
  }, emptyExperimentsState()).experiment;
  const collectEval = evaluateExperiment(expCollect, [{
    sprintId: "v-1",
    mode: "bdd",
    modeExperiment: { experimentId: "exp-verdict", variant: "bdd", assignedVariant: "bdd" },
    packets: [{ status: "integrated", attempts: 1 }],
  }]);
  assert.equal(collectEval.verdict.kind, "collecting");
  assert.equal(collectEval.verdict.samples.find((x) => x.mode === "bdd").remaining, 1);
  assert.equal(collectEval.verdict.samples.find((x) => x.mode === "tdd").remaining, 2);

  const expPrefer = startExperiment({
    id: "exp-prefer",
    modes: [{ mode: "bdd", weight: 1 }, { mode: "tdd", weight: 1 }],
    minSamples: 1,
    fallbackMode: "fast-sprint",
    guardrail: { minCompletionRate: 0, maxAttentionRate: 1, maxRetryRate: 1 },
  }, emptyExperimentsState()).experiment;
  expPrefer.assignments["p-1"] = { mode: "bdd", assignedVariant: "bdd", at: "2026-12-29T00:00:00.000Z" };
  expPrefer.assignments["p-2"] = { mode: "tdd", assignedVariant: "tdd", at: "2026-12-29T00:00:01.000Z" };
  const preferEval = evaluateExperiment(expPrefer, [{
    sprintId: "p-1",
    mode: "bdd",
    modeExperiment: { experimentId: "exp-prefer", variant: "bdd", assignedVariant: "bdd" },
    packets: [{ status: "integrated", attempts: 1 }],
  }, {
    sprintId: "p-2",
    mode: "tdd",
    modeExperiment: { experimentId: "exp-prefer", variant: "tdd", assignedVariant: "tdd" },
    packets: [{ status: "integrated", attempts: 2 }],
  }]);
  assert.equal(preferEval.verdict.kind, "prefer");
  assert.equal(preferEval.verdict.decision, "bdd");
  assert.equal(preferEval.verdict.winner, "bdd");
  assert.equal(preferEval.verdict.nextAction, "apply");

  // A fresh experiment state with one observed bdd failure.
  const state2 = emptyExperimentsState();
  const exp2 = startExperiment({
    id: "exp-fallback",
    modes: [{ mode: "bdd", weight: 1 }, { mode: "tdd", weight: 1 }],
    minSamples: 1,
    fallbackMode: "fast-sprint",
    guardrail: { minCompletionRate: 0.5, maxAttentionRate: 0.2 },
  }, state2).experiment;
  exp2.assignments["seed-bdd"] = { mode: "bdd", assignedVariant: "bdd", at: "2026-12-29T00:00:00.000Z" };
  const seedRecord = {
    sprintId: "seed-bdd",
    mode: "bdd",
    modeExperiment: { experimentId: "exp-fallback", variant: "bdd", assignedVariant: "bdd" },
    packets: [{ status: "failed", attempts: 1 }],
  };
  let fallback = null;
  for (let i = 0; i < 200 && !fallback; i += 1) {
    const a = assignExperimentVariant(exp2, `sprint-fb-${i}`, { records: [seedRecord] });
    if (a.assignedVariant === "bdd" && a.mode === "fast-sprint" && a.fallbackFrom === "bdd") fallback = a;
  }
  assert.ok(fallback, "bdd assignments must auto-fallback to fast-sprint after guardrail breach");
  assert.ok(fallback.guardrailReasons.some((r) => r.includes("completionRate")));

  // CLI lifecycle: start -> status (isolated metrics) -> stop.
  const tmp = tmpDir("facet-exp-cli-");
  try {
    const expFile = path.join(tmp, "mode-experiments.json");
    const sprintDir = path.join(tmp, "sprints");
    fs.mkdirSync(sprintDir, { recursive: true });
    fs.writeFileSync(path.join(sprintDir, "sprint-cli-1.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "sprint-cli-1",
      mode: "bdd",
      modeExperiment: { experimentId: "exp-cli", variant: "bdd", assignedVariant: "bdd" },
      packets: [{ status: "integrated", attempts: 1 }],
    }));
    fs.writeFileSync(path.join(sprintDir, "sprint-cli-2.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "sprint-cli-2",
      mode: "tdd",
      modeExperiment: { experimentId: "exp-cli", variant: "tdd", assignedVariant: "tdd" },
      packets: [{ status: "integrated", attempts: 2 }],
    }));
    const activeFile = path.join(tmp, "dev-mode");
    const started = await callMode(["experiment", "start", "exp-cli", "--modes", "bdd,tdd", "--min-samples", "1", "--guardrail-max-retry-rate", "1", "--experiments-file", expFile, "--activate", "--file", activeFile, "--repo", REPO_ROOT]);
    assert.equal(started.code, 0, JSON.stringify(started));
    assert.equal(started.out[0].experiment.experimentId, "exp-cli");
    assert.equal(started.out[0].activated, true);
    assert.equal(started.out[0].active, "auto");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "auto");
    const status = await callMode(["experiment", "status", "--experiments-file", expFile, "--sprint-dir", sprintDir]);
    assert.equal(status.code, 0, JSON.stringify(status));
    const exp = status.out[0].experiments.find((e) => e.experimentId === "exp-cli");
    assert.equal(exp.variants.find((v) => v.mode === "bdd").metrics.completed, 1);
    assert.equal(exp.variants.find((v) => v.mode === "tdd").metrics.completed, 1);
    assert.equal(exp.verdict.kind, "prefer");
    assert.equal(exp.verdict.decision, "bdd");
    assert.equal(exp.recentAssignments.length, 0);
    const planned = await callSprint([
      "plan", "--repo", REPO_ROOT, "--mode", "auto", "--id", "sprint-exp-plan-1",
      "--no-blueprints", "--no-changes", "--dir", path.join(tmp, "sprints-plan"),
      "--experiments-file", expFile,
    ]);
    assert.equal(planned.code, 0, JSON.stringify(planned));
    assert.equal(planned.out[0].saved, true);
    assert.equal(planned.out[0].modeExperiment.experimentId, "exp-cli");
    assert.ok(["bdd", "tdd"].includes(planned.out[0].modeExperiment.variant));
    assert.equal(planned.out[0].mode, planned.out[0].modeExperiment.variant);
    assert.ok(loadExperiments(expFile).experiments["exp-cli"].assignments["sprint-exp-plan-1"]);
    const reportFile = path.join(tmp, "experiment-report.json");
    const reported = await callMode(["experiment", "report", "exp-cli", "--out", reportFile, "--sprint-dir", sprintDir, "--experiments-file", expFile]);
    assert.equal(reported.code, 0, JSON.stringify(reported));
    const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
    assert.equal(report.schema, "tide-mode-experiment-report/1");
    assert.equal(report.verdict.kind, "prefer");
    assert.equal(report.verdict.decision, "bdd");
    assert.equal(report.scopedSprints.length, 2);
    assert.equal(report.recentAssignments.length, 1);

    const stopped = await callMode(["experiment", "stop", "exp-cli", "--auto-apply", "--sprint-dir", sprintDir, "--experiments-file", expFile, "--file", activeFile, "--repo", REPO_ROOT]);
    assert.equal(stopped.code, 0, JSON.stringify(stopped));
    assert.equal(stopped.out[0].status, "stopped");
    assert.equal(stopped.out[0].result.kind, "prefer");
    assert.equal(stopped.out[0].result.decision, "bdd");
    assert.equal(stopped.out[0].applied.mode, "bdd");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "bdd");
    assert.equal(loadExperiments(expFile).activeExperimentId, null);

    // Explicit apply on a stopped experiment re-applies its saved result.
    const activeFile2 = path.join(tmp, "dev-mode-apply");
    const applied = await callMode(["experiment", "apply", "exp-cli", "--sprint-dir", sprintDir, "--experiments-file", expFile, "--file", activeFile2, "--repo", REPO_ROOT]);
    assert.equal(applied.code, 0, JSON.stringify(applied));
    assert.equal(applied.out[0].applied, true);
    assert.equal(applied.out[0].decision, "bdd");
    assert.equal(applied.out[0].source, "result");
    assert.equal(fs.readFileSync(activeFile2, "utf8").trim(), "bdd");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stage overrides update prompt/responsibility/progress with audit and freeze integrated packets", async () => {
  const tmp = tmpDir("facet-stage-ov-");
  try {
    const dir = path.join(tmp, "sprints");
    fs.mkdirSync(dir, { recursive: true });
    const snapshot = loadDevModeSnapshot("hybrid", { repoRoot: REPO_ROOT });
    const packet = {
      id: "pkt-001",
      title: "阶段覆盖测试",
      status: "queued",
      stageIndex: 0,
      stageResults: [],
      documents: [],
      gateResults: [],
    };
    const record = {
      schema: "facet-sprint/1",
      sprintId: "sprint-stage-ov",
      status: "running",
      repoRoot: REPO_ROOT,
      baseSha: "abcdef1234567890",
      mode: "hybrid",
      modeSnapshot: snapshot,
      packets: [packet],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(dir, "sprint-stage-ov.json"), JSON.stringify(record, null, 2));

    const errors = [];
    normalizeStageOverrideRequest({ stage: "discover", role: "nope" }, snapshot.method, { errors });
    assert.ok(errors.some((e) => e.includes("unknown role")));

    const cli = await callSprint([
      "stage-override", "--id", "sprint-stage-ov", "--packet", "pkt-001", "--stage", "discover",
      "--method", "TDD 验证驱动发现", "--role", "worker", "--practices", "覆盖实践一;覆盖实践二",
      "--exit-criteria", "覆盖退出标准", "--note", "临时切换", "--by", "tester", "--dir", dir,
    ]);
    assert.equal(cli.code, 0, JSON.stringify(cli));
    assert.equal(cli.out[0].action, "override");
    assert.equal(cli.out[0].override.method, "TDD 验证驱动发现");
    assert.equal(cli.out[0].override.role, "worker");
    assert.deepEqual(cli.out[0].override.practices, ["覆盖实践一", "覆盖实践二"]);
    assert.equal(cli.out[0].stageProgress[0].method, "TDD 验证驱动发现");
    assert.equal(cli.out[0].responsibility.stage, "discover");
    assert.equal(cli.out[0].responsibility.role, "worker");

    const updated = JSON.parse(fs.readFileSync(path.join(dir, "sprint-stage-ov.json"), "utf8"));
    const updatedPacket = updated.packets[0];
    assert.equal(updatedPacket.stageOverrides.discover.by, "tester");
    assert.equal(updatedPacket.stageOverrideLog.length, 1);
    const progress = deriveStageProgress(snapshot.method, updatedPacket);
    assert.equal(progress[0].method, "TDD 验证驱动发现");
    assert.equal(progress[0].practices[0], "覆盖实践一");
    const responsibility = deriveStageResponsibility(snapshot.method, updatedPacket);
    assert.equal(responsibility.stage, "discover");
    assert.equal(responsibility.role, "worker");
    const prompt = methodPromptLines(snapshot.method, { stage: "discover", overrides: updatedPacket.stageOverrides }).join("\n");
    assert.match(prompt, /阶段覆盖：by=tester/);
    assert.match(prompt, /当前阶段方法：TDD 验证驱动发现/);
    assert.match(prompt, /当前阶段实践要点：覆盖实践一；覆盖实践二/);

    // Clear override.
    const cleared = await callSprint([
      "stage-override", "--id", "sprint-stage-ov", "--packet", "pkt-001", "--stage", "discover",
      "--clear", "--by", "tester", "--dir", dir,
    ]);
    assert.equal(cleared.code, 0, JSON.stringify(cleared));
    assert.equal(cleared.out[0].action, "clear");
    assert.equal(Object.keys(cleared.out[0].stageOverrides).length, 0);

    // Frozen integrated packet is rejected.
    assert.throws(
      () => recordStageOverride({ id: "pkt-x", status: "integrated" }, snapshot.method, { stage: "discover", method: "x" }),
      (err) => err.code === "PACKET_ALREADY_INTEGRATED",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stage-override local API writes audit and is unavailable in hosted mode", async () => {
  const tmp = tmpDir("facet-stage-api-");
  const prevDir = process.env.FACET_SPRINT_DIR;
  try {
    const sprintDir = path.join(tmp, "sprints");
    fs.mkdirSync(sprintDir, { recursive: true });
    const snapshot = loadDevModeSnapshot("hybrid", { repoRoot: REPO_ROOT });
    fs.writeFileSync(path.join(sprintDir, "sprint-api-ov.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "sprint-api-ov",
      status: "running",
      repoRoot: REPO_ROOT,
      baseSha: "abcdef1234567890",
      mode: "hybrid",
      modeSnapshot: snapshot,
      packets: [{ id: "pkt-001", title: "API 覆盖", status: "queued", stageIndex: 0, stageResults: [], gateResults: [] }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }, null, 2));
    process.env.FACET_SPRINT_DIR = sprintDir;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { email: "tester@example.com" }; next(); });
    registerSprintRoutes(app, { resolveUser: () => ({ email: "tester@example.com" }), writeEnabled: true });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const baseDoc = snapshot.documents.find((d) => d.stage === "discover");
      const res = await fetch(`${base}/api/tide/sprint/stage-override`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({
          sprintId: "sprint-api-ov", packetId: "pkt-001", stage: "discover", method: "覆盖方法", practices: ["a", "b"], note: "api",
          addDocuments: [{ id: "api-extra", title: "API 覆盖文档", stage: "discover", scope: "packet", required: true, format: "object", path: "docs/tide/sprints/{sprintId}/{packetId}-api-extra", template: baseDoc.template }],
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.ok, true);
      assert.equal(body.override.by, "tester@example.com");
      assert.equal(body.stageProgress[0].method, "覆盖方法");
      assert.deepEqual(body.effectiveDocuments.filter((d) => d.stage === "discover").map((d) => d.id), ["discovery-brief", "api-extra"]);
      const persisted = JSON.parse(fs.readFileSync(path.join(sprintDir, "sprint-api-ov.json"), "utf8"));
      assert.equal(persisted.packets[0].stageOverrides.discover.note, "api");
      assert.equal(persisted.packets[0].stageOverrides.discover.addDocuments.length, 1);
      assert.equal(persisted.packets[0].stageOverrideLog.length, 1);
      const res2 = await fetch(`${base}/api/tide/sprint/stage-override`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ sprintId: "sprint-api-ov", packetId: "pkt-001", stage: "discover", replaceDocuments: [], note: "api clear docs" }),
      });
      const body2 = await res2.json();
      assert.equal(res2.status, 200, JSON.stringify(body2));
      assert.equal(body2.effectiveDocuments.filter((d) => d.stage === "discover").length, 0);
      const persisted2 = JSON.parse(fs.readFileSync(path.join(sprintDir, "sprint-api-ov.json"), "utf8"));
      assert.deepEqual(persisted2.packets[0].stageOverrides.discover.replaceDocuments, []);
      assert.equal(persisted2.packets[0].stageOverrideLog.length, 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    if (prevDir === undefined) delete process.env.FACET_SPRINT_DIR;
    else process.env.FACET_SPRINT_DIR = prevDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stage overrides add and replace stage document requirements with pin validation", async () => {
  const tmp = tmpDir("facet-stage-ov-docs-");
  try {
    const dir = path.join(tmp, "sprints");
    fs.mkdirSync(dir, { recursive: true });
    const snapshot = loadDevModeSnapshot("hybrid", { repoRoot: REPO_ROOT });
    const baseDoc = snapshot.documents.find((d) => d.stage === "discover");
    assert.ok(baseDoc?.template?.digest);
    const record = {
      schema: "facet-sprint/1",
      sprintId: "sprint-stage-ov-docs",
      status: "running",
      repoRoot: REPO_ROOT,
      baseSha: "abcdef1234567890",
      mode: "hybrid",
      modeSnapshot: snapshot,
      packets: [{ id: "pkt-001", title: "文档覆盖测试", status: "queued", stageIndex: 0, stageResults: [], documents: [], gateResults: [] }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(dir, "sprint-stage-ov-docs.json"), JSON.stringify(record, null, 2));
    const extra = {
      id: "override-note",
      title: "覆盖说明",
      stage: "discover",
      scope: "packet",
      required: true,
      format: "object",
      path: "docs/tide/sprints/{sprintId}/{packetId}-override-note",
      template: baseDoc.template,
    };
    const added = await callSprint([
      "stage-override", "--id", "sprint-stage-ov-docs", "--packet", "pkt-001", "--stage", "discover",
      "--add-documents", JSON.stringify([extra]), "--by", "tester", "--dir", dir,
    ]);
    assert.equal(added.code, 0, JSON.stringify(added));
    const discoverAfterAdd = added.out[0].effectiveDocuments.filter((d) => d.stage === "discover");
    assert.deepEqual(discoverAfterAdd.map((d) => d.id), ["discovery-brief", "override-note"]);
    assert.equal(discoverAfterAdd[1].path, "docs/tide/sprints/sprint-stage-ov-docs/pkt-001-override-note");
    assert.equal(discoverAfterAdd[1].overridden, true);
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, "sprint-stage-ov-docs.json"), "utf8"));
    const prompt = buildPacketPrompt(persisted.packets[0], { sprint: persisted, modeSnapshot: snapshot });
    assert.match(prompt, /覆盖说明/);
    assert.match(prompt, /override-note/);

    const replacement = { ...extra, id: "discover-alt", title: "替代探索文档" };
    const replaced = await callSprint([
      "stage-override", "--id", "sprint-stage-ov-docs", "--packet", "pkt-001", "--stage", "discover",
      "--replace-documents", JSON.stringify([replacement]), "--by", "tester", "--dir", dir,
    ]);
    assert.equal(replaced.code, 0, JSON.stringify(replaced));
    const discoverAfterReplace = replaced.out[0].effectiveDocuments.filter((d) => d.stage === "discover");
    assert.deepEqual(discoverAfterReplace.map((d) => d.id), ["discover-alt"]);
    assert.equal(replaced.out[0].effectiveDocuments.some((d) => d.id === "domain-model" && d.stage === "model"), true);

    // Invalid template pin is rejected before saving.
    const bad = { ...extra, id: "bad-doc", template: { ...baseDoc.template, digest: "sha256:" + "0".repeat(64) } };
    const badRes = await callSprint([
      "stage-override", "--id", "sprint-stage-ov-docs", "--packet", "pkt-001", "--stage", "discover",
      "--add-documents", JSON.stringify([bad]), "--dir", dir,
    ]);
    assert.notEqual(badRes.code, 0);
    assert.match(JSON.stringify(badRes.errs), /STAGE_OVERRIDE_INVALID/);

    // Adding a document id that already exists is rejected.
    const duplicateRes = await callSprint([
      "stage-override", "--id", "sprint-stage-ov-docs", "--packet", "pkt-001", "--stage", "discover",
      "--add-documents", JSON.stringify([{ ...extra, id: "discovery-brief" }]), "--dir", dir,
    ]);
    assert.notEqual(duplicateRes.code, 0);
    assert.match(JSON.stringify(duplicateRes.errs), /duplicate document id/);

    const cleared = await callSprint([
      "stage-override", "--id", "sprint-stage-ov-docs", "--packet", "pkt-001", "--stage", "discover",
      "--clear", "--by", "tester", "--dir", dir,
    ]);
    assert.equal(cleared.code, 0, JSON.stringify(cleared));
    assert.deepEqual(cleared.out[0].effectiveDocuments.filter((d) => d.stage === "discover").map((d) => d.id), ["discovery-brief"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("sprint snapshot exposes modeExperiments verdict and recent assignments for the board", () => {
  const tmp = tmpDir("facet-exp-api-");
  try {
    const sprintDir = path.join(tmp, "sprints");
    const expFile = path.join(tmp, "mode-experiments.json");
    fs.mkdirSync(sprintDir, { recursive: true });
    const state = emptyExperimentsState();
    const { experiment } = startExperiment({
      id: "exp-api",
      modes: "bdd:1,tdd:1",
      goal: "board experiment",
      minSamples: 1,
      guardrail: { minCompletionRate: 0.5, maxAttentionRate: 0.9, maxRetryRate: 0.9 },
    }, state);
    experiment.assignments["sprint-api-exp-1"] = { mode: "bdd", assignedVariant: "bdd", at: "2026-12-29T00:00:00.000Z" };
    experiment.assignments["sprint-api-exp-2"] = { mode: "fast-sprint", assignedVariant: "tdd", fallbackFrom: "tdd", guardrailReasons: ["completionRate 0 < 0.5"], at: "2026-12-29T01:00:00.000Z" };
    saveExperiments(state, expFile);
    for (const rec of [{
      schema: "facet-sprint/1",
      sprintId: "sprint-api-exp-1",
      status: "completed",
      mode: "bdd",
      modeExperiment: { experimentId: "exp-api", variant: "bdd", assignedVariant: "bdd" },
      packets: [{ id: "pkt-1", status: "integrated", attempts: 1 }],
    }, {
      schema: "facet-sprint/1",
      sprintId: "sprint-api-exp-2",
      status: "completed",
      mode: "fast-sprint",
      modeExperiment: { experimentId: "exp-api", variant: "tdd", assignedVariant: "tdd" },
      packets: [{ id: "pkt-2", status: "integrated", attempts: 2 }],
    }]) {
      fs.writeFileSync(path.join(sprintDir, `${rec.sprintId}.json`), JSON.stringify(rec, null, 2));
    }
    const snapshot = readSprintSnapshot({
      env: { ...process.env, FACET_MODE_EXPERIMENT_FILE: expFile, FACET_SPRINT_DIR: sprintDir, TIDE_DISPATCH_DIR: path.join(tmp, "dispatch") },
      dir: sprintDir,
      writeEnabled: true,
    });
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.modeExperiments.activeExperimentId, "exp-api");
    const exp = snapshot.modeExperiments.experiments.find((e) => e.experimentId === "exp-api");
    assert.equal(exp.verdict.kind, "prefer");
    assert.equal(exp.verdict.decision, "bdd");
    assert.equal(exp.recentAssignments.length, 2);
    assert.equal(exp.recentAssignments[0].sprintId, "sprint-api-exp-2");
    assert.equal(exp.recentAssignments[0].fallbackFrom, "tdd");
    assert.equal(snapshot.selected.modeExperiment.experimentId, "exp-api");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mode market publishes signed bundles, verifies integrity, resolves dependencies and updates", async () => {
  const tmp = tmpDir("facet-market-");
  try {
    const sourceModes = path.join(tmp, "source-modes");
    fs.cpSync(path.join(REPO_ROOT, "modes", "tdd"), path.join(sourceModes, "market-demo"), { recursive: true });
    const demoManifestFile = path.join(sourceModes, "market-demo", "mode.json");
    const demoManifest = JSON.parse(fs.readFileSync(demoManifestFile, "utf8"));
    demoManifest.id = "market-demo";
    demoManifest.name = "市场演示模式";
    demoManifest.version = "1.0.0";
    fs.writeFileSync(demoManifestFile, JSON.stringify(demoManifest, null, 2) + "\n");
    // Child mode extends the demo mode to exercise mode dependency resolution.
    fs.mkdirSync(path.join(sourceModes, "market-child"), { recursive: true });
    fs.writeFileSync(path.join(sourceModes, "market-child", "mode.json"), JSON.stringify({
      schema: "tide-development-mode/1",
      id: "market-child",
      extends: "market-demo",
      name: "市场子模式",
      version: "1.0.0",
      description: "依赖 market-demo 的扩展模式",
    }, null, 2) + "\n");

    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
    const publicPem = publicKey.export({ type: "spki", format: "pem" });
    const keyFile = path.join(tmp, "private.pem");
    const pubFile = path.join(tmp, "public.pem");
    fs.writeFileSync(keyFile, privatePem);
    fs.writeFileSync(pubFile, publicPem);

    const registryDir = path.join(tmp, "registry");
    const published = await callMode([
      "market", "publish", "market-demo", "--out-dir", registryDir,
      "--repo", REPO_ROOT, "--dir", sourceModes, "--key", keyFile, "--key-id", "test-key",
    ]);
    assert.equal(published.code, 0, JSON.stringify(published));
    assert.equal(published.out[0].signature, "signed");
    assert.equal(published.out[0].dependencies.templates.length > 0, true);

    const childPublished = await callMode([
      "market", "publish", "market-child", "--out-dir", registryDir,
      "--repo", REPO_ROOT, "--dir", sourceModes, "--key", keyFile, "--key-id", "test-key",
    ]);
    assert.equal(childPublished.code, 0, JSON.stringify(childPublished));
    assert.deepEqual(childPublished.out[0].dependencies.modes, [{ id: "market-demo", version: "*" }]);

    const listed = await callMode(["market", "list", "--registry", path.join(registryDir, "index.json")]);
    assert.equal(listed.code, 0, JSON.stringify(listed));
    assert.equal(listed.out[0].count, 2);
    assert.ok(listed.out[0].modes.some((m) => m.id === "market-demo" && m.signature));

    // Install without public key must fail signature key check.
    const consumer = path.join(tmp, "consumer-modes");
    const noKey = await callMode([
      "market", "install", "market-demo", "--registry", path.join(registryDir, "index.json"),
      "--repo", REPO_ROOT, "--dir", consumer,
    ]);
    assert.notEqual(noKey.code, 0);
    assert.equal(noKey.errs[0].error.code, "MODE_SIGNATURE_KEY_MISSING");

    // Install child: resolves market-demo dependency first and verifies signatures.
    const installed = await callMode([
      "market", "install", "market-child", "--registry", path.join(registryDir, "index.json"),
      "--repo", REPO_ROOT, "--dir", consumer, "--public-key", pubFile, "--key-id", "test-key", "--require-signature",
    ]);
    assert.equal(installed.code, 0, JSON.stringify(installed));
    assert.deepEqual(installed.out[0].installed.map((r) => r.id), ["market-demo", "market-child"]);
    assert.equal(installed.out[0].installed[0].integrity.signature, "verified");
    assert.ok(listDevModes({ repoRoot: REPO_ROOT, dir: consumer }).modes.some((m) => m.id === "market-child" && m.ok));
    assert.equal(loadDevModeSnapshot("market-child", { repoRoot: REPO_ROOT, dir: consumer }).extends, "market-demo");

    // Publish v1.1.0, check update, update and verify version moved.
    demoManifest.version = "1.1.0";
    fs.writeFileSync(demoManifestFile, JSON.stringify(demoManifest, null, 2) + "\n");
    const published2 = await callMode([
      "market", "publish", "market-demo", "--out-dir", registryDir,
      "--repo", REPO_ROOT, "--dir", sourceModes, "--key", keyFile, "--key-id", "test-key",
    ]);
    assert.equal(published2.code, 0, JSON.stringify(published2));
    const checked = await callMode([
      "market", "check", "market-demo", "--registry", path.join(registryDir, "index.json"),
      "--repo", REPO_ROOT, "--dir", consumer,
    ]);
    assert.equal(checked.code, 0, JSON.stringify(checked));
    assert.equal(checked.out[0].updateCount, 1);
    assert.equal(checked.out[0].updates[0].latestVersion, "1.1.0");
    const updated = await callMode([
      "market", "update", "market-demo", "--registry", path.join(registryDir, "index.json"),
      "--repo", REPO_ROOT, "--dir", consumer, "--public-key", pubFile, "--key-id", "test-key", "--require-signature",
    ]);
    assert.equal(updated.code, 0, JSON.stringify(updated));
    assert.equal(loadDevModeSnapshot("market-demo", { repoRoot: REPO_ROOT, dir: consumer }).version, "1.1.0");

    // Tampered bundle bytes fail sha256 verification before install.
    const tamperedDir = path.join(tmp, "tampered");
    fs.cpSync(registryDir, tamperedDir, { recursive: true });
    const bundleFile = path.join(tamperedDir, "bundles", "market-demo-1.1.0.tide-mode.json");
    fs.writeFileSync(bundleFile, fs.readFileSync(bundleFile, "utf8") + " ");
    const tamperedConsumer = path.join(tmp, "tampered-consumer");
    const tampered = await callMode([
      "market", "install", "market-demo", "--registry", path.join(tamperedDir, "index.json"),
      "--repo", REPO_ROOT, "--dir", tamperedConsumer, "--public-key", pubFile, "--key-id", "test-key", "--require-signature",
    ]);
    assert.notEqual(tampered.code, 0);
    assert.equal(tampered.errs[0].error.code, "MODE_BUNDLE_CHECKSUM_MISMATCH");

    // The published bundle carries referenced object templates, so installing
    // into a repo without any templates one-click publishes them.
    const freshRepo = path.join(tmp, "repo-without-templates");
    fs.mkdirSync(freshRepo, { recursive: true });
    const freshConsumer = path.join(tmp, "fresh-consumer-modes");
    const installedFresh = await callMode([
      "market", "install", "market-demo", "--registry", path.join(registryDir, "index.json"),
      "--repo", freshRepo, "--dir", freshConsumer, "--public-key", pubFile, "--key-id", "test-key", "--require-signature",
    ], { cwd: freshRepo });
    assert.equal(installedFresh.code, 0, JSON.stringify(installedFresh));
    const installedRecord = installedFresh.out[0].installed[0];
    assert.ok(Array.isArray(installedRecord.templatesInstalled) && installedRecord.templatesInstalled.length > 0);
    const regInfo = await readRegistry(path.join(registryDir, "index.json"));
    const demoEntry = regInfo.registry.modes.find((m) => m.id === "market-demo" && m.version === "1.1.0");
    assert.ok(Array.isArray(demoEntry.bundledTemplates) && demoEntry.bundledTemplates.length > 0);
    for (const dep of demoEntry.dependencies.templates) {
      assert.equal(templateExists(freshRepo, dep.id, dep.version), true, `${dep.id}@${dep.version} should be installed from bundle`);
    }
    assert.ok(loadDevModeSnapshot("market-demo", { repoRoot: freshRepo, dir: freshConsumer }).id === "market-demo");

    // Without bundled templates in the registry entry, missing object template
    // dependency is still reported (preflight guard remains).
    const noBundleRegistry = path.join(tmp, "registry-no-bundled");
    fs.mkdirSync(noBundleRegistry, { recursive: true });
    const stripped = JSON.parse(fs.readFileSync(path.join(registryDir, "index.json"), "utf8"));
    for (const m of stripped.modes) delete m.bundledTemplates;
    fs.writeFileSync(path.join(noBundleRegistry, "index.json"), JSON.stringify(stripped, null, 2) + "\n");
    const strippedInfo = await readRegistry(path.join(noBundleRegistry, "index.json"));
    const emptyRepo = path.join(tmp, "empty-repo");
    fs.mkdirSync(emptyRepo, { recursive: true });
    assert.throws(
      () => resolveInstallPlan({ registry: strippedInfo.registry, id: "market-demo", repoRoot: emptyRepo }),
      (err) => err.code === "MODE_TEMPLATE_DEPENDENCY_MISSING",
    );
    assert.equal(satisfiesVersion("1.1.0", "^1.0.0"), true);
    assert.equal(satisfiesVersion("2.0.0", "^1.0.0"), false);
    assert.equal(sha256Hex("x").length, 64);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
