// ADM option-scorer shadow mode through the real host assembly service:
//   · FACET_ADM=shadow + sidecar valid proposal → rule snapshot byte-identical
//     to FACET_ADM=off, admProposal recorded, decisionMode=rule;
//   · timeout / invalid / constraint violation → fallback.reason + rule snapshot;
//   · FACET_ADM=enforce + violating proposal → rejected, fallback constraint_violation;
//   · FACET_ADM=enforce + valid proposal → verifiable proposal snapshot (decisionMode=model);
//   · real sidecar transports exercised: command stdin/stdout + loopback HTTP.
//
// Run: node --test test/adm-shadow.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  ADM_ENV_KEY,
  ADM_SIDECAR_CMD_ENV,
  ADM_SIDECAR_URL_ENV,
  ADM_TIMEOUT_ENV,
  appendAdmDecision,
  recordRuleDecisionForTask,
  resolveAssembly,
  resolveProfileAssembly,
} from "../lib/capability-assembly-service.js";
import { assembleCapabilitiesForMobileWork } from "../facet/mobile-work-routes.js";
import { registryDigestOf, verifyCapabilitySetSnapshot } from "../packages/facet-kernel/src/capability-assembly.js";
import { validateAdmDecisionRecord } from "../packages/facet-kernel/src/adm-decision.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const ATOMS = [
  {
    id: "demo:alpha", pack: "demo", localId: "alpha", kind: "skill", ref: "alpha",
    summary: "甲：目标对齐", provides: ["目标"], triggers: ["新需求"], requires: [],
    roles: ["planner"], permissions: [], verifiers: [], cost: 300, origin: "declared",
  },
  {
    id: "demo:beta", pack: "demo", localId: "beta", kind: "skill", ref: "beta",
    summary: "乙：验收", provides: ["验收"], triggers: ["验收"], requires: [],
    roles: [], permissions: [], verifiers: [], cost: 200, origin: "declared",
  },
  {
    id: "demo:gamma", pack: "demo", localId: "gamma", kind: "skill", ref: "gamma",
    summary: "丙：依赖 delta", provides: ["依赖"], triggers: ["依赖"], requires: ["delta"],
    roles: [], permissions: [], verifiers: [], cost: 100, origin: "declared",
  },
  {
    id: "demo:delta", pack: "demo", localId: "delta", kind: "skill", ref: "delta",
    summary: "丁：被依赖", provides: ["被依赖"], triggers: ["被依赖"], requires: [],
    roles: [], permissions: [], verifiers: [], cost: 100, origin: "declared",
  },
  {
    id: "demo:secret", pack: "demo", localId: "secret", kind: "skill", ref: "secret",
    summary: "己：机密", provides: ["机密"], triggers: ["机密"], requires: [],
    roles: [], permissions: ["git.push"], verifiers: [], cost: 100, origin: "declared",
  },
];

