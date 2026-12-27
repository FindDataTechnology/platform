// session/new transient retry test: doubao 2.41.1 intermittently answers
// session/new with -32603 "invalid argument" (native ShellError from account
// storage) or a getDeviceInfo 2s timeout when many ACP processes boot at once.
// Those clear with a short backoff; a -32602 schema error must NOT be retried.
//   node --test test/acp-session-new-retry.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter, parseRetryDelays } from "../agent-runner/harness/acp.js";

const FAKE = `
import { appendFileSync } from "node:fs";
const logFile = process.env.CALL_LOG_FILE;
const mode = process.env.FAIL_MODE || "invalid";
let newCalls = 0;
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
    if (logFile) appendFileSync(logFile, method + "\\n");
    if (method === "initialize") {
      out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
    } else if (method === "session/new") {
      newCalls += 1;
      if (mode === "invalid" && newCalls <= 2) {
        out({ jsonrpc: "2.0", id, error: { code: -32603, message: "\\"invalid argument\\"" } });
      } else if (mode === "badparams") {
        out({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params" } });
      } else if (mode === "device" && newCalls === 1) {
        out({ jsonrpc: "2.0", id, error: { code: -32603, message: "Unable to obtain the device ID: getDeviceInfo did not respond within 2000 ms." } });
      } else {
        out({ jsonrpc: "2.0", id, result: { sessionId: "s-" + newCalls } });
      }
    } else if (method === "session/set_config_option") {
      out({ jsonrpc: "2.0", id, result: {} });
    } else if (method === "session/prompt") {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
      out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    } else {
      out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

const quietLog = () => {
  const warnings = [];
  return { log() {}, error() {}, warn: (msg) => warnings.push(String(msg)), warnings };
};

async function runCase(mode) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-new-retry-"));
  const fakePath = path.join(dir, "fake.mjs");
  const callLog = path.join(dir, "calls.log");
  writeFileSync(fakePath, FAKE);
  writeFileSync(callLog, "");
  const log = quietLog();
  const adapter = new AcpHarnessAdapter({
    key: "new-retry-test",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env, CALL_LOG_FILE: callLog, FAIL_MODE: mode } },
    log,
    sessionNewRetryDelaysMs: [2, 2],
  });
  await adapter.start();
  try {
    const res = await adapter.turn("ctx-1", "hi");
    return { res, log, calls: readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean) };
  } finally {
    await adapter.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

test("parseRetryDelays parses comma list and keeps undefined on garbage", () => {
  assert.deepEqual(parseRetryDelays("250,900"), [250, 900]);
  assert.deepEqual(parseRetryDelays(""), []);
  assert.equal(parseRetryDelays("abc"), undefined);
  assert.equal(parseRetryDelays(undefined), undefined);
});

test("session/new retries transient -32603 invalid argument and succeeds", async () => {
  const { res, log, calls } = await runCase("invalid");
  assert.equal(res.text, "ok");
  assert.equal(calls.filter((m) => m === "session/new").length, 3);
  assert.equal(log.warnings.filter((w) => w.includes("session/new transient failure")).length, 2);
});

test("session/new retries getDeviceInfo burst timeout", async () => {
  const { res, calls } = await runCase("device");
  assert.equal(res.text, "ok");
  assert.equal(calls.filter((m) => m === "session/new").length, 2);
});

test("session/new does not retry -32602 invalid params", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-new-noretry-"));
  const fakePath = path.join(dir, "fake.mjs");
  const callLog = path.join(dir, "calls.log");
  writeFileSync(fakePath, FAKE);
  writeFileSync(callLog, "");
  const adapter = new AcpHarnessAdapter({
    key: "new-noretry-test",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env, CALL_LOG_FILE: callLog, FAIL_MODE: "badparams" } },
    log: quietLog(),
    sessionNewRetryDelaysMs: [2, 2],
  });
  await adapter.start();
  try {
    await assert.rejects(
      () => adapter.turn("ctx-1", "hi"),
      (err) => {
        assert.equal(err.code, -32602);
        assert.equal(err.acpMethod, "session/new");
        return true;
      },
    );
    const calls = readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean);
    assert.equal(calls.filter((m) => m === "session/new").length, 1);
  } finally {
    await adapter.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});