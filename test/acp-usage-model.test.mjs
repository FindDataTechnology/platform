// ACP usage metering + model recording tests (meter-acp-turns-truthfully + record-model-on-turn-records)
//
//   node --test test/acp-usage-model.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const SILENT_LOG = { log() {}, warn() {}, error() {} };

// Fake agent that sends res.usage (billing tokens) on session/prompt
const BILLING_FAKE = `
const sessions = new Set();
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
let buf = "";
process.stdin.on("data", async (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) continue;
    const { id, method, params } = m;
    switch (method) {
      case "initialize": out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }); break;
      case "session/new": { const s = "s-" + (sessions.size + 1); sessions.add(s); out({ jsonrpc: "2.0", id, result: { sessionId: s } }); break; }
      case "session/set_config_option": out({ jsonrpc: "2.0", id, result: {} }); break;
      case "session/prompt":
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", used: 12000, size: 200000 } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { totalTokens: 1500, inputTokens: 1200, outputTokens: 300 } } });
        break;
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

test("ACP turn returns res.usage as billing usage, not context window", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-m-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, BILLING_FAKE);
  const a = new AcpHarnessAdapter({
    key: "acp-m",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env }, provider: "p", model: "m" },
    log: SILENT_LOG,
  });
  await a.start();
  try {
    const res = await a.turn("ctx-1", "hi", {});
    assert.ok(res.usage, "usage must be present");
    assert.equal(res.usage.totalTokens, 1500, "billing usage comes from res.usage");
    assert.equal(res.usage.inputTokens, 1200, "input tokens from res.usage");
    assert.equal(res.usage.outputTokens, 300, "output tokens from res.usage");
    // contextWindow is separate
    assert.ok(res.contextWindow, "contextWindow must be present");
    assert.equal(res.contextWindow.used, 12000, "context window used from usage_update");
    assert.equal(res.contextWindow.size, 200000, "context window size from usage_update");
  } finally {
    await a.stop();
  }
});

test("ACP turn without res.usage: usage is null, contextWindow still collected", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-m2-"));
  const noUsageFake = `
const sessions = new Set();
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) continue;
    const { id, method, params } = m;
    switch (method) {
      case "initialize": out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }); break;
      case "session/new": { const s = "s-" + (sessions.size + 1); sessions.add(s); out({ jsonrpc: "2.0", id, result: { sessionId: s } }); break; }
      case "session/set_config_option": out({ jsonrpc: "2.0", id, result: {} }); break;
      case "session/prompt":
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", used: 500, size: 100000 } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;
  const fakePath = path.join(dir, "no-usage.mjs");
  writeFileSync(fakePath, noUsageFake);
  const a = new AcpHarnessAdapter({
    key: "acp-m2",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env }, provider: "p", model: "m" },
    log: SILENT_LOG,
  });
  await a.start();
  try {
    const res = await a.turn("ctx-1", "hi", {});
    assert.equal(res.usage, null, "no res.usage → usage null");
    assert.ok(res.contextWindow, "contextWindow still collected from usage_update");
  } finally {
    await a.stop();
  }
});

test("ACP turn harvests chunk _meta.usage when prompt response omits usage (qwen bridge shape)", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-m4-"));
  const chunkUsageFake = `
const sessions = new Set();
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) continue;
    const { id, method, params } = m;
    switch (method) {
      case "initialize": out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }); break;
      case "session/new": { const s = "s-" + (sessions.size + 1); sessions.add(s); out({ jsonrpc: "2.0", id, result: { sessionId: s } }); break; }
      case "session/set_config_option": out({ jsonrpc: "2.0", id, result: {} }); break;
      case "session/prompt":
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "就绪" }, _meta: { usage: { inputTokens: 12772, outputTokens: 24, totalTokens: 12796, cachedReadTokens: 2880 } } } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", used: 12772, size: 1000000 } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;
  const fakePath = path.join(dir, "chunk-usage.mjs");
  writeFileSync(fakePath, chunkUsageFake);
  const a = new AcpHarnessAdapter({
    key: "acp-m4",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env }, provider: "p", model: "m" },
    log: SILENT_LOG,
  });
  await a.start();
  try {
    const res = await a.turn("ctx-1", "hi", {});
    assert.ok(res.usage, "chunk _meta.usage must surface as billing usage");
    assert.equal(res.usage.totalTokens, 12796, "total tokens from chunk usage");
    assert.equal(res.usage.inputTokens, 12772, "input tokens from chunk usage");
    assert.equal(res.usage.outputTokens, 24, "output tokens from chunk usage");
    assert.ok(res.contextWindow, "contextWindow still collected separately");
    assert.equal(res.contextWindow.used, 12772, "context window used from usage_update, not billing usage");
  } finally {
    await a.stop();
  }
});

test("ACP turn returns model info from setModel success", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-m3-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, BILLING_FAKE);
  const a = new AcpHarnessAdapter({
    key: "acp-m3",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env }, provider: "anthropic", model: "claude-sonnet-4-5" },
    log: SILENT_LOG,
  });
  await a.start();
  try {
    const res = await a.turn("ctx-1", "hi", {});
    assert.ok(res.model, "model must be present");
    assert.equal(res.model.model, "claude-sonnet-4-5", "model from declaration");
    assert.equal(res.model.fromDeclaration, true, "modelFromDeclaration=true");
  } finally {
    await a.stop();
  }
});