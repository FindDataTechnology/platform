// tide-turn-convergence 3.2 — unknown stream-json / session-update subtypes are
// skipped silently; the per-line `Unexpected case` noise the agent prints for
// them must not be amplified into the runner log, and known events must keep
// their exact behaviour.
//   node --test test/acp-stream-subtypes.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter, acpStderrNoise } from "../agent-runner/harness/acp.js";

const FAKE = `
const sessions = new Set();
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
function err(s) { process.stderr.write(s + "\\n"); }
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
      case "session/prompt": {
        const sid = params.sessionId;
        // The unknown subtype the SDK emits and the bridge does not map.
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "thinking_tokens", tokens: 41 } } });
        // The agent's own per-line noise on stderr (claude-code-acp utils.js:81).
        err('Unexpected case: {"type":"system","subtype":"thinking_tokens","session_id":"abc"}');
        err('Unexpected case: {"type":"system","subtype":"thinking_tokens","session_id":"abc"}');
        err("progress: reading repo");
        // Known events must keep working unchanged.
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", kind: "read", rawInput: { path: "a.js" } } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "text", text: "a.js" }] } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello " } } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 120, size: 200 } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("3.2 未知 subtype 静默：无逐行 Unexpected case，已知事件/文本/stopReason 不变", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-subtype-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, FAKE);
  const logs = [];
  const log = {
    log: (m) => logs.push({ level: "log", msg: String(m) }),
    warn: (m) => logs.push({ level: "warn", msg: String(m) }),
    error: (m) => logs.push({ level: "error", msg: String(m) }),
  };
  const adapter = new AcpHarnessAdapter({
    key: "subtype-test",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env } },
    log,
  });
  await adapter.start();
  const events = [];
  try {
    const res = await adapter.turn("ctx-1", "hi", { onEvent: (e) => events.push(e) });
    assert.equal(res.text, "hello world", "known text chunks are untouched by unknown kinds");
    assert.equal(res.stopReason, "end_turn");
    assert.deepEqual(res.contextWindow, { used: 120, size: 200 }, "usage_update still maps to the context window");

    // stderr is a separate pipe: let the reader drain before asserting counts.
    for (let i = 0; i < 20 && Object.keys(adapter.agentNoiseCounts()).length === 0; i += 1) await sleep(25);
    assert.deepEqual(adapter.ignoredUpdateKinds(), { thinking_tokens: 1 });
    assert.deepEqual(adapter.agentNoiseCounts(), { "system.thinking_tokens": 2 });

    const noiseLines = logs.filter((l) => l.msg.includes("Unexpected case"));
    assert.equal(noiseLines.length, 0, "no per-line Unexpected case may reach the runner log");
    const summaries = logs.filter((l) => l.msg.includes("agent skipped unsupported stream-json system.thinking_tokens"));
    assert.equal(summaries.length, 1, "one summary per noise kind, then counts only");
    assert.equal(logs.filter((l) => l.msg.includes("progress: reading repo")).length, 1, "other stderr still forwards");

    assert.deepEqual(events.map((e) => e.type).sort(), ["tool_call", "tool_result"]);
    assert.equal(events.find((e) => e.type === "tool_result").resultText, "a.js");
    assert.equal(events.find((e) => e.type === "tool_call").toolName, "Read");
  } finally {
    await adapter.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("3.2 acpStderrNoise：只认 system 消息的 Unexpected case，其余原样放行", () => {
  assert.deepEqual(acpStderrNoise('Unexpected case: {"type":"system","subtype":"thinking_tokens"}'), {
    kind: "system.thinking_tokens",
  });
  assert.equal(acpStderrNoise('Unexpected case: {"type":"result","subtype":"success"}'), null, "result drift is not benign noise");
  assert.equal(acpStderrNoise("Unexpected case: not json"), null);
  assert.equal(acpStderrNoise("Bash failed: exit 1"), null, "a real error is never swallowed");
});
