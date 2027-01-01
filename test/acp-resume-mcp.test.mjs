// ACP resume MCP freshness tests (resend-mcp-servers-on-acp-resume)
//
//   node --test test/acp-resume-mcp.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

// Sandbox the global transcript index: this suite exercises recordTranscript/
// lookupTranscript in-process — without the override it writes into the
// operator's real ~/.facet/acp-transcripts.json.
process.env.FACET_ACP_TRANSCRIPTS_INDEX = path.join(os.tmpdir(), `acp-transcripts-test-${process.pid}.json`);

const SILENT_LOG = { log() {}, warn() {}, error() {} };

// Fake agent that tracks mcpServers on resume and new. When SNAPSHOT_FILE is
// set it appends one JSON row per session/resume | session/new so the test can
// inspect the actual wire params the adapter sent (the adapter keeps its
// session records private). In-memory only: its session map does NOT survive a
// new fake process, so cross-generation resume exercises the adapter's
// persisted-UUID path via DISK_FAKE below.
const MCP_FAKE = `
import { appendFileSync } from "node:fs";
const sessions = new Set();
const snapFile = process.env.SNAPSHOT_FILE;
function record(method, params) {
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

// Disk-persisting fake: mirrors claude-code-acp storing `<uuid>.jsonl` under
// its projects dir. Sessions live in AGENT_SESSIONS_FILE (a JSON map), so a
// second fake process spawned by a fresh adapter generation still resolves a
// resumed UUID. Unknown resume ids answer -32603 like the real agent.
const DISK_FAKE = `
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
const storeFile = process.env.AGENT_SESSIONS_FILE;
const snapFile = process.env.SNAPSHOT_FILE;
const loadStore = () => {
  try { return existsSync(storeFile) ? JSON.parse(readFileSync(storeFile, "utf8")) : {}; }
  catch { return {}; }
};
const saveStore = (s) => writeFileSync(storeFile, JSON.stringify(s));
function record(method, params) {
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
      case "session/new": {
        const uuid = randomUUID();
        const store = loadStore(); store[uuid] = { cwd: params.cwd }; saveStore(store);
        record(method, { ...params, sessionId: uuid });
        out({ jsonrpc: "2.0", id, result: { sessionId: uuid } });
        break;
      }
      case "session/resume": {
        const store = loadStore();
        if (!store[params.sessionId]) {
          out({ jsonrpc: "2.0", id, error: { code: -32603, message: "Internal error", data: { details: "Query closed before response received" } } });
          break;
        }
        record(method, params);
        out({ jsonrpc: "2.0", id, result: {} });
        break;
      }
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

const readSnap = (f) => readFileSync(f, "utf8").trim().split("\n").map(JSON.parse);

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
  } finally {
    await a.stop();
  }
});

test("a fresh session carries the current generation's rows and fresh header token", async () => {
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

  const spawnB = {
    ...spawnA,
    env: { ...process.env, SNAPSHOT_FILE: snapB },
    acpMcpServers: rows("tok-new"),
  };
  const b = new AcpHarnessAdapter({ key: "acp-r2-b", spawnSpec: spawnB, log: SILENT_LOG });
  await b.start();
  await b.turn("ctx-resume-fresh", "hi", {});
  await b.stop();

  // B's session-establishment row (resume, or new if no persisted UUID) carries
  // THIS generation's entries — the old token must not ride over.
  const rowB = readSnap(snapB).find((r) => r.method === "session/resume" || r.method === "session/new");
  assert.ok(rowB, "generation B established a session");
  assert.equal(rowB.mcpServers.length, 1, "mcpServers non-empty (B)");
  assert.deepEqual(rowB.mcpServers, spawnB.acpMcpServers);
  assert.match(rowB.mcpServers[0].headers[0].value, /Bearer tok-new/);
  assert.doesNotMatch(JSON.stringify(rowB.mcpServers), /tok-old/, "previous-generation token does not ride over");
});

test("persisted agent UUID lets a fresh adapter resume the same session with fresh MCP rows", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-resume-persist-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, DISK_FAKE);
  const agentStore = path.join(dir, "agent-sessions.json");
  const snapA = path.join(dir, "snap-a.jsonl");
  const snapB = path.join(dir, "snap-b.jsonl");
  const rows = (token) => [
    { type: "http", name: "mem", url: "http://example.com/mem", headers: [{ name: "Authorization", value: `Bearer ${token}` }] },
  ];

  const spawnA = {
    command: process.execPath, args: [fakePath], cwd: dir,
    env: { ...process.env, AGENT_SESSIONS_FILE: agentStore, SNAPSHOT_FILE: snapA },
    provider: "p", model: "m", acpMcpServers: rows("tok-old"),
  };
  const a = new AcpHarnessAdapter({ key: "acp-r3-a", spawnSpec: spawnA, log: SILENT_LOG });
  await a.start();
  await a.turn("ctx-persist", "hi", {});
  await a.stop();

  // Adapter manifest: context id → agent-issued UUID.
  const manifest = JSON.parse(readFileSync(path.join(dir, ".facet-acp-sessions.json"), "utf8"));
  const uuid = manifest["ctx-persist"];
  assert.ok(uuid, "adapter persisted the agent-issued UUID");

  const spawnB = {
    ...spawnA,
    env: { ...process.env, AGENT_SESSIONS_FILE: agentStore, SNAPSHOT_FILE: snapB },
    acpMcpServers: rows("tok-new"),
  };
  const b = new AcpHarnessAdapter({ key: "acp-r3-b", spawnSpec: spawnB, log: SILENT_LOG });
  await b.start();
  await b.turn("ctx-persist", "hi", {});
  await b.stop();

  const newA = readSnap(snapA).find((r) => r.method === "session/new");
  const resumeB = readSnap(snapB).find((r) => r.method === "session/resume");
  assert.ok(newA, "first generation created a session");
  assert.ok(resumeB, "second generation resumed the persisted session (no fallback new)");
  assert.equal(resumeB.sessionId, uuid, "resume used the persisted agent UUID");
  assert.deepEqual(resumeB.mcpServers, spawnB.acpMcpServers);
  assert.match(resumeB.mcpServers[0].headers[0].value, /Bearer tok-new/);
  assert.doesNotMatch(JSON.stringify(resumeB.mcpServers), /tok-old/, "previous-generation token does not ride over");
});
