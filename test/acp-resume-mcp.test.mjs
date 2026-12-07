// ACP resume MCP freshness tests (resend-mcp-servers-on-acp-resume)
//
//   node --test test/acp-resume-mcp.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const SILENT_LOG = { log() {}, warn() {}, error() {} };

// Fake agent that tracks mcpServers on resume and new. When SNAPSHOT_FILE is
// set it appends one JSON row per session/resume | session/new so the test can
// inspect the actual wire params the adapter sent (the adapter keeps its
// session records private).
const MCP_FAKE = `
import { appendFileSync } from "node:fs";
const sessions = new Set();
const mcpSnapshots = new Map();
const snapFile = process.env.SNAPSHOT_FILE;
function record(method, params) {
  mcpSnapshots.set(params?.sessionId ?? ("s-" + sessions.size), params?.mcpServers ?? null);
  if (snapFile) appendFileSync(snapFile, JSON.stringify({ method, sessionId: params?.sessionId, mcpServers: params?.mcpServers ?? null }) + "\\n");
}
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
      case "initialize": out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }); break;
      case "session/resume":
        record(method, params);
        out({ jsonrpc: "2.0", id, result: {} });
        break;
      case "session/new":
        record(method, params);
        out({ jsonrpc: "2.0", id, result: { sessionId: "s-" + (sessions.size + 1) } });
        break;
      case "session/set_config_option": out({ jsonrpc: "2.0", id, result: {} }); break;
      case "session/prompt":
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

test("ACP resume carries mcpServers from spawnSpec", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-r-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, MCP_FAKE);
  const mcpServers = [
    { type: "http", name: "server1", url: "http://example.com/mcp", headers: [{ name: "Authorization", value: "Bearer tok1" }] },
    { type: "http", name: "server2", url: "http://example.com/mcp2", headers: [{ name: "Authorization", value: "Bearer tok2" }] },
  ];
  const a = new AcpHarnessAdapter({
    key: "acp-r1",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env }, provider: "p", model: "m", acpMcpServers: mcpServers },
    log: SILENT_LOG,
  });
  await a.start();
  try {
    const res = await a.turn("ctx-1", "hi", {});
    assert.ok(res.text, "turn completed");
    // The adapter's #ensureSession should have sent mcpServers to resume
    // We can't directly check the wire, but the fake agent stores them.
    // Instead, verify the adapter doesn't throw and completes.
  } finally {
    await a.stop();
  }
});

test("resume forwards the current generation's mcpServers with its fresh header token", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-r-fresh-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, MCP_FAKE);
  const rows = (token) => [
    { type: "http", name: "server1", url: "http://example.com/mcp", headers: [{ name: "Authorization", value: `Bearer ${token}` }] },
  ];
  const snapA = path.join(dir, "snap-a.jsonl");
  const snapB = path.join(dir, "snap-b.jsonl");

  const spawnA = {
    command: process.execPath, args: [fakePath], cwd: dir,
    env: { ...process.env, SNAPSHOT_FILE: snapA },
    provider: "p", model: "m", acpMcpServers: rows("tok-old"),
  };
  const a = new AcpHarnessAdapter({ key: "acp-r2-a", spawnSpec: spawnA, log: SILENT_LOG });
  await a.start();
  await a.turn("ctx-resume-fresh", "hi", {});
  await a.stop();

  // Second generation: a fresh adapter resumes the same context id with the
  // rotated rows. The resume body must carry THIS generation's entries — the
  // old token must not ride over from the previous process.
  const spawnB = {
    ...spawnA,
    env: { ...process.env, SNAPSHOT_FILE: snapB },
    acpMcpServers: rows("tok-new"),
  };
  const b = new AcpHarnessAdapter({ key: "acp-r2-b", spawnSpec: spawnB, log: SILENT_LOG });
  await b.start();
  await b.turn("ctx-resume-fresh", "hi", {});
  await b.stop();

  const readSnap = (f) => readFileSync(f, "utf8").trim().split("\n").map(JSON.parse);
  const resumeA = readSnap(snapA).find((r) => r.method === "session/resume");
  const resumeB = readSnap(snapB).find((r) => r.method === "session/resume");

  // Resume carries a non-empty mcpServers array (not omitted, not an empty list).
  assert.ok(resumeA, "generation A sent a session/resume");
  assert.ok(resumeB, "generation B sent a session/resume");
  assert.equal(resumeA.mcpServers.length, 1, "resume mcpServers non-empty (A)");
  assert.equal(resumeB.mcpServers.length, 1, "resume mcpServers non-empty (B)");

  // B's resume body equals the current-generation spawnSpec rows, headers included.
  assert.deepEqual(resumeB.mcpServers, spawnB.acpMcpServers);
  assert.match(resumeB.mcpServers[0].headers[0].value, /Bearer tok-new/);
  assert.doesNotMatch(JSON.stringify(resumeB.mcpServers), /tok-old/, "previous-generation token does not ride over");

  // Control: A's own resume carried the then-current token, so the two generations differ.
  assert.match(resumeA.mcpServers[0].headers[0].value, /Bearer tok-old/);
});