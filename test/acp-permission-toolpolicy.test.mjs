// ACP permission policy — adapter-level toolPolicy observability tests
// (gate-acp-tool-permissions-by-policy 3.1)
//
// The pure decide() branches are covered by test/acp-permission-policy.test.mjs.
// This file pins the adapter-side contract that unit tests cannot reach:
//
//   * policy installed + agent issues no session/request_permission ⇒ the turn
//     result carries `toolPolicy = { enforced: false, reason }` so the reader
//     knows the policy never fired (the agent binary never asked);
//   * policy installed + a request was seen ⇒ `toolPolicy = { enforced: true }`,
//     and the deny/allow outcome rides the inbound request's reply;
//   * adapter with NO policy injected ⇒ no toolPolicy field (legacy env path
//     stays untouched).
//
//   node --test test/acp-permission-toolpolicy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { decide, policyContext } from "../agent-runner/acp-permission-policy.js";

const SILENT_LOG = { log() {}, warn() {}, error() {} };
const DENIED = ["glob", "grep", "read", "bash", "terminal_open", "terminal_send", "cua", "session_search"];

// Fake ACP agent. MODE via env FAKE_PERM_MODE:
//   "none" — answer the prompt without asking for permission;
//   "ask"  — issue one session/request_permission for `bash`/`execute`, park
//            on the verdict, and encode the outcome in the assistant chunk so
//            the test can read deny vs allow off the turn result text.
const FAKE = `
const sessions = new Set();
const parked = new Map();
const mode = process.env.FAKE_PERM_MODE || "none";
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
let buf = "";
process.stdin.on("data", async (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) {
      const r = parked.get(m.id);
      if (r) { parked.delete(m.id); r(m.result || m.error); }
      continue;
    }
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
        let verdict = "no-request";
        if (mode === "ask") verdict = await ask(params);
        if (mode === "ask-real") {
          // Real claude-code-acp 0.16.2 wire shape (runner sha-1f90c40):
          // request_permission carries only { toolCallId, rawInput, title }.
          // Optionally precede it with the tool_call notification that carries
          // kind — the adapter must recover identity from either source.
          if (process.env.FAKE_EMIT_UPDATE === "1") {
            out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc-real", title: "\u0060printf hi\u0060", kind: "execute", status: "pending" } } });
          }
          verdict = await new Promise((resolve) => {
            const rid = 990;
            parked.set(rid, (res) => {
              const o = res && res.outcome ? res.outcome : {};
              resolve(o.outcome === "selected" ? "selected:" + o.optionId : String(o.outcome || "none"));
            });
            out({ jsonrpc: "2.0", id: rid, method: "session/request_permission", params: {
              sessionId: params.sessionId,
              options: [
                { kind: "allow_always", name: "Always Allow", optionId: "allow_always" },
                { kind: "allow_once", name: "Allow", optionId: "allow" },
                { kind: "reject_once", name: "Reject", optionId: "reject" },
              ],
              toolCall: { toolCallId: "tc-real", rawInput: { command: "printf hi" }, title: "\u0060printf hi\u0060" },
            } });
          });
        }
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "verdict:" + verdict } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default:
        out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
function ask(params) {
  return new Promise((resolve) => {
    const rid = 900 + parked.size;
    parked.set(rid, (res) => {
      const o = res && res.outcome ? res.outcome : {};
      resolve(o.outcome === "selected" ? "selected:" + o.optionId : String(o.outcome || "none"));
    });
    out({ jsonrpc: "2.0", id: rid, method: "session/request_permission", params: {
      sessionId: params.sessionId,
      options: [
        { kind: "allow_always", name: "Always Allow", optionId: "allow_always" },
        { kind: "allow_once", name: "Allow", optionId: "allow" },
        { kind: "reject_once", name: "Reject", optionId: "reject" },
      ],
      toolCall: { toolCallId: "tc-1", name: "bash", kind: "execute", title: "bash" },
    } });
  });
}
`;

