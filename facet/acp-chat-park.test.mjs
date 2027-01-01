// ── ACP chat park/unpark lifecycle tests ───────────────────────────────────
//
// Verifies that an ACP chat session can release its child process after a turn,
// persist a resumable checkpoint, and reattach the same agent-side session on
// the next turn (or after a service restart) via session/load or session/resume.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpChatSession, emptySessionRecord, registerAcpChatRoutes } from "./acp-chat.js";

const SILENT = { info() {}, warn() {}, error() {} };

const FAKE_AGENT_SOURCE = String.raw`
import { createInterface } from "node:readline";
import fs from "node:fs";

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const stateFile = process.env.FAKE_ACP_STATE_FILE;
const readState = () => {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (raw && typeof raw === "object" && raw.sessions) return raw;
  } catch {}
  return { sessions: {}, next: 0 };
};
const writeState = (state) => fs.writeFileSync(stateFile, JSON.stringify(state));
let localCounter = 0;
const rl = createInterface({ input: process.stdin });

rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "fake-park-acp", version: "1.0.0" },
        agentCapabilities: { loadSession: process.env.FAKE_ACP_NO_LOAD !== "1" },
      },
    });
  }
  if (msg.method === "session/new") {
    const state = readState();
    const id = "fake-park-" + process.pid + "-" + (++localCounter);
    state.sessions[id] = { memory: [] };
    writeState(state);
    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: id } });
  }
  if (msg.method === "session/load" || msg.method === "session/resume") {
    if (process.env.FAKE_ACP_NO_LOAD === "1") {
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "load not supported" } });
    }
    const state = readState();
    const id = msg.params?.sessionId;
    if (!id || !state.sessions[id]) {
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "session not found" } });
    }
    const session = state.sessions[id];
    if (session.lastAnswer) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: id,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: session.lastAnswer } },
        },
      });
    }
    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: id } });
  }
  if (msg.method === "session/prompt") {
    const sessionId = msg.params?.sessionId;
    const text = msg.params?.prompt?.[0]?.text ?? "";
    const chunk = (piece) => send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: piece } } },
    });
    const state = readState();
    const session = state.sessions[sessionId];
    if (!session) {
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "unknown session" } });
    }
    const remember = text.match(/REMEMBER:([^\s，。]+)/);
    const replyText = remember
      ? "remembered:" + remember[1]
      : text.includes("RECALL")
        ? session.memory.length ? session.memory.join(",") : "none"
        : text.includes("PID")
          ? "pid:" + process.pid
          : "echo:" + text;
    if (remember) session.memory.push(remember[1]);
    session.lastAnswer = replyText;
    writeState(state);
    chunk(replyText);
    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`;

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-chat-park-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const agent = path.join(root, "fake-park-agent.mjs");
  fs.writeFileSync(agent, FAKE_AGENT_SOURCE);
  return { root, workspace, agent, stateFile: path.join(root, "fake-state.json") };
}

function spawnSpecFor(agent, stateFile, extraEnv = {}) {
  return (_harness, { cwd }) => ({
    command: process.execPath,
    args: [agent],
    env: { ...process.env, FAKE_ACP_CWD: cwd, FAKE_ACP_STATE_FILE: stateFile, ...extraEnv },
  });
}

function textOf(turn) {
  return (turn?.blocks ?? [])
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("");
}

function readRecord(storeDir, id) {
  return JSON.parse(fs.readFileSync(path.join(storeDir, `${id}.json`), "utf8"));
}

async function readSseDone(response) {
  const body = await response.text();
  const frames = body.split("\n\n").filter((frame) => frame.trim());
  let done = null;
  for (const frame of frames) {
    const eventLine = frame.split("\n").find((line) => line.startsWith("event:"));
    const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) continue;
    const data = JSON.parse(dataLine.slice("data:".length).trim());
    if (eventLine?.slice("event:".length).trim() === "done") done = data;
  }
  return done;
}

