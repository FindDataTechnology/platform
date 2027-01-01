#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// ability-decision-model 故事 us-adm-option-scorer-shadow 场景判据
// （openspec: facet-adm-option-scorer-shadow-evidence）。
//
// 证据对象是真实用户面与真实内核路径：隔离临时根 + sqlite work book，真实
// `facet work declare --goal … --role …` / `facet capability resolve` CLI 子进程，
// ADM sidecar 走真实子进程（stdin JSON → stdout proposal，或超时/非法输出）：
//   ac-adm-shadow     FACET_ADM=shadow + 合法 proposal：生效快照与 FACET_ADM=off
//                     逐字节相同；decision 记录 decision.mode=rule 且 admProposal 非空；
//                     超时 / 非法 / 违反约束时 fallback.reason 被记录且返回规则快照，
//                     不阻断 declare
//   ac-adm-constraint FACET_ADM=enforce + proposal 分别违反 required / 依赖闭包 /
//                     权限 / 预算 / 可选上限之一：拒绝 proposal 回退规则快照并记
//                     fallback.reason=constraint_violation，不返回越界快照
//
// 用法：node scripts/test-adm-option-scorer-shadow.mjs --story us-adm-option-scorer-shadow --scenario <id> | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { validateAdmDecisionRecord, ADM_DECISION_SCHEMA } from "../packages/facet-kernel/src/adm-decision.js";
import {
  ADM_ENV_KEY,
  ADM_SIDECAR_CMD_ENV,
  ADM_SIDECAR_URL_ENV,
  ADM_TIMEOUT_ENV,
} from "../lib/capability-assembly-service.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "facet/cli/facet.js");
const STORY = "us-adm-option-scorer-shadow";
const SCENARIOS = ["ac-adm-shadow", "ac-adm-constraint"];
const T0 = Date.parse("2026-12-28T00:00:00.000Z");
const MIN = 60_000;
const GOAL = "新需求";
const ROLE = "planner";

const MANIFEST = {
  id: "demo-pack",
  name: "Demo Pack",
  skills: [
    { name: "alpha", description: "甲技能" },
    { name: "beta", description: "乙技能" },
    { name: "gamma", description: "丙技能" },
    { name: "delta", description: "丁技能" },
    { name: "omega", description: "戊技能" },
    { name: "secret", description: "己技能" },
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
    {
      id: "gamma", kind: "skill", ref: "gamma", summary: "丙：依赖 delta",
      provides: ["依赖"], triggers: ["依赖"], requires: ["delta"], cost: 100,
    },
    {
      id: "delta", kind: "skill", ref: "delta", summary: "丁：被依赖",
      provides: ["被依赖"], triggers: ["被依赖"], cost: 100,
    },
    {
      id: "omega", kind: "skill", ref: "omega", summary: "戊：可选",
      provides: ["可选"], triggers: ["可选"], cost: 100,
    },
    {
      id: "secret", kind: "skill", ref: "secret", summary: "己：机密",
      provides: ["机密"], triggers: ["机密"], permissions: ["git.push"], cost: 100,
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
  ADM_SIDECAR_CMD_ENV,
  ADM_SIDECAR_URL_ENV,
  ADM_TIMEOUT_ENV,
];

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error(`usage: node scripts/test-adm-option-scorer-shadow.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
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

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of CLEAN_ENV_KEYS) delete env[key];
  return { ...env, FACET_WORK_STORE_BACKEND: "sqlite", ...extra };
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

function cli(cwd, args, env = {}) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: cleanEnv(env),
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
  for (const skill of MANIFEST.skills) {
    fs.mkdirSync(path.join(packDir, "skills", skill.name), { recursive: true });
    fs.writeFileSync(path.join(packDir, "skills", skill.name, "SKILL.md"), `---\nname: ${skill.name}\n---\n${skill.description}正文\n`);
  }
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST, null, 2));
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

function writeSidecarScripts(dir) {
  const proposalReader = path.join(dir, "proposal-sidecar.mjs");
  fs.writeFileSync(
    proposalReader,
    [
      'import fs from "node:fs";',
      'process.stdin.resume();',
      'process.stdin.on("end", () => {',
      '  const file = process.env.ADM_STUB_PROPOSAL_FILE;',
      '  if (!file) { process.stderr.write("ADM_STUB_PROPOSAL_FILE missing"); process.exit(2); }',
      "  process.stdout.write(fs.readFileSync(file, 'utf8'));",
      "});",
    ].join("\n"),
  );
  const timeoutSidecar = path.join(dir, "timeout-sidecar.mjs");
  fs.writeFileSync(timeoutSidecar, "setInterval(() => {}, 1000);\n");
  const invalidSidecar = path.join(dir, "invalid-sidecar.mjs");
  fs.writeFileSync(
    invalidSidecar,
    'process.stdin.resume(); process.stdin.on("end", () => { process.stdout.write("not-a-proposal"); });\n',
  );
  return {
    proposalCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(proposalReader)}`,
    timeoutCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(timeoutSidecar)}`,
    invalidCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(invalidSidecar)}`,
  };
}

