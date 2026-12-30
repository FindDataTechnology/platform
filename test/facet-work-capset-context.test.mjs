// Integration tests: a card's capabilitySet now drives the actual harness
// context — openWorkHarnessSession builds a focused prompt and hands it to the
// ACP session (meta systemPrompt for claude/acp; promptPrefix for harnesses
// that ignore ACP systemPrompt meta), and the session executor records the
// mounted-context summary in evidence/facts. Cards without a capabilitySet
// keep the legacy prompt and record shape.
//
// Run: node --test test/facet-work-capset-context.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import {
  capabilityAtomsFromManifest,
  resolveCapabilitySet,
} from "../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const REPO_PACKS = path.join(REPO_ROOT, "packs");
const T0 = Date.parse("2026-12-26T00:00:00.000Z");

function proposerSnapshot() {
  const { atoms } = catalogFromPacksDir(REPO_PACKS);
  return resolveCapabilitySet({
    goal: "来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程",
    role: "proposer",
    catalog: atoms,
    permissions: [],
    budget: {},
  });
}

function harnessCard(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + 60_000).toISOString() },
    ...extra,
  };
}

function fakeSession() {
  return {
    async turn() { return { text: "ok", stopReason: "end_turn" }; },
    async stop() {},
  };
}

function specEnv(harness) {
  return {
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: ["-e", ""], harness }),
    FACET_PACKS_DIR: REPO_PACKS,
  };
}

test("openWorkHarnessSession: doubao gets focused capability prompt as promptPrefix (meta systemPrompt is ignored by that harness)", async () => {
  const snapshot = proposerSnapshot();
  const card = harnessCard("capset-doubao", { capabilitySet: snapshot });
  let captured = null;
  const opened = await openWorkHarnessSession({ id: "capset-doubao", card }, {
    env: specEnv("doubao"),
    cwd: REPO_ROOT,
    packsDir: REPO_PACKS,
    acp: {
      openAcpSession: async (args) => {
        captured = args;
        return { session: fakeSession(), agent: { harness: "doubao" }, sessionId: "sid-doubao" };
      },
    },
  });
  assert.ok(captured.systemPrompt, "systemPrompt passed to openAcpSession");
  assert.ok(captured.systemPrompt.includes(snapshot.digest));
  assert.ok(captured.systemPrompt.includes("tide-guide:tide-flow"));
  assert.ok(captured.systemPrompt.includes("tide-guide:tide-goal"));
  assert.ok(captured.systemPrompt.includes("执行约束"));
  assert.equal(opened.promptPrefix, captured.systemPrompt, "doubao gets the same prompt as promptPrefix");
  assert.equal(opened.capabilityContext.schema, "capability-context/1");
  assert.deepEqual(opened.capabilityContext.selected.slice().sort(), [
    "tide-guide:tide-explore",
    "tide-guide:tide-flow",
    "tide-guide:tide-goal",
  ]);
  assert.equal(opened.capabilityContext.skills.length, 3);
  assert.ok(opened.capabilityContext.skills.every((s) => s.injected === true));
});

test("openWorkHarnessSession: claude gets systemPrompt through ACP meta and no promptPrefix", async () => {
  const snapshot = proposerSnapshot();
  const card = harnessCard("capset-claude", { capabilitySet: snapshot });
  let captured = null;
  const opened = await openWorkHarnessSession({ id: "capset-claude", card }, {
    env: specEnv("claude"),
    cwd: REPO_ROOT,
    packsDir: REPO_PACKS,
    acp: {
      openAcpSession: async (args) => {
        captured = args;
        return { session: fakeSession(), agent: { harness: "claude" }, sessionId: "sid-claude" };
      },
    },
  });
  assert.ok(captured.systemPrompt.includes("tide-guide:tide-explore"));
  assert.equal(Object.hasOwn(opened, "promptPrefix"), false);
  assert.equal(opened.capabilityContext.digest, snapshot.digest);
});