const BASE = { goal: "新需求", role: "planner", catalog: ATOMS, permissions: [], budget: {} };

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSidecar(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(file)}`;
}

const VALID_PROPOSAL = {
  schema: "adm-proposal/1",
  selectedIds: ["demo:alpha", "demo:beta"],
  confidence: 0.82,
  adapterId: "stub-adapter-v0",
};

function commandSidecar(stdoutText) {
  return [
    'let input = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (c) => { input += c; });',
    'process.stdin.on("end", () => { process.stdout.write(' + JSON.stringify(stdoutText) + '); });',
  ].join("\n");
}

test("command sidecar: valid proposal in shadow keeps rule snapshot byte-identical + records proposal", () => {
  const dir = tmp("adm-sidecar-");
  const cmd = writeSidecar(dir, "valid.mjs", commandSidecar(JSON.stringify(VALID_PROPOSAL)));
  const off = resolveAssembly({ ...BASE, env: {} });
  assert.equal(Object.hasOwn(off, "adm"), false);
  const shadow = resolveAssembly({
    ...BASE,
    env: { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_CMD_ENV]: cmd },
  });
  assert.equal(JSON.stringify(shadow.capabilitySet), JSON.stringify(off.capabilitySet));
  assert.equal(shadow.registry.digest, off.registry.digest);
  assert.equal(shadow.adm.mode, "shadow");
  assert.equal(shadow.adm.decisionMode, "rule");
  assert.equal(shadow.adm.applied, false);
  assert.equal(shadow.adm.fallback, null);
  assert.equal(shadow.adm.admProposal.schema, "adm-proposal/1");
  assert.deepEqual(shadow.adm.admProposal.selectedIds, ["demo:alpha", "demo:beta"]);

  const store = createWorkStore({ backend: "memory" });
  const recorded = recordRuleDecisionForTask({
    store,
    taskId: "task-shadow-1",
    snapshot: shadow.capabilitySet,
    registry: shadow.registry,
    env: { [ADM_ENV_KEY]: "shadow" },
    adm: shadow.adm,
    now: 1000,
  });
  assert.deepEqual(validateAdmDecisionRecord(recorded.record), { ok: true, errors: [] });
  assert.equal(recorded.record.mode, "shadow");
  assert.equal(recorded.record.decision.mode, "rule");
  assert.deepEqual(recorded.record.admProposal.selectedIds, ["demo:alpha", "demo:beta"]);
  assert.equal(recorded.record.fallback, null);
  assert.equal(recorded.record.snapshot.digest, off.capabilitySet.digest);
  store.close();
});

test("command sidecar: timeout records fallback.reason=timeout and returns rule snapshot", () => {
  const dir = tmp("adm-sidecar-timeout-");
  const cmd = writeSidecar(dir, "slow.mjs", "setInterval(() => {}, 1000);\n");
  const off = resolveAssembly({ ...BASE, env: {} });
  const res = resolveAssembly({
    ...BASE,
    env: { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_CMD_ENV]: cmd, [ADM_TIMEOUT_ENV]: "200" },
  });
  assert.equal(JSON.stringify(res.capabilitySet), JSON.stringify(off.capabilitySet));
  assert.equal(res.adm.fallback.reason, "timeout");
  assert.equal(res.adm.decisionMode, "rule");
  assert.equal(res.adm.admProposal, null);
});

test("command sidecar: malformed / invalid proposal records fallback.reason=invalid_proposal", () => {
  const dir = tmp("adm-sidecar-invalid-");
  const malformed = writeSidecar(dir, "bad-json.mjs", commandSidecar("not-json"));
  const off = resolveAssembly({ ...BASE, env: {} });
  const res1 = resolveAssembly({ ...BASE, env: { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_CMD_ENV]: malformed } });
  assert.equal(res1.adm.fallback.reason, "invalid_proposal");
  assert.equal(JSON.stringify(res1.capabilitySet), JSON.stringify(off.capabilitySet));

  const wrongShape = writeSidecar(
    dir,
    "bad-shape.mjs",
    commandSidecar(JSON.stringify({ schema: "adm-proposal/1", selectedIds: [] })),
  );
  const res2 = resolveAssembly({ ...BASE, env: { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_CMD_ENV]: wrongShape } });
  assert.equal(res2.adm.fallback.reason, "invalid_proposal");
  assert.equal(res2.adm.admProposal, null);
});

test("constraint violations: shadow keeps rule snapshot + records fallback; enforce rejects proposal", () => {
  const dir = tmp("adm-sidecar-constraints-");
  const off = resolveAssembly({ ...BASE, env: {} });
  const cases = [
    {
      name: "required",
      proposal: { schema: "adm-proposal/1", selectedIds: ["demo:beta"] },
      input: BASE,
      expect: "required_missing",
    },
    {
      name: "dependency",
      proposal: { schema: "adm-proposal/1", selectedIds: ["demo:alpha", "demo:gamma"] },
      input: BASE,
      expect: "dependency_missing",
    },
    {
      name: "permission",
      proposal: { schema: "adm-proposal/1", selectedIds: ["demo:alpha", "demo:secret"] },
      input: BASE,
      expect: "permission_denied",
    },
    {
      name: "budget",
      proposal: { schema: "adm-proposal/1", selectedIds: ["demo:alpha", "demo:beta"] },
      input: { ...BASE, budget: { maxTokens: 400 } },
      expect: "budget_exceeded",
    },
    {
      name: "optional-cap",
      proposal: { schema: "adm-proposal/1", selectedIds: ["demo:alpha", "demo:beta", "demo:gamma", "demo:delta"] },
      input: { ...BASE, maxOptional: 1 },
      expect: "max_optional_exceeded",
    },
  ];
  for (const c of cases) {
    const cmd = writeSidecar(dir, `${c.name}.mjs`, commandSidecar(JSON.stringify(c.proposal)));
    const rule = resolveAssembly({ ...c.input, env: {} });
    const shadow = resolveAssembly({
      ...c.input,
      env: { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_CMD_ENV]: cmd },
    });
    assert.equal(JSON.stringify(shadow.capabilitySet), JSON.stringify(rule.capabilitySet), `${c.name}: shadow snapshot must equal rule`);
    assert.equal(shadow.adm.fallback.reason, "constraint_violation", `${c.name}: shadow fallback reason`);
    assert.ok(shadow.adm.fallback.violations.some((v) => v.code === c.expect), `${c.name}: expected ${c.expect}`);
    assert.equal(shadow.adm.decisionMode, "rule");
    assert.notEqual(shadow.adm.admProposal, null);

    const enforce = resolveAssembly({
      ...c.input,
      env: { [ADM_ENV_KEY]: "enforce", [ADM_SIDECAR_CMD_ENV]: cmd },
    });
    assert.equal(JSON.stringify(enforce.capabilitySet), JSON.stringify(rule.capabilitySet), `${c.name}: enforce must fall back to rule`);
    assert.equal(enforce.adm.fallback.reason, "constraint_violation", `${c.name}: enforce fallback reason`);
    assert.equal(enforce.adm.decisionMode, "rule");
    assert.equal(enforce.adm.applied, false);
    assert.ok(enforce.adm.fallback.violations.some((v) => v.code === c.expect));

    const store = createWorkStore({ backend: "memory" });
    const recorded = recordRuleDecisionForTask({
      store,
      taskId: `task-${c.name}`,
      snapshot: enforce.capabilitySet,
      registry: enforce.registry,
      env: { [ADM_ENV_KEY]: "enforce" },
      adm: enforce.adm,
      now: 2000,
    });
    assert.equal(recorded.record.fallback.reason, "constraint_violation");
    assert.equal(recorded.record.decision.mode, "rule");
    assert.equal(recorded.record.snapshot.digest, rule.capabilitySet.digest);
    assert.deepEqual(validateAdmDecisionRecord(recorded.record), { ok: true, errors: [] });
    store.close();
  }
});

test("enforce with constraint-clean proposal applies a verifiable proposal snapshot", () => {
  const dir = tmp("adm-sidecar-enforce-");
  const cmd = writeSidecar(dir, "valid.mjs", commandSidecar(JSON.stringify(VALID_PROPOSAL)));
  const off = resolveAssembly({ ...BASE, env: {} });
  const res = resolveAssembly({ ...BASE, env: { [ADM_ENV_KEY]: "enforce", [ADM_SIDECAR_CMD_ENV]: cmd } });
  assert.equal(res.adm.decisionMode, "model");
  assert.equal(res.adm.applied, true);
  assert.equal(res.adm.fallback, null);
  assert.deepEqual(res.capabilitySet.selected.map((s) => s.id), ["demo:alpha", "demo:beta"]);
  assert.deepEqual(verifyCapabilitySetSnapshot(res.capabilitySet), { ok: true, errors: [] });
  assert.notEqual(res.capabilitySet.digest, off.capabilitySet.digest);
  assert.equal(res.adm.ruleDigest, off.capabilitySet.digest);
});

test("profile assembly + mobile resolve call points both see the shadow sidecar", () => {
  const dir = tmp("adm-sidecar-callpoints-");
  const cmd = writeSidecar(dir, "valid.mjs", commandSidecar(JSON.stringify(VALID_PROPOSAL)));
  const env = { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_CMD_ENV]: cmd };
  const profile = {
    schema: "capability-profile/1",
    id: "demo-team",
    roles: [{ id: "planner", goals: ["新需求"], required: ["demo:alpha"] }],
  };
  const offProfile = resolveProfileAssembly({ profile, catalog: ATOMS, env: {} });
  const shadowProfile = resolveProfileAssembly({ profile, catalog: ATOMS, env });
  assert.equal(JSON.stringify(shadowProfile.roles[0].snapshot), JSON.stringify(offProfile.roles[0].snapshot));
  assert.equal(shadowProfile.roles[0].adm.decisionMode, "rule");
  assert.deepEqual(shadowProfile.roles[0].adm.admProposal.selectedIds, ["demo:alpha", "demo:beta"]);

  const packsDir = tmp("adm-mobile-packs-");
  const packDir = path.join(packsDir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "beta"), { recursive: true });
  const manifest = {
    id: "demo-pack",
    skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["目标"], triggers: ["新需求"], roles: ["planner"], cost: 300 },
      { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["验收"], triggers: ["验收"], cost: 200 },
    ],
  };
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "# alpha\n");
  fs.writeFileSync(path.join(packDir, "skills", "beta", "SKILL.md"), "# beta\n");
  const offMobile = assembleCapabilitiesForMobileWork({ goal: "新需求", role: "planner", packsDir, env: {} });
  const shadowMobile = assembleCapabilitiesForMobileWork({ goal: "新需求", role: "planner", packsDir, env });
  assert.equal(JSON.stringify(shadowMobile.capabilitySet), JSON.stringify(offMobile.capabilitySet));
  assert.equal(shadowMobile.adm.decisionMode, "rule");
  assert.deepEqual(shadowMobile.adm.admProposal.selectedIds, ["demo:alpha", "demo:beta"]);
  // The shadow proposal must not leak into the effective snapshot.
  assert.deepEqual(shadowMobile.capabilitySet.selected.map((s) => s.id), ["demo-pack:alpha"]);
});

async function startHttpSidecar(dir) {
  const script = path.join(dir, "sidecar-server.mjs");
  fs.writeFileSync(
    script,
    [
      'import http from "node:http";',
      "const proposals = {",
      `  "/propose": ${JSON.stringify(VALID_PROPOSAL)},`,
      `  "/missing": ${JSON.stringify({ schema: "adm-proposal/1", selectedIds: ["demo:beta"] })},`,
      "};",
      "const server = http.createServer((req, res) => {",
      '  let body = "";',
      '  req.on("data", (c) => { body += c; });',
      '  req.on("end", () => {',
      '    if (req.url === "/slow") { setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(proposals["/propose"])); }, 3000); return; }',
      "    const payload = proposals[req.url];",
      '    res.setHeader("content-type", "application/json");',
      "    res.end(JSON.stringify(payload ?? { error: 'not found' }));",
      "  });",
      "});",
      'server.listen(0, "127.0.0.1", () => { process.stdout.write(`PORT:${server.address().port}\\n`); });',
    ].join("\n"),
  );
  const child = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      const m = /PORT:(\d+)/.exec(buf);
      if (m) resolve(Number(m[1]));
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!/PORT:/.test(buf)) reject(new Error(`http sidecar exited ${code}`));
    });
  });
  return { child, port };
}

test("HTTP sidecar: shadow valid / enforce constraint / timeout over real loopback", async () => {
  const dir = tmp("adm-http-sidecar-");
  const { child, port } = await startHttpSidecar(dir);
  try {
    const off = resolveAssembly({ ...BASE, env: {} });
    const baseEnv = { [ADM_ENV_KEY]: "shadow", [ADM_SIDECAR_URL_ENV]: `http://127.0.0.1:${port}/propose` };
    const shadow = resolveAssembly({ ...BASE, env: baseEnv });
    assert.equal(JSON.stringify(shadow.capabilitySet), JSON.stringify(off.capabilitySet));
    assert.equal(shadow.adm.decisionMode, "rule");
    assert.deepEqual(shadow.adm.admProposal.selectedIds, ["demo:alpha", "demo:beta"]);
    assert.equal(shadow.adm.fallback, null);

    const enforceReject = resolveAssembly({
      ...BASE,
      env: { [ADM_ENV_KEY]: "enforce", [ADM_SIDECAR_URL_ENV]: `http://127.0.0.1:${port}/missing` },
    });
    assert.equal(JSON.stringify(enforceReject.capabilitySet), JSON.stringify(off.capabilitySet));
    assert.equal(enforceReject.adm.fallback.reason, "constraint_violation");
    assert.equal(enforceReject.adm.decisionMode, "rule");

    const timeout = resolveAssembly({
      ...BASE,
      env: {
        [ADM_ENV_KEY]: "shadow",
        [ADM_SIDECAR_URL_ENV]: `http://127.0.0.1:${port}/slow`,
        [ADM_TIMEOUT_ENV]: "250",
      },
    });
    assert.equal(JSON.stringify(timeout.capabilitySet), JSON.stringify(off.capabilitySet));
    assert.equal(timeout.adm.fallback.reason, "timeout");
  } finally {
    child.kill("SIGKILL");
  }
});

test("off mode stays byte-identical to v0 shape; appendAdmDecision still accepts old records", () => {
  const off = resolveAssembly({ ...BASE, env: {} });
  assert.deepEqual(Object.keys(off).sort(), ["capabilitySet", "registry"]);
  const store = createWorkStore({ backend: "memory" });
  const rec = appendAdmDecision({
    store,
    taskId: "t-legacy",
    snapshot: off.capabilitySet,
    registry: registryDigestOf(ATOMS),
    now: 1,
  });
  assert.equal(rec.record.decision.mode, "rule");
  assert.deepEqual(validateAdmDecisionRecord(rec.record), { ok: true, errors: [] });
  const legacy = JSON.parse(JSON.stringify(rec.record));
  delete legacy.decision.mode;
  assert.deepEqual(validateAdmDecisionRecord(legacy), { ok: true, errors: [] });
  store.close();
});