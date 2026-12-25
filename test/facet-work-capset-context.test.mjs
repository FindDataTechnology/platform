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
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import { resolveCapabilitySet } from "../packages/facet-kernel/src/capability-assembly.js";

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