// facet/cli/work-session.mjs — pack + role context for a work/duty session
// (openspec: facet-work-duty-executor 1.1).
//
// The observable contract is the WIRE, not an internal object: these tests run
// the real `openWorkHarnessSession` → real `openAcpSession` → real ACP stdio
// adapter against a fake ACP agent that records the exact `session/new` params.
// So "the pack persona reached the session" means `_meta.systemPrompt.append`
// carried it, and "the pack MCP reached the session" means a row appeared in
// `mcpServers` — no test-only plumbing in between.
//
// Offline: the fake agent speaks ACP over stdio (no network, no model, no
// credentials — the FACET_WORK_ACP_SPEC path uses the neutral credential).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openWorkHarnessSession } from "./work-session.mjs";

function tmpDir(prefix = "facet-work-session-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// A minimal ACP agent: initialize / session/new / session/prompt, recording the
// session/new params so the test can assert what actually crossed the wire.
function writeFakeAgent(dir, capturePath) {
  const file = path.join(dir, "fake-agent.mjs");
  fs.writeFileSync(file, `#!${process.execPath}
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const CAP = ${JSON.stringify(capturePath)};
const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
  if (msg.method === "session/new") {
    writeFileSync(CAP, JSON.stringify(msg.params || {}));
    return out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-duty-session" } });
  }
  if (msg.method === "session/prompt") {
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-duty-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    return out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
  out({ jsonrpc: "2.0", id: msg.id, result: {} });
});
`, { mode: 0o755 });
  return file;
}

function writePack(dir, { agents, mcpServers = [] }) {
  const packDir = path.join(dir, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack",
    name: "值守包",
    version: "1.0.0",
    agents,
    skills: [],
    mcpServers,
  }, null, 2));
  return packDir;
}

// A clean env: no host role token / MCP obligations, so the pack rows are the
// only rows and the assertion is about THIS change, not platform wiring.
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "FACET_ACP_BIN",
    "FACET_WORK_ACP_SPEC",
    "FACET_MCP_OBLIGATIONS",
    "FACET_MEMORY_TOKEN",
    "FACET_MEMORY_MCP_URL",
    "FACET_LIBRARY_MCP_SCRIPT",
    "YONGYI_TOKEN",
    "YONGYI_URL",
  ]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("YONGYI_TOKEN_")) delete env[key];
  return { ...env, ...extra };
}

async function openWithPack({ dir, capture, packRef, agentId, mcpKey = null }) {
  const fake = writeFakeAgent(dir, capture);
  const env = cleanEnv({
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness: "acp" }),
  });
  const task = { id: "duty-card-1", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
  const opened = await openWorkHarnessSession(task, {
    env,
    cwd: dir,
    pack: packRef,
    agent: agentId,
    mcpKey,
  });
  return { opened, env };
}

// The ACP adapter is lazy: the handshake (initialize + session/new) happens on
// the first turn, so a test that wants to assert the wire must take one turn.
async function openAndTurn(args) {
  const { opened, env } = await openWithPack(args);
  const turn = await opened.session.turn("值守回合", { taskId: "duty-card-1" });
  return { opened, env, turn };
}

test("work-session: no pack → session/new carries no persona and no extra MCP rows (unchanged behaviour)", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  try {
    const open = await openAndTurn({ dir, capture, packRef: null, agentId: null });
    try {
      assert.equal(open.opened.harness, "acp");
      assert.equal(open.opened.pack, undefined, "no pack context returned for a plain harness card");
      assert.equal(open.opened.mcp, undefined);
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.equal(params.cwd, dir);
    assert.deepEqual(params.mcpServers, [], "no pack = no MCP rows");
    assert.equal(params._meta?.systemPrompt?.append, undefined, "no pack = no injected persona");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: pack + role → session/new carries the role persona (_meta.systemPrompt.append) and the pack MCP rows", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, {
    agents: [
      { id: "planner", name: "值守规划岗", persona: "你是值守规划岗：只读巡检，只输出 JSON 判词。" },
      { id: "strategist", name: "值守策略岗", persona: "你是值守策略岗。" },
    ],
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: packDir, agentId: "planner" });
    try {
      assert.equal(open.opened.pack.agent.id, "planner");
      assert.equal(open.opened.pack.id, "duty-pack");
      assert.equal(open.opened.mcp.mode, "http");
      assert.deepEqual(open.opened.mcp.rows, ["legal"]);
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.match(params._meta?.systemPrompt?.append ?? "", /值守规划岗/, "persona rode _meta.systemPrompt.append");
    assert.match(params._meta?.systemPrompt?.append ?? "", /只输出 JSON 判词/);
    const legal = params.mcpServers.filter((r) => r.name === "legal");
    assert.equal(legal.length, 1, "the pack's MCP row reached session/new");
    assert.deepEqual(legal[0], { type: "http", name: "legal", url: "https://mcp.example/legal", headers: [] },
      "mcpKey=null → no bearer header (the key is never invented here)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: the MCP bearer key rides only in the Authorization header when one is supplied", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, {
    agents: [{ id: "planner", persona: "你是值守规划岗。" }],
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: packDir, agentId: "planner", mcpKey: "wgk-duty-key" });
    await open.opened.session.stop();
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    const legal = params.mcpServers.find((r) => r.name === "legal");
    assert.deepEqual(legal.headers, [{ name: "Authorization", value: "Bearer wgk-duty-key" }]);
    assert.equal(JSON.stringify(params._meta).includes("wgk-duty-key"), false, "the key never leaks into the prompt");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: an unknown role refuses before any session is opened (no spawn, no packet)", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, { agents: [{ id: "planner", persona: "你是值守规划岗。" }] });
  try {
    await assert.rejects(
      () => openWithPack({ dir, capture, packRef: packDir, agentId: "ghost" }),
      /ghost|no such|没有/,
    );
    assert.equal(fs.existsSync(capture), false, "a bad role must not reach session/new");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
