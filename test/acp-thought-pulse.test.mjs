// ACP thought-pulse + cancelTurn tests (agent-session-supervisor 3.1 / 3.2 / 3.4 / 3.5)
//
//   node --test test/acp-thought-pulse.test.mjs
//
// Pins the two signals the session supervisor depends on:
//   · onPulse fires for agent_thought_chunk / tool_call / plan — and thought
//     text NEVER enters the answer text.
//   · cancelTurn sends session/cancel to a known agent session and refuses an
//     unknown one by name; capabilities() honestly reports resume/reset.
//
// The agent is a real child process (test/fixtures/pulse-acp-agent.mjs) over
// real stdio — no mocked JSON-RPC.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const SILENT_LOG = { log() {}, warn() {}, error() {} };
const FIXTURE = fileURLToPath(new URL("./fixtures/pulse-acp-agent.mjs", import.meta.url));

function adapter(dir) {
  return new AcpHarnessAdapter({
    key: "acp-pulse",
    spawnSpec: { command: process.execPath, args: [FIXTURE], cwd: dir, env: { ...process.env }, provider: "p", model: "m" },
    log: SILENT_LOG,
  });
}

test("3.1 onPulse fires for thought/tool/plan; thought text never enters the answer", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-pulse-"));
  const a = adapter(dir);
  await a.start();
  try {
    const pulses = [];
    const deltas = [];
    const res = await a.turn("ctx-1", "hi", {
      onPulse: (src) => pulses.push(src),
      onDelta: (d) => deltas.push(d),
    });
    assert.equal(res.text, "ANSWER", "only the message chunk is answer text");
    assert.ok(!res.text.includes("THINKING_HARD"), "thought text must NOT enter text_acc");
    assert.ok(pulses.includes("thought"), `expected a thought pulse, got ${JSON.stringify(pulses)}`);
    assert.ok(pulses.includes("tool"), `expected a tool pulse, got ${JSON.stringify(pulses)}`);
    assert.ok(pulses.includes("plan"), `expected a plan pulse, got ${JSON.stringify(pulses)}`);
    assert.deepEqual(deltas, ["ANSWER"]);
  } finally {
    await a.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("3.2 cancelTurn: known session sends session/cancel; unknown is a named refusal", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-cancel-"));
  const a = adapter(dir);
  await a.start();
  try {
    await a.turn("ctx-1", "hi", {}); // establishes the agent-side session record
    const okRes = await a.cancelTurn("ctx-1");
    assert.equal(okRes.ok, true);
    assert.equal(okRes.sent, "session/cancel");
    const unknown = await a.cancelTurn("nope");
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, "session_not_found");
  } finally {
    await a.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("3.4 capabilities honestly report resume/reset for the ACP adapter", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-caps-"));
  const a = adapter(dir);
  await a.start();
  try {
    const caps = a.capabilities();
    assert.equal(caps.resume, true);
    assert.equal(caps.reset, true);
    assert.equal(caps.cancel, true);
    assert.equal(typeof a.cancelTurn, "function");
    assert.equal(typeof a.releaseSession, "function");
  } finally {
    await a.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