test("AcpChatSession parks after a turn, releases the child, and resumes context via session/load", async () => {
  const { root, workspace, agent, stateFile } = makeTempRoot();
  const storeDir = path.join(root, "data", "acp-chat");
  let session;
  try {
    const record = emptySessionRecord({ id: "acp-park-direct", harness: "doubao", cwd: workspace });
    session = new AcpChatSession({
      record,
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent, stateFile),
      autoParkAfterTurn: true,
    });

    const first = await session.runTurn("REMEMBER:蓝鲸7742", () => {});
    assert.equal(first.status, "done");
    assert.match(textOf(first), /remembered:蓝鲸7742/);

    const firstPid = session.record.lifecycle?.pid;
    assert.ok(Number.isInteger(firstPid) && firstPid > 0, "checkpoint records the released child pid");
    assert.equal(session.resident, false);
    assert.equal(session.proc, null);
    assert.equal(session.parked, true);
    assert.equal(session.record.lifecycle.state, "parked");
    assert.equal(session.record.sessionCheckpoint.schema, "acp-session-checkpoint/1");
    assert.equal(session.record.sessionCheckpoint.acpSessionId, session.record.acpSessionId);
    assert.ok(session.record.acpSessionId, "agent-side session id is persisted");
    assert.throws(() => process.kill(firstPid, 0), "the ACP child process must be gone after park");

    const onDisk = readRecord(storeDir, record.id);
    assert.equal(onDisk.sessionCheckpoint.acpSessionId, session.record.acpSessionId);
    assert.equal(onDisk.lifecycle.state, "parked");
    assert.equal(onDisk.acpSessionId, session.record.acpSessionId);

    const second = await session.runTurn("RECALL", () => {});
    assert.equal(second.status, "done");
    assert.match(textOf(second), /蓝鲸7742/);
    assert.equal(textOf(second).trim(), "蓝鲸7742", "session/load history replay must not leak into the new turn");
    assert.equal(session.record.resumeState.state, "resumed");
    assert.ok(["session/load", "session/resume"].includes(session.record.resumeState.method));
    assert.equal(session.resident, false, "the resumed child is parked again after the turn");
    assert.notEqual(session.record.lifecycle.pid, firstPid);
    assert.throws(() => process.kill(session.record.lifecycle.pid, 0));

    // A fresh AcpChatSession loaded from disk stands in for a service restart.
    const reloaded = readRecord(storeDir, record.id);
    const restarted = new AcpChatSession({
      record: reloaded,
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent, stateFile),
      autoParkAfterTurn: true,
    });
    const third = await restarted.runTurn("RECALL", () => {});
    assert.equal(third.status, "done");
    assert.match(textOf(third), /蓝鲸7742/);
    assert.equal(textOf(third).trim(), "蓝鲸7742");
    assert.equal(restarted.record.resumeState.state, "resumed");
    await restarted.stop();
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("routes: auto-park keeps many logical sessions with zero resident ACP processes, then resumes on demand", async () => {
  const { root, workspace, agent, stateFile } = makeTempRoot();
  const app = express();
  app.use(express.json());
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => (req.headers["x-test-user"] ? { email: String(req.headers["x-test-user"]) } : null),
    dataRoot: path.join(root, "data"),
    defaultCwd: workspace,
    availableHarnesses: () => ["doubao"],
    spawnSpecFor: spawnSpecFor(agent, stateFile),
    autoParkAfterTurn: true,
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "content-type": "application/json", "x-test-user": "park@local" };
  try {
    const create = async () => {
      const res = await fetch(`${base}/api/acp-chat/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ harness: "doubao", cwd: workspace }),
      });
      assert.equal(res.status, 201);
      return res.json();
    };
    const run = async (id, text) => {
      const res = await fetch(`${base}/api/acp-chat/sessions/${id}/turn`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text }),
      });
      assert.equal(res.status, 200);
      return readSseDone(res);
    };

    const a = await create();
    const b = await create();
    assert.equal((await run(a.id, "REMEMBER:甲鲸")).status, "done");
    assert.equal((await run(b.id, "REMEMBER:乙鲸")).status, "done");

    let stats = await (await fetch(`${base}/api/acp-chat/stats`, { headers })).json();
    assert.equal(stats.persistedSessions, 2);
    assert.equal(stats.liveSessions, 2);
    assert.equal(stats.parkedSessions, 2);
    assert.equal(stats.residentProcesses, 0);
    assert.equal(stats.autoParkAfterTurn, true);

    const list = await (await fetch(`${base}/api/acp-chat/sessions`, { headers })).json();
    for (const row of list.sessions) {
      assert.equal(row.parked, true);
      assert.equal(row.resident, false);
      assert.equal(row.lifecycle.state, "parked");
      assert.ok(row.sessionCheckpoint.acpSessionId, "list face exposes the resumable checkpoint id");
    }

    assert.equal((await run(a.id, "RECALL")).status, "done");
    const detail = await (await fetch(`${base}/api/acp-chat/sessions/${a.id}`, { headers })).json();
    assert.match(textOf(detail.turns.at(-1)), /甲鲸/);
    assert.equal(detail.resumeState.state, "resumed");

    stats = await (await fetch(`${base}/api/acp-chat/stats`, { headers })).json();
    assert.equal(stats.residentProcesses, 0);
    assert.equal(stats.parkedSessions, 2);
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("park falls back to a new ACP session with an explicit resumeState when load is unsupported", async () => {
  const { root, workspace, agent, stateFile } = makeTempRoot();
  const storeDir = path.join(root, "data", "acp-chat");
  let session;
  try {
    const record = emptySessionRecord({ id: "acp-park-fallback", harness: "doubao", cwd: workspace });
    session = new AcpChatSession({
      record,
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent, stateFile, { FAKE_ACP_NO_LOAD: "1" }),
      autoParkAfterTurn: true,
    });
    const first = await session.runTurn("REMEMBER:丙鲸", () => {});
    assert.equal(first.status, "done");
    const firstPid = session.record.lifecycle.pid;
    assert.throws(() => process.kill(firstPid, 0));

    const second = await session.runTurn("RECALL", () => {});
    assert.equal(second.status, "done");
    assert.equal(session.record.resumeState.state, "new_fallback");
    assert.match(session.record.resumeState.error, /load not supported|resume/i);
    assert.ok(session.record.resumeState.previousAcpSessionId);
    assert.notEqual(session.record.resumeState.previousAcpSessionId, session.record.acpSessionId);
    assert.equal(session.resident, false);
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