test("openWorkHarnessSession: no capabilitySet / disabled env leaves ACP options and prompt untouched", async () => {
  let captured = null;
  const openedPlain = await openWorkHarnessSession({ id: "plain", card: harnessCard("plain") }, {
    env: specEnv("doubao"),
    cwd: REPO_ROOT,
    packsDir: REPO_PACKS,
    acp: {
      openAcpSession: async (args) => {
        captured = args;
        return { session: fakeSession(), agent: { harness: "doubao" }, sessionId: "sid-plain" };
      },
    },
  });
  assert.equal("systemPrompt" in captured, false);
  assert.equal(Object.hasOwn(openedPlain, "promptPrefix"), false);
  assert.equal(Object.hasOwn(openedPlain, "capabilityContext"), false);

  const snapshot = proposerSnapshot();
  let capturedDisabled = null;
  const openedDisabled = await openWorkHarnessSession({ id: "capset-disabled", card: harnessCard("capset-disabled", { capabilitySet: snapshot }) }, {
    env: { ...specEnv("doubao"), FACET_WORK_CAPSET_CONTEXT: "0" },
    cwd: REPO_ROOT,
    packsDir: REPO_PACKS,
    acp: {
      openAcpSession: async (args) => {
        capturedDisabled = args;
        return { session: fakeSession(), agent: { harness: "doubao" }, sessionId: "sid-disabled" };
      },
    },
  });
  assert.equal("systemPrompt" in capturedDisabled, false);
  assert.equal(Object.hasOwn(openedDisabled, "promptPrefix"), false);
  assert.equal(Object.hasOwn(openedDisabled, "capabilityContext"), false);
});

test("session harness executor: promptPrefix is prepended to turn prompt; mounted context lands in evidence/facts", async () => {
  const turns = [];
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      harness: "doubao",
      promptPrefix: "## 本次任务的能力集\nFOCUS",
      capabilityContext: {
        schema: "capability-context/1",
        digest: "sha256:ctx-test",
        goal: "g",
        role: "proposer",
        selected: ["demo-pack:alpha"],
        skills: [{ capabilityId: "demo-pack:alpha", injected: true, chars: 4, truncated: false }],
        mcp: [],
        usedChars: 4,
        budgetChars: 32000,
        promptChars: 22,
      },
      session: {
        async turn(prompt, options) {
          turns.push({ prompt, options });
          return { text: "ok", stopReason: "end_turn" };
        },
        async stop() {},
      },
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("ctx-kernel"), { now: T0 });
  const result = await engine.tick(T0 + 60_000);
  assert.equal(result.settled[0].state, "committed");
  assert.equal(turns.length, 1);
  assert.equal(turns[0].prompt, "## 本次任务的能力集\nFOCUS\n\n---\n\ndo the thing");
  assert.deepEqual(turns[0].options, { taskId: "ctx-kernel" });

  const [ev] = store.listRecords("evidence", { taskId: "ctx-kernel" });
  assert.equal(ev.evidence.evidence.capabilityContext.digest, "sha256:ctx-test");
  assert.deepEqual(ev.evidence.evidence.capabilityContext.selected, ["demo-pack:alpha"]);
  assert.equal(ev.evidence.facts.capabilityContext.digest, "sha256:ctx-test");
});

test("openWorkHarnessSession: selected MCP capability resolves a real endpoint, wires mcpServers, and keeps evidence truthful", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-mcp-int-"));
  const packsDir = path.join(root, "packs");
  fs.mkdirSync(path.join(packsDir, "demo"), { recursive: true });
  const manifest = {
    id: "demo",
    name: "demo",
    skills: [],
    capabilities: [],
    mcpServers: [{ registryName: "alpha", resolvedEndpoint: "https://mcp.example/alpha/mcp" }],
  };
  fs.writeFileSync(path.join(packsDir, "demo", "manifest.json"), JSON.stringify(manifest, null, 2));
  const snapshot = resolveCapabilitySet({
    goal: "用 alpha MCP 完成演示任务",
    catalog: capabilityAtomsFromManifest(manifest),
    required: ["demo:mcp.alpha"],
    permissions: [],
    budget: {},
  });
  assert.deepEqual(snapshot.selected.map((s) => s.id), ["demo:mcp.alpha"]);
  const credentials = path.join(root, "credentials.json");
  fs.writeFileSync(credentials, JSON.stringify({ key: "wgk-integration-secret" }));
  const card = harnessCard("capset-mcp", { capabilitySet: snapshot });
  let captured = null;
  const opened = await openWorkHarnessSession({ id: "capset-mcp", card }, {
    env: { ...specEnv("claude"), FACET_PACKS_DIR: packsDir, FACET_CREDENTIALS_PATH: credentials },
    cwd: root,
    packsDir,
    mcpCatalogFile: path.join(root, "none.json"),
    acp: {
      openAcpSession: async (args) => {
        captured = args;
        return { session: fakeSession(), agent: { harness: "claude" }, sessionId: "sid-mcp" };
      },
    },
  });
  assert.deepEqual(captured.mcpServers, [{
    type: "http",
    name: "alpha",
    url: "https://mcp.example/alpha/mcp",
    headers: [{ name: "Authorization", value: "Bearer wgk-integration-secret" }],
  }]);
  assert.ok(captured.systemPrompt.includes("### MCP 接线状态（本次 ACP 会话）"));
  assert.ok(captured.systemPrompt.includes("已接入：alpha（pack-manifest/http）"));
  assert.equal(captured.systemPrompt.includes("wgk-integration-secret"), false, "key never enters prompt");
  assert.equal(opened.capabilityContext.mcpWiring.mode, "http");
  assert.equal(opened.capabilityContext.mcpWiring.resolved[0].name, "alpha");
  assert.equal(opened.capabilityContext.mcpWiring.resolved[0].source, "pack-manifest");
  assert.deepEqual(opened.capabilityContext.mcpWiring.skipped, []);
  assert.equal(JSON.stringify(opened.capabilityContext).includes("wgk-integration-secret"), false, "key never enters evidence");

  // The kernel executor persists the wiring summary on evidence + facts.
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({ openSession: async () => opened });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card, { now: T0 });
  const result = await engine.tick(T0 + 60_000);
  assert.equal(result.settled[0].state, "committed");
  const [ev] = store.listRecords("evidence", { taskId: "capset-mcp" });
  assert.equal(ev.evidence.evidence.capabilityContext.mcpWiring.resolved[0].name, "alpha");
  assert.equal(ev.evidence.facts.capabilityContext.mcpWiring.mode, "http");
});

