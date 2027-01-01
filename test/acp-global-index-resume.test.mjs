// Cross-cwd resume through the GLOBAL transcript index.
//
// Regression for 2027-01-01: `#ensureSession` read the global index but fed
// the adapter CONTEXT id (facet-acp-…) back into session/load instead of the
// AGENT-ISSUED uuid that recordTranscript() stored under `jsonlPath`. The load
// named no agent-side session, failed, and the adapter silently fell through
// to session/new — a brand-new ACP session with an empty conversation
// (observed on bl-mobile-control-plane-tier2: quota continue → session/load of
// the context id failed → session/new → "ACP session/new The requested …").
//
//   node --test test/acp-global-index-resume.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter, lookupTranscript } from "../agent-runner/harness/acp.js";

const SILENT_LOG = { log() {}, warn() {}, error() {} };

const FAKE = `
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
  if (snapFile) appendFileSync(snapFile, JSON.stringify({ method, sessionId: params?.sessionId ?? null }) + "\\n");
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
        const store = loadStore(); store[uuid] = { memory: null }; saveStore(store);
        record(method, { sessionId: uuid });
        out({ jsonrpc: "2.0", id, result: { sessionId: uuid } });
        break;
      }
      case "session/load": {
        const store = loadStore();
        record(method, params);
        if (!store[params.sessionId]) {
          out({ jsonrpc: "2.0", id, error: { code: -32602, message: "unknown session " + params.sessionId } });
          break;
        }
        out({ jsonrpc: "2.0", id, result: {} });
        break;
      }
      case "session/resume": {
        record(method, params);
        out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
        break;
      }
      case "session/set_config_option": out({ jsonrpc: "2.0", id, result: {} }); break;
      case "session/prompt": {
        const store = loadStore();
        const rec = store[params.sessionId] || (store[params.sessionId] = { memory: null });
        const text = (Array.isArray(params?.prompt) ? params.prompt : []).map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
        const remembered = /记住词=([^\\s，。]+)/.exec(text)?.[1];
        if (remembered) rec.memory = remembered;
        store[params.sessionId] = rec; saveStore(store);
        const answer = text.includes("词是？") ? "词=" + (rec.memory || "（不知道）") : "OK";
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

const readSnap = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : []);

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-global-index-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, FAKE);
  const indexFile = path.join(dir, "acp-transcripts.json");
  process.env.FACET_ACP_TRANSCRIPTS_INDEX = indexFile;
  return { dir, fakePath, indexFile, agentStore: path.join(dir, "agent-sessions.json") };
}

function spawnSpec(s, cwd, snapFile) {
  return {
    command: process.execPath,
    args: [s.fakePath],
    cwd,
    env: { ...process.env, AGENT_SESSIONS_FILE: s.agentStore, SNAPSHOT_FILE: snapFile },
    provider: "p",
    model: "m",
  };
}

test("global-index resume hands session/load the agent-issued uuid, not the context id", async () => {
  const s = setup();
  const ctx = "facet-acp-ctx-cross";
  try {
    const snapA = path.join(s.dir, "snap-a.jsonl");
    const a = new AcpHarnessAdapter({ key: "acp-gi-a", spawnSpec: spawnSpec(s, s.dir, snapA), log: SILENT_LOG });
    await a.start();
    try {
      const r1 = await a.turn(ctx, "记住词=蓝鲸7742", {});
      assert.equal(r1.stopReason, "end_turn");
    } finally {
      await a.stop();
    }
    const uuid = JSON.parse(readFileSync(path.join(s.dir, ".facet-acp-sessions.json"), "utf8"))[ctx];
    assert.ok(uuid, "per-cwd store recorded the agent-issued uuid");
    const rec = lookupTranscript(ctx);
    assert.ok(rec && rec.jsonlPath === uuid, "global index stored the agent-issued uuid under jsonlPath");

    // Simulate the per-cwd store being clobbered by a git reset/merge in the
    // worktree (observed repeatedly: the file is tracked in many repos).
    rmSync(path.join(s.dir, ".facet-acp-sessions.json"), { force: true });

    const snapB = path.join(s.dir, "snap-b.jsonl");
    const b = new AcpHarnessAdapter({ key: "acp-gi-b", spawnSpec: spawnSpec(s, s.dir, snapB), log: SILENT_LOG });
    await b.start();
    let r2;
    try {
      r2 = await b.turn(ctx, "词是？", {});
    } finally {
      await b.stop();
    }
    const rowsB = readSnap(snapB);
    const loads = rowsB.filter((r) => r.method === "session/load");
    assert.equal(loads.length, 1, "one session/load through the global index");
    assert.equal(loads[0].sessionId, uuid, "session/load got the agent-issued uuid (not the facet-acp context id)");
    assert.equal(rowsB.filter((r) => r.method === "session/new").length, 0, "no brand-new ACP session was opened");
    assert.match(r2.text, /蓝鲸7742/, "the resumed session still remembers the earlier turn");
  } finally {
    delete process.env.FACET_ACP_TRANSCRIPTS_INDEX;
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("legacy index rows holding a file path are not handed to session/load", async () => {
  const s = setup();
  const ctx = "facet-acp-ctx-legacy";
  try {
    const snapA = path.join(s.dir, "snap-a.jsonl");
    // Legacy shape written by older builds: jsonlPath is a transcript FILE PATH.
    writeFileSync(s.indexFile, JSON.stringify({ [ctx]: { cwd: s.dir, jsonlPath: "/tmp/some/transcript1.jsonl", at: new Date().toISOString() } }));
    const a = new AcpHarnessAdapter({ key: "acp-gi-legacy", spawnSpec: spawnSpec(s, s.dir, snapA), log: SILENT_LOG });
    await a.start();
    try {
      const r = await a.turn(ctx, "hi", {});
      assert.equal(r.stopReason, "end_turn");
    } finally {
      await a.stop();
    }
    const rows = readSnap(snapA);
    assert.equal(rows.filter((r) => r.method === "session/load").length, 0, "a path is never passed as a session id");
    assert.equal(rows.filter((r) => r.method === "session/new").length, 1, "falls back to a fresh session instead");
  } finally {
    delete process.env.FACET_ACP_TRANSCRIPTS_INDEX;
    rmSync(s.dir, { recursive: true, force: true });
  }
});