async function withAdapter({ publicFacing, mode, withPolicy, emitUpdate = false }, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-tp-"));
  const fakePath = path.join(dir, "fake-perm-agent.mjs");
  writeFileSync(fakePath, FAKE);
  const policyCtx = policyContext({ public_facing: publicFacing, mcpTools: null }, DENIED, false);
  const adapter = new AcpHarnessAdapter({
    key: "acp-tp",
    spawnSpec: {
      command: process.execPath,
      args: [fakePath],
      cwd: dir,
      env: { ...process.env, FAKE_PERM_MODE: mode, ...(emitUpdate ? { FAKE_EMIT_UPDATE: "1" } : {}) },
      provider: "p",
      model: "m",
    },
    log: SILENT_LOG,
    ...(withPolicy ? { permissionPolicy: { decide }, policyContext: policyCtx } : {}),
  });
  await adapter.start();
  try {
    return await fn(adapter);
  } finally {
    await adapter.stop();
  }
}

test("policy installed, no request_permission ⇒ toolPolicy.enforced=false with a readable reason", async () => {
  await withAdapter({ publicFacing: true, mode: "none", withPolicy: true }, async (a) => {
    const res = await a.turn("ctx-1", "hi", {});
    assert.ok(res.toolPolicy, "toolPolicy must be attached when a policy is installed");
    assert.equal(res.toolPolicy.enforced, false, "policy never fired → enforced=false");
    assert.equal(typeof res.toolPolicy.reason, "string", "reason must be a readable string");
    assert.ok(res.toolPolicy.reason.length > 0, "reason must not be empty");
    assert.match(res.toolPolicy.reason, /permission request/i);
  });
});

test("public-facing bash request ⇒ denied (cancelled), toolPolicy.enforced=true", async () => {
  await withAdapter({ publicFacing: true, mode: "ask", withPolicy: true }, async (a) => {
    const res = await a.turn("ctx-2", "run bash", {});
    assert.match(String(res.text ?? ""), /cancelled/, "public-facing bash is answered cancelled");
    assert.ok(res.toolPolicy, "toolPolicy must be attached");
    assert.equal(res.toolPolicy.enforced, true, "a request was seen → policy fired");
  });
});

test("non-public bash request ⇒ allowed (selected), toolPolicy.enforced=true", async () => {
  await withAdapter({ publicFacing: false, mode: "ask", withPolicy: true }, async (a) => {
    const res = await a.turn("ctx-3", "run bash", {});
    assert.match(String(res.text ?? ""), /selected/, "private bash is answered with an allow option");
    assert.ok(res.toolPolicy, "toolPolicy must be attached");
    assert.equal(res.toolPolicy.enforced, true, "a request was seen → policy fired");
  });
});

test("adapter without policy ⇒ no toolPolicy field (legacy env path untouched)", async () => {
  await withAdapter({ publicFacing: true, mode: "none", withPolicy: false }, async (a) => {
    const res = await a.turn("ctx-4", "hi", {});
    assert.equal(Object.prototype.hasOwnProperty.call(res, "toolPolicy"), false, "no injected policy → legacy env path, no toolPolicy");
  });
});

test("real-wire shape: title-only request + tool_call update ⇒ public-facing denied", async () => {
  await withAdapter({ publicFacing: true, mode: "ask-real", withPolicy: true, emitUpdate: true }, async (a) => {
    const res = await a.turn("ctx-real-1", "run printf hi", {});
    assert.match(String(res.text ?? ""), /cancelled/, "title-only bash must be answered cancelled");
    assert.equal(res.toolPolicy.enforced, true);
  });
});

test("real-wire shape: title-only request without any update ⇒ still denied (title heuristic)", async () => {
  await withAdapter({ publicFacing: true, mode: "ask-real", withPolicy: true, emitUpdate: false }, async (a) => {
    const res = await a.turn("ctx-real-2", "run printf hi", {});
    assert.match(String(res.text ?? ""), /cancelled/, "title heuristic must catch a bare `cmd` title");
    assert.equal(res.toolPolicy.enforced, true);
  });
});
