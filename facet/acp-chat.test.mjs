// ── Facet ACP chat (multi-harness) — unit + route tests ─────────────────────
//
// Run: node --test facet/acp-chat.test.mjs
//
// A fake ACP agent (spawned as a real child process) exercises the JSON-RPC
// handshake, thinking/tool/text updates, fs/read_text_file client capability,
// doubao's idle-flush compatibility, user cancel, and the HTTP/SSE routes.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AcpChatSession,
  buildPromptBlocks,
  extractMentionPaths,
  registerAcpChatRoutes,
  resolveWorkspaceMentions,
} from "./acp-chat.js";

const SILENT = { info() {}, warn() {}, error() {} };

const FAKE_AGENT_SOURCE = String.raw`
import { createInterface } from "node:readline";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
let pending = null;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "fake-acp", version: "1.0.0" }, agentCapabilities: {} } });
  }
  if (msg.method === "session/new") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-session" } });
  }
  if (msg.method === "session/cancel") {
    if (pending) {
      send({ jsonrpc: "2.0", id: pending.id, result: { stopReason: "cancelled" } });
      pending = null;
    }
    return;
  }
  if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text ?? "";
    const sessionId = msg.params?.sessionId;
    const chunk = (kind, piece) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: kind, content: { type: "text", text: piece } } } });
    if (text.includes("CANCEL")) {
      pending = { id: msg.id, sessionId };
      return;
    }
    if (text.includes("COMMANDS")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review code", input: { hint: "url" } }, { name: "/compact", description: "Compact" }] } } });
      chunk("agent_message_chunk", "commands-ok");
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
    if (text.includes("READFILE")) {
      pending = { id: msg.id, sessionId, mode: "readfile" };
      send({ jsonrpc: "2.0", id: 900, method: "fs/read_text_file", params: { path: "note.txt" } });
      return;
    }
    if (text.includes("IDLE_FLUSH")) {
      chunk("agent_message_chunk", "flush-ok");
      pending = { id: msg.id, sessionId };
      return;
    }
    if (text.includes("TOOL")) {
      chunk("agent_thought_chunk", "先检查工具");
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "call-1", title: "运行测试", kind: "execute", rawInput: JSON.stringify({ command: "echo ok" }), status: "in_progress" } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", content: [{ type: "text", text: "tool-out" }] } } });
      chunk("agent_message_chunk", "工具");
      chunk("agent_message_chunk", "完成");
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 4 } } });
    }
    chunk("agent_message_chunk", "echo:" + text);
    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
  if (pending && pending.mode === "readfile" && msg.id === 900) {
    const content = msg.result?.content ?? "";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: pending.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "read:" + content } } } });
    send({ jsonrpc: "2.0", id: pending.id, result: { stopReason: "end_turn" } });
    pending = null;
  }
});
`;

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-chat-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const agent = path.join(root, "fake-acp-agent.mjs");
  fs.writeFileSync(agent, FAKE_AGENT_SOURCE);
  return { root, workspace, agent };
}

function spawnSpecFor(agent) {
  return (_harness, { cwd }) => ({
    command: process.execPath,
    args: [agent],
    env: { ...process.env, FAKE_ACP_CWD: cwd },
  });
}

function recordFor({ workspace, harness = "claude-code" }) {
  const at = new Date().toISOString();
  return {
    id: "acp-test",
    harness,
    cwd: workspace,
    model: null,
    title: "新对话",
    createdAt: at,
    updatedAt: at,
    turns: [],
  };
}

async function readSse(response) {
  const body = await response.text();
  const events = [];
  for (const frame of body.split("\n\n")) {
    if (!frame.trim()) continue;
    let event = "message";
    let raw = "";
    for (const line of frame.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) raw += line.slice(6);
    }
    events.push({ event, data: raw ? JSON.parse(raw) : null });
  }
  return events;
}

