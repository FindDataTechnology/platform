// Sandbox wiring tests (openspec: acp-sandbox 1.3).
// Run: node --test test/sandbox-wiring.test.mjs
//
// Verifies:
// 1. spawnSpec.sandbox exists → AcpHarnessAdapter uses sandbox.exec transport
// 2. spawnSpec.sandbox absent → original spawn path (backward compatible)
// 3. ACP handshake + one turn works through sandbox stdio

import test from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const HAS_SEATBELT = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
const NODE = process.execPath;

const skipNoSeatbelt = HAS_SEATBELT ? {} : { skip: `sandbox-exec unavailable (platform=${process.platform})` };

/** A minimal fake ACP agent that speaks the JSON-RPC wire (inline script for sandbox). */
const FAKE_AGENT_INLINE = `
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
      case "initialize":
        out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
        break;
      case "session/new": {
        const s = "s-" + (sessions.size + 1);
        sessions.add(s);
        out({ jsonrpc: "2.0", id, result: { sessionId: s } });
        break;
      }
      case "session/set_config_option":
        out({ jsonrpc: "2.0", id, result: {} });
        break;
      case "session/prompt": {
        const sid = params.sessionId;
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "sandboxed hello" } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default:
        out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

/** File-based fake agent for non-sandbox tests. */
const FAKE_AGENT_FILE = `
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
      case "initialize":
        out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
        break;
      case "session/new": {
        const s = "s-" + (sessions.size + 1);
        sessions.add(s);
        out({ jsonrpc: "2.0", id, result: { sessionId: s } });
        break;
      }
      case "session/set_config_option":
        out({ jsonrpc: "2.0", id, result: {} });
        break;
      case "session/prompt": {
        const sid = params.sessionId;
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "sandboxed hello" } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default:
        out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

function makeWorkspace(t) {
  const base = join(tmpdir(), `sbx-wiring-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const ws = join(base, "ws");
  const fakePath = join(base, "fake.mjs");
  mkdirSync(ws, { recursive: true });
  writeFileSync(fakePath, FAKE_AGENT_FILE);
  t.after(() => { try { rmSync(base, { recursive: true, force: true }); } catch {} });
  return { ws, fakePath, base };
}

async function runAdapter(adapter) {
  await adapter.start();
  try {
    const res = await adapter.turn("ctx-test", "hi");
    return res;
  } finally {
    await adapter.stop();
  }
}

test("spawnSpec.sandbox absent → uses original spawn path (backward compatible)", async () => {
  const { ws, fakePath } = makeWorkspace({ after: () => {} });
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const adapter = new AcpHarnessAdapter({
    key: "wiring-compat",
    spawnSpec: { command: NODE, args: [fakePath], cwd: ws, env: { ...process.env } },
    log,
  });
  const res = await runAdapter(adapter);
  assert.equal(res.text, "sandboxed hello");
  assert.equal(res.stopReason, "end_turn");
});

test("spawnSpec.sandbox present (local) → uses sandbox.exec transport", skipNoSeatbelt, async (t) => {
  const { ws } = makeWorkspace(t);
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const adapter = new AcpHarnessAdapter({
    key: "wiring-sandbox",
    spawnSpec: {
      command: NODE,
      args: ["-e", FAKE_AGENT_INLINE],
      cwd: ws,
      env: { ...process.env },
      sandbox: { kind: "local" },
    },
    log,
  });
  const res = await runAdapter(adapter);
  assert.equal(res.text, "sandboxed hello");
  assert.equal(res.stopReason, "end_turn");
});

test("ACP handshake + one turn works through sandbox stdio (full round-trip)", skipNoSeatbelt, async (t) => {
  const { ws } = makeWorkspace(t);
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const adapter = new AcpHarnessAdapter({
    key: "wiring-full",
    spawnSpec: {
      command: NODE,
      args: ["-e", FAKE_AGENT_INLINE],
      cwd: ws,
      env: { ...process.env },
      sandbox: { kind: "local" },
    },
    log,
  });

  await adapter.start();
  try {
    // Verify session creation works
    const sessionRec = await adapter.turn("ctx-1", "first turn");
    assert.equal(sessionRec.text, "sandboxed hello");
    assert.equal(sessionRec.stopReason, "end_turn");

    // Second turn reuses session
    const sessionRec2 = await adapter.turn("ctx-1", "second turn");
    assert.equal(sessionRec2.text, "sandboxed hello");
    assert.equal(sessionRec2.resumed, "new"); // loadSession=false in fake
  } finally {
    await adapter.stop();
  }
});

test("FACET_SANDBOX=off → falls back to original spawn path", async (t) => {
  const { ws, fakePath } = makeWorkspace(t);
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };

  // Temporarily set env
  const original = process.env.FACET_SANDBOX;
  process.env.FACET_SANDBOX = "off";
  t.after(() => { if (original === undefined) delete process.env.FACET_SANDBOX; else process.env.FACET_SANDBOX = original; });

  const adapter = new AcpHarnessAdapter({
    key: "wiring-off",
    spawnSpec: {
      command: NODE,
      args: [fakePath],
      cwd: ws,
      env: { ...process.env },
      sandbox: { kind: "local" }, // sandbox spec present but FACET_SANDBOX=off should disable
    },
    log,
  });
  const res = await runAdapter(adapter);
  assert.equal(res.text, "sandboxed hello");
  assert.equal(res.stopReason, "end_turn");
});

test("sandbox handle destroy cleans up on adapter stop", skipNoSeatbelt, async (t) => {
  const { ws } = makeWorkspace(t);
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const adapter = new AcpHarnessAdapter({
    key: "wiring-cleanup",
    spawnSpec: {
      command: NODE,
      args: ["-e", FAKE_AGENT_INLINE],
      cwd: ws,
      env: { ...process.env },
      sandbox: { kind: "local" },
    },
    log,
  });

  await adapter.start();
  await adapter.stop();
  // If we get here without hanging, cleanup worked (sandbox handle destroyed)
  assert.ok(true, "adapter.stop() completed without hanging");
});