test("openWorkHarnessSession: verification calibrations reach the focused prompt on a command-succeeds card and still settle", async () => {
  const snapshot = proposerSnapshot();
  const calibration = {
    revisionId: "prop:verification-system:global:calibrate-acceptance",
    acceptanceGuide: "交付前必须附真实 curl 输出与退出码；禁止只写“已通过”。",
  };
  const card = harnessCard("capset-calibrated", {
    capabilitySet: snapshot,
    acceptance: [{ id: "normal-end", kind: "command-succeeds" }],
    verificationCalibrations: [calibration],
  });
  let captured = null;
  const opened = await openWorkHarnessSession({ id: "capset-calibrated", card }, {
    env: specEnv("doubao"),
    cwd: REPO_ROOT,
    packsDir: REPO_PACKS,
    acp: {
      openAcpSession: async (args) => {
        captured = args;
        return { session: fakeSession(), agent: { harness: "doubao" }, sessionId: "sid-cal" };
      },
    },
  });
  assert.ok(captured.systemPrompt.includes("### 验收校准（验证体系已应用）"));
  assert.ok(captured.systemPrompt.includes(`[验收校准 ${calibration.revisionId}] ${calibration.acceptanceGuide}`));
  assert.ok(opened.promptPrefix.includes(calibration.acceptanceGuide), "doubao carries the calibration in its prepended prompt");
  assert.deepEqual(opened.capabilityContext.calibrations, [calibration]);

  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({ openSession: async () => opened });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card, { now: T0 });
  const result = await engine.tick(T0 + 60_000);
  assert.equal(result.settled[0].state, "committed", "deterministic acceptance still passes");
  const [ev] = store.listRecords("evidence", { taskId: "capset-calibrated" });
  assert.equal(ev.verificationCalibrations.calibrations[0].revisionId, calibration.revisionId);
  assert.equal(ev.evidence.evidence.capabilityContext.calibrations[0].acceptanceGuide, calibration.acceptanceGuide);
  assert.equal(ev.evidence.facts.capabilityContext.calibrations[0].revisionId, calibration.revisionId);
});

test("session harness executor: without promptPrefix/context the prompt and evidence keep the legacy shape", async () => {
  const turns = [];
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      harness: "claude",
      session: {
        async turn(prompt, options) {
          turns.push({ prompt, options });
          return { text: "ok", stopReason: "end_turn" };
        },
        async stop() {},
      },
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("legacy-shape"), { now: T0 });
  const result = await engine.tick(T0 + 60_000);
  assert.equal(result.settled[0].state, "committed");
  assert.equal(turns[0].prompt, "do the thing");
  const [ev] = store.listRecords("evidence", { taskId: "legacy-shape" });
  assert.equal(Object.hasOwn(ev.evidence.evidence, "capabilityContext"), false);
  assert.equal(Object.hasOwn(ev.evidence.facts, "capabilityContext"), false);
});