test("AcpChatSession streams thinking + tool trail + text and persists public blocks", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const log = [];
  let session;
  try {
    session = new AcpChatSession({
      record: recordFor({ workspace }),
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent),
    });
    const result = await session.runTurn("TOOL please", (event, data) => log.push({ event, data }));
    assert.equal(result.status, "done");
    assert.equal(result.stopReason, "end_turn");
    assert.equal(result.userText, "TOOL please");
    assert.deepEqual(result.blocks.map((b) => b.kind), ["thinking", "toolTrail", "text"]);
    assert.equal(result.blocks[0].text, "先检查工具");
    assert.equal(result.blocks[1].name, "运行测试");
    assert.equal(result.blocks[1].argsSummary, "echo ok");
    assert.equal(result.blocks[1].status, "ok");
    assert.equal(result.blocks[1].resultSummary, "tool-out");
    assert.equal(typeof result.blocks[1].durationMs, "number");
    assert.equal(result.blocks[2].text, "工具完成");
    assert.deepEqual(log.map((e) => e.event), ["thinking", "tool", "tool", "delta", "delta", "done"]);
    assert.equal(log.at(-1).data.status, "done");
    assert.equal(session.summary().title, "TOOL please");
    assert.equal(session.summary().turnCount, 1);

    const persisted = JSON.parse(fs.readFileSync(path.join(storeDir, "acp-test.json"), "utf8"));
    assert.equal(persisted.turns.length, 1);
    assert.equal(persisted.turns[0].status, "done");
    assert.deepEqual(persisted.turns[0].blocks.map((b) => b.kind), ["thinking", "toolTrail", "text"]);
    assert.equal(persisted.turns[0]._startedAt, undefined);
    assert.equal(persisted.turns[0]._toolStartedAt, undefined);
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("AcpChatSession answers fs/read_text_file from the workspace", async () => {
  const { root, workspace, agent } = makeTempRoot();
  fs.writeFileSync(path.join(workspace, "note.txt"), "hello-acp");
  let session;
  try {
    session = new AcpChatSession({
      record: recordFor({ workspace }),
      storeDir: path.join(root, "acp-chat"),
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent),
    });
    const result = await session.runTurn("READFILE", () => {});
    assert.equal(result.status, "done");
    assert.equal(result.blocks.at(-1).text, "read:hello-acp");
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("doubao idle flush closes a finished-looking turn without marking it cancelled", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const before = process.env.FACET_ACP_CHAT_IDLE_FLUSH_MS;
  process.env.FACET_ACP_CHAT_IDLE_FLUSH_MS = "60";
  let session;
  try {
    session = new AcpChatSession({
      record: recordFor({ workspace, harness: "doubao" }),
      storeDir: path.join(root, "acp-chat"),
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent),
    });
    const started = Date.now();
    const result = await session.runTurn("IDLE_FLUSH", () => {});
    assert.ok(Date.now() - started < 3_000, "idle flush should not wait for the agent prompt response");
    assert.equal(result.status, "done");
    assert.equal(result.stopReason, "end_turn");
    assert.equal(result.error, null);
    assert.equal(result.blocks[0].text, "flush-ok");
  } finally {
    await session?.stop();
    if (before === undefined) delete process.env.FACET_ACP_CHAT_IDLE_FLUSH_MS;
    else process.env.FACET_ACP_CHAT_IDLE_FLUSH_MS = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cancel() marks the in-flight turn cancelled and releases the session", async () => {
  const { root, workspace, agent } = makeTempRoot();
  let session;
  try {
    session = new AcpChatSession({
      record: recordFor({ workspace }),
      storeDir: path.join(root, "acp-chat"),
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent),
    });
    const events = [];
    const running = session.runTurn("CANCEL", (event, data) => events.push({ event, data }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(session.busy, true);
    assert.equal(await session.cancel(), true);
    const result = await running;
    assert.equal(result.status, "cancelled");
    assert.equal(result.stopReason, "cancelled");
    assert.equal(result.error, null);
    assert.equal(session.busy, false);
    assert.equal(events.at(-1).event, "done");
    assert.equal(events.at(-1).data.status, "cancelled");
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("buildPromptBlocks falls back to resource_link and embeds text/images only when supported", () => {
  const { root, workspace } = makeTempRoot();
  try {
    const notePath = path.join(workspace, "note.txt");
    const imagePath = path.join(workspace, "pixel.png");
    fs.writeFileSync(notePath, "hello-block");
    fs.writeFileSync(imagePath, Buffer.from([137, 80, 78, 71]));
    const attachments = [
      { name: "note.txt", path: notePath, mimeType: "text/plain", size: 11, kind: "text" },
      { name: "pixel.png", path: imagePath, mimeType: "image/png", size: 4, kind: "image" },
    ];
    const links = buildPromptBlocks({ text: "看附件", attachments, capabilities: { promptCapabilities: {} } });
    assert.deepEqual(links.map((b) => b.type), ["text", "resource_link", "resource_link"]);
    assert.ok(links[1].uri.startsWith("file://"));
    assert.equal(links[1].name, "note.txt");

    const embedded = buildPromptBlocks({
      text: "看附件",
      attachments,
      capabilities: { promptCapabilities: { image: true, embeddedContext: true } },
    });
    assert.deepEqual(embedded.map((b) => b.type), ["text", "resource", "image"]);
    assert.equal(embedded[1].resource.text, "hello-block");
    assert.equal(embedded[2].data, Buffer.from([137, 80, 78, 71]).toString("base64"));

    assert.deepEqual(extractMentionPaths("看看 @note.txt 和 @sub/file.md。"), ["note.txt", "sub/file.md"]);
    const mentions = resolveWorkspaceMentions("看看 @note.txt 和 @../outside.txt", workspace);
    assert.deepEqual(mentions.map((m) => m.name), ["note.txt"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("routes: auth, harness discovery, session CRUD, SSE turn, delete", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const app = express();
  app.use(express.json());
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => {
      const email = req.headers["x-test-user"];
      return typeof email === "string" && email ? { email } : null;
    },
    dataRoot: path.join(root, "data"),
    defaultCwd: workspace,
    availableHarnesses: () => ["doubao", "claude-code"],
    spawnSpecFor: spawnSpecFor(agent),
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "content-type": "application/json", "x-test-user": "u@local" };
  try {
    assert.equal((await fetch(`${base}/api/acp-chat/harnesses`)).status, 401);
    const harnessRes = await fetch(`${base}/api/acp-chat/harnesses`, { headers });
    assert.equal(harnessRes.status, 200);
    const harnessBody = await harnessRes.json();
    const byId = new Map(harnessBody.harnesses.map((h) => [h.id, h]));
    assert.equal(byId.get("doubao").installed, true);
    assert.equal(byId.get("claude-code").installed, true);
    assert.equal(byId.get("codex").installed, false);
    assert.ok(byId.get("doubao").models.includes("DeepSeek V4.1 Flash"));
    assert.equal(harnessBody.defaultCwd, fs.realpathSync(workspace));

    const badHarness = await fetch(`${base}/api/acp-chat/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ harness: "codex", cwd: workspace }),
    });
    assert.equal(badHarness.status, 400);
    assert.equal((await badHarness.json()).code, "HARNESS_NOT_INSTALLED");

    const badCwd = await fetch(`${base}/api/acp-chat/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ harness: "claude-code", cwd: path.join(root, "missing") }),
    });
    assert.equal(badCwd.status, 400);
    assert.equal((await badCwd.json()).code, "CWD_NOT_FOUND");

    const createdRes = await fetch(`${base}/api/acp-chat/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ harness: "claude-code", cwd: workspace, model: "claude-sonnet-4-5" }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.match(created.id, /^acp-/);
    assert.equal(created.harness, "claude-code");
    assert.equal(created.model, "claude-sonnet-4-5");

    fs.writeFileSync(path.join(workspace, "note.txt"), "hello-upload");
    const filesRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/files?q=note`, { headers });
    assert.equal(filesRes.status, 200);
    const filesBody = await filesRes.json();
    assert.deepEqual(filesBody.files.map((file) => file.path), ["note.txt"]);

    const form = new FormData();
    form.append("file", new Blob(["hello upload\n"], { type: "text/plain" }), "hello.txt");
    const uploadRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/uploads`, {
      method: "POST",
      headers: { "x-test-user": "u@local" },
      body: form,
    });
    assert.equal(uploadRes.status, 201);
    const upload = await uploadRes.json();
    assert.equal(upload.name, "hello.txt");
    assert.equal(upload.kind, "text");
    const staged = path.join(workspace, ".facet", "uploads", created.id, upload.id, "hello.txt");
    assert.equal(fs.readFileSync(staged, "utf8"), "hello upload\n");

    const commandsRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "COMMANDS with file", attachments: [upload.id] }),
    });
    assert.equal(commandsRes.status, 200);
    const commandEvents = await readSse(commandsRes);
    assert.deepEqual(commandEvents.map((e) => e.event), ["commands", "delta", "done"]);
    assert.deepEqual(commandEvents[0].data.commands.map((c) => c.name), ["review", "compact"]);
    assert.equal(commandEvents[0].data.commands[0].input.hint, "url");
    assert.equal(commandEvents[1].data.text, "commands-ok");
    const commandsDetail = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.deepEqual(commandsDetail.availableCommands.map((c) => c.name), ["review", "compact"]);
    assert.equal(commandsDetail.turns[0].attachments[0].name, "hello.txt");

    const turnRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "TOOL route" }),
    });
    assert.equal(turnRes.status, 200);
    assert.match(turnRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const events = await readSse(turnRes);
    assert.deepEqual(events.map((e) => e.event), ["thinking", "tool", "tool", "delta", "delta", "done"]);
    assert.equal(events.at(-1).data.status, "done");

    const list = await (await fetch(`${base}/api/acp-chat/sessions`, { headers })).json();
    assert.equal(list.sessions.length, 1);
    assert.equal(list.sessions[0].turnCount, 2);
    assert.equal(list.sessions[0].running, false);
    assert.equal(list.sessions[0].lastStatus, "done");

    const detail = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(detail.turns.length, 2);
    assert.equal(detail.turns[0].attachments[0].name, "hello.txt");
    assert.deepEqual(detail.turns[1].blocks.map((b) => b.kind), ["thinking", "toolTrail", "text"]);
    assert.equal(detail.turns[1].blocks[1].status, "ok");
    assert.equal(detail.turns[1].blocks[2].text, "工具完成");
    assert.deepEqual(detail.turns[1].attachments, []);

    const gone = await fetch(`${base}/api/acp-chat/sessions/nope`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "hi" }),
    });
    assert.equal(gone.status, 404);

    const del = await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { method: "DELETE", headers });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).deleted, true);
    assert.equal(fs.existsSync(path.join(workspace, ".facet", "uploads", created.id)), false);
    assert.equal((await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).status, 404);
    assert.equal(handle.size(), 0);
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});