function proposalFile(dir, name, proposal) {
  const file = path.join(dir, `${name}.proposal.json`);
  fs.writeFileSync(file, JSON.stringify(proposal));
  return file;
}

function declareCard({ root, packsDir, id, goal = GOAL, role = ROLE, nowMs = T0, flags = [], env = {} }) {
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
  args.push(...flags);
  const { res, json } = cli(root, args, env);
  assert.equal(res.status, 0, `work declare failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true, "work declare did not return ok:true");
  assert.ok(json?.task?.id, "work declare did not return a task");
  return json;
}

function openStore(root) {
  return createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
}

function readDecision(root, taskId) {
  const store = openStore(root);
  try {
    const rows = store.listRecords("decision", { taskId });
    assert.equal(rows.length, 1, `expected exactly one decision record for ${taskId}, got ${rows.length}`);
    return rows[0];
  } finally {
    store.close();
  }
}

function resolveCapability(root, packsDir, env = {}) {
  const { res, json } = cli(
    root,
    ["capability", "resolve", "--goal", GOAL, "--role", ROLE, "--packs-dir", packsDir],
    env,
  );
  assert.equal(res.status, 0, `capability resolve failed: ${res.stderr || res.stdout}`);
  assert.equal(json?.ok, true, "capability resolve did not return ok:true");
  return json;
}

function scenarioShadow() {
  const workDir = tmp("adm-shadow-ev-");
  const scripts = writeSidecarScripts(workDir);
  const validFile = proposalFile(workDir, "valid", {
    schema: "adm-proposal/1",
    selectedIds: ["demo-pack:alpha", "demo-pack:beta"],
    confidence: 0.82,
    adapterId: "stub-adapter-v0",
  });

  // ── FACET_ADM=off baseline (rule snapshot) ─────────────────────────────
  const offRoot = tmp("adm-shadow-off-");
  const packsDir = writePacks(offRoot);
  const offDeclared = declareCard({ root: offRoot, packsDir, id: "adm-shadow-1" });
  const offSnapshot = offDeclared.task.card.capabilitySet;
  const offSnapshotJson = JSON.stringify(offSnapshot);
  const offRecord = readDecision(offRoot, offDeclared.task.id);
  assert.deepEqual(validateAdmDecisionRecord(offRecord), { ok: true, errors: [] });
  assert.equal(offRecord.mode, "off");
  assert.equal(offRecord.decision.mode, "rule");
  assert.equal(offRecord.admProposal, null);
  assert.equal(offRecord.fallback, null);

  // ── shadow + valid proposal: snapshot byte-identical, proposal recorded ─
  const shadowRoot = tmp("adm-shadow-on-");
  const shadowPacks = writePacks(shadowRoot);
  const shadowEnv = {
    [ADM_ENV_KEY]: "shadow",
    [ADM_SIDECAR_CMD_ENV]: scripts.proposalCmd,
    ADM_STUB_PROPOSAL_FILE: validFile,
  };
  const shadowDeclared = declareCard({ root: shadowRoot, packsDir: shadowPacks, id: "adm-shadow-1", env: shadowEnv });
  assert.equal(
    JSON.stringify(shadowDeclared.task.card.capabilitySet),
    offSnapshotJson,
    "shadow mode effective snapshot must be byte-identical to FACET_ADM=off",
  );
  assert.equal(shadowDeclared.capabilitySet.digest, offDeclared.capabilitySet.digest);
  assert.equal(shadowDeclared.admDecision.mode, "shadow");
  assert.equal(shadowDeclared.admDecision.decisionMode, "rule");
  assert.equal(shadowDeclared.admDecision.fallback, null);
  const shadowRecord = readDecision(shadowRoot, shadowDeclared.task.id);
  assert.deepEqual(validateAdmDecisionRecord(shadowRecord), { ok: true, errors: [] });
  assert.equal(shadowRecord.schema, ADM_DECISION_SCHEMA);
  assert.equal(shadowRecord.mode, "shadow");
  assert.equal(shadowRecord.decision.mode, "rule");
  assert.ok(shadowRecord.admProposal, "shadow decision record must carry admProposal");
  assert.deepEqual(shadowRecord.admProposal.selectedIds, ["demo-pack:alpha", "demo-pack:beta"]);
  assert.equal(shadowRecord.fallback, null);
  assert.equal(shadowRecord.snapshot.digest, offSnapshot.digest);

  // ── another resolve call point (`facet capability resolve`) ─────────────
  const offResolve = resolveCapability(shadowRoot, shadowPacks, {});
  const shadowResolve = resolveCapability(shadowRoot, shadowPacks, shadowEnv);
  assert.equal(
    JSON.stringify(shadowResolve.capabilitySet),
    JSON.stringify(offResolve.capabilitySet),
    "capability resolve shadow snapshot must be byte-identical to off",
  );
  assert.equal(shadowResolve.adm.decisionMode, "rule");
  assert.equal(shadowResolve.adm.fallback, null);
  assert.deepEqual(shadowResolve.adm.admProposal.selectedIds, ["demo-pack:alpha", "demo-pack:beta"]);

  // ── shadow failure modes: timeout / invalid / constraint violation ──────
  const failing = [
    {
      name: "timeout",
      env: {
        [ADM_ENV_KEY]: "shadow",
        [ADM_SIDECAR_CMD_ENV]: scripts.timeoutCmd,
        [ADM_TIMEOUT_ENV]: "200",
      },
      reason: "timeout",
      expectProposal: false,
    },
    {
      name: "invalid",
      env: {
        [ADM_ENV_KEY]: "shadow",
        [ADM_SIDECAR_CMD_ENV]: scripts.invalidCmd,
      },
      reason: "invalid_proposal",
      expectProposal: false,
    },
    {
      name: "constraint",
      env: {
        [ADM_ENV_KEY]: "shadow",
        [ADM_SIDECAR_CMD_ENV]: scripts.proposalCmd,
        ADM_STUB_PROPOSAL_FILE: proposalFile(workDir, "violating-required", {
          schema: "adm-proposal/1",
          selectedIds: ["demo-pack:beta"],
        }),
      },
      reason: "constraint_violation",
      expectProposal: true,
    },
  ];
  for (const c of failing) {
    const root = tmp(`adm-shadow-${c.name}-`);
    const packs = writePacks(root);
    const id = `adm-shadow-${c.name}`;
    const declared = declareCard({ root, packsDir: packs, id, env: c.env });
    assert.equal(
      JSON.stringify(declared.task.card.capabilitySet),
      offSnapshotJson,
      `${c.name}: declare must still return the rule snapshot`,
    );
    assert.equal(declared.admDecision.fallback?.reason, c.reason, `${c.name}: CLI fallback reason`);
    const record = readDecision(root, declared.task.id);
    assert.deepEqual(validateAdmDecisionRecord(record), { ok: true, errors: [] });
    assert.equal(record.mode, "shadow");
    assert.equal(record.decision.mode, "rule");
    assert.equal(record.fallback?.reason, c.reason, `${c.name}: recorded fallback.reason`);
    assert.equal(record.snapshot.digest, offSnapshot.digest, `${c.name}: record snapshot must be rule snapshot`);
    if (c.expectProposal) assert.ok(record.admProposal, `${c.name}: rejected proposal is still kept on the record`);
    else assert.equal(record.admProposal, null);
  }
}

function scenarioConstraint() {
  const workDir = tmp("adm-constraint-ev-");
  const scripts = writeSidecarScripts(workDir);
  const offRoot = tmp("adm-constraint-off-");
  const packsDir = writePacks(offRoot);

  const cases = [
    {
      name: "required",
      flags: [],
      selectedIds: ["demo-pack:beta"],
      violation: "required_missing",
    },
    {
      name: "dependency-closure",
      flags: [],
      selectedIds: ["demo-pack:alpha", "demo-pack:gamma"],
      violation: "dependency_missing",
    },
    {
      name: "permission",
      flags: [],
      selectedIds: ["demo-pack:alpha", "demo-pack:secret"],
      violation: "permission_denied",
    },
    {
      name: "budget",
      flags: ["--max-tokens", "400"],
      selectedIds: ["demo-pack:alpha", "demo-pack:beta", "demo-pack:omega"],
      violation: "budget_exceeded",
    },
    {
      name: "optional-cap",
      flags: ["--max-optional", "1"],
      selectedIds: ["demo-pack:alpha", "demo-pack:beta", "demo-pack:omega"],
      violation: "max_optional_exceeded",
    },
  ];

  for (const c of cases) {
    const offDeclared = declareCard({
      root: offRoot,
      packsDir,
      id: `adm-constraint-off-${c.name}`,
      flags: c.flags,
    });
    const offSnapshot = offDeclared.task.card.capabilitySet;
    const offSelected = offSnapshot.selected.map((row) => row.id);
    assert.deepEqual(offSelected, ["demo-pack:alpha"]);

    const root = tmp(`adm-constraint-${c.name}-`);
    const packs = writePacks(root);
    const pfile = proposalFile(workDir, c.name, {
      schema: "adm-proposal/1",
      selectedIds: c.selectedIds,
      confidence: 0.9,
    });
    const declared = declareCard({
      root,
      packsDir: packs,
      id: `adm-constraint-${c.name}`,
      flags: c.flags,
      env: {
        [ADM_ENV_KEY]: "enforce",
        [ADM_SIDECAR_CMD_ENV]: scripts.proposalCmd,
        ADM_STUB_PROPOSAL_FILE: pfile,
      },
    });
    assert.equal(
      JSON.stringify(declared.task.card.capabilitySet),
      JSON.stringify(offSnapshot),
      `${c.name}: enforce must return the rule snapshot on constraint violation`,
    );
    assert.deepEqual(
      declared.task.card.capabilitySet.selected.map((row) => row.id),
      ["demo-pack:alpha"],
      `${c.name}: out-of-bounds proposal selection must not leak into the snapshot`,
    );
    const record = readDecision(root, declared.task.id);
    assert.deepEqual(validateAdmDecisionRecord(record), { ok: true, errors: [] });
    assert.equal(record.mode, "enforce");
    assert.equal(record.decision.mode, "rule");
    assert.equal(record.fallback?.reason, "constraint_violation", `${c.name}: fallback.reason`);
    assert.ok(
      Array.isArray(record.fallback?.violations) && record.fallback.violations.some((v) => v.code === c.violation),
      `${c.name}: expected violation ${c.violation}, got ${JSON.stringify(record.fallback?.violations)}`,
    );
    assert.equal(record.snapshot.digest, offSnapshot.digest);
    assert.deepEqual(record.decision.selectedIds, ["demo-pack:alpha"]);
    assert.ok(record.admProposal, `${c.name}: rejected proposal kept for audit`);
    for (const badId of c.selectedIds) {
      if (badId === "demo-pack:alpha") continue;
      assert.equal(
        declared.task.card.capabilitySet.selected.some((row) => row.id === badId),
        false,
        `${c.name}: violating atom ${badId} must not be selected`,
      );
    }
  }
}

const scenarios = {
  "ac-adm-shadow": scenarioShadow,
  "ac-adm-constraint": scenarioConstraint,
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