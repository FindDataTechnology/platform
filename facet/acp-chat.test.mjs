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
import { execFileSync } from "node:child_process";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import {
  AcpChatSession,
  buildPromptBlocks,
  buildSessionContextSnapshot,
  buildTurnContextManifest,
  extractMentionPaths,
  formatContextSnapshotMarkdown,
  registerAcpChatRoutes,
  resolveWorkspaceMentions,
} from "./acp-chat.js";

const SILENT = { info() {}, warn() {}, error() {} };

const FAKE_AGENT_SOURCE = String.raw`
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
if (process.env.FAKE_ACP_ENV_FILE) {
  appendFileSync(process.env.FAKE_ACP_ENV_FILE, JSON.stringify({
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL ?? null,
  }) + "\n");
}
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
let mcpServersSeen = [];
let pending = null;
let permissionPending = null;
const cfgEnabled = process.env.FAKE_ACP_CONFIG_OPTIONS === "1";
const configState = {
  model: process.env.FAKE_ACP_MODEL || "model-a",
  effort: process.env.FAKE_ACP_EFFORT || "low",
};
const fakeConfigOptions = () => cfgEnabled ? [
  {
    id: "model",
    name: "Model",
    description: "Model used for this session",
    category: "model",
    type: "select",
    currentValue: configState.model,
    options: [
      { value: "model-a", name: "Model A", description: "Fast model" },
      { value: "model-b", name: "Model B", description: "Strong model" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: configState.effort,
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
] : undefined;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === 800 && permissionPending) {
    const outcome = msg.result?.outcome?.outcome ?? "cancelled";
    const optionId = msg.result?.outcome?.optionId ?? "";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: permissionPending.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "permission:" + outcome + (optionId ? ":" + optionId : "") } } } });
    send({ jsonrpc: "2.0", id: permissionPending.id, result: { stopReason: "end_turn" } });
    permissionPending = null;
    return;
  }
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "fake-acp", version: "1.0.0" }, agentCapabilities: {} } });
  }
  if (msg.method === "session/load" || msg.method === "session/resume") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params?.sessionId ?? "fake-session" } });
  }
  if (msg.method === "session/new") {
    mcpServersSeen = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "fake-session",
        ...(cfgEnabled
          ? {
              configOptions: fakeConfigOptions(),
              modes: { currentModeId: "code", availableModes: [{ id: "code", name: "Code" }, { id: "plan", name: "Plan" }] },
            }
          : {}),
      },
    });
    if (process.env.FAKE_ACP_ANNOUNCE_COMMANDS === "1") {
      setTimeout(() => {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-session", update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review code", input: { hint: "url" } }, { name: "/compact", description: "Compact" }] } } });
      }, 20);
    }
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (process.env.FAKE_ACP_CONFIG_UNSUPPORTED === "1") {
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
    }
    const { configId, value } = msg.params ?? {};
    if (process.env.FAKE_ACP_CONFIG_CALLS) {
      appendFileSync(process.env.FAKE_ACP_CONFIG_CALLS, JSON.stringify({ configId, value }) + "\n");
    }
    if (configId === "model") configState.model = String(value);
    else if (configId === "effort") configState.effort = String(value);
    else return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown config" } });
    return send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: fakeConfigOptions() } });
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
    if (text.includes("MCPINFO")) {
      chunk("agent_message_chunk", "mcpinfo:" + JSON.stringify(mcpServersSeen));
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
    if (text.includes("PERMISSION")) {
      pending = { id: msg.id, sessionId };
      permissionPending = pending;
      chunk("agent_message_chunk", "准备执行命令");
      send({ jsonrpc: "2.0", id: 800, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: "call-perm", title: "执行命令 rm -rf tmp", kind: "execute", rawInput: { command: "rm -rf tmp" } }, options: [{ optionId: "allow-once", name: "允许一次", kind: "allow_once" }, { optionId: "allow-always", name: "始终允许", kind: "allow_always" }, { optionId: "reject-once", name: "拒绝", kind: "reject_once" }] } });
      return;
    }
    if (text.includes("PLANUSAGE")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "plan", entries: [{ content: "检查代码", priority: "high", status: "completed" }, { content: "补充测试", priority: "medium", status: "in_progress" }] } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", used: 1200, size: 8000, cost: { amount: 0.012, currency: "USD" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "call-diff", title: "修改文件", kind: "edit", rawInput: { file_path: "src/app.ts", oldText: "a", newText: "b" }, status: "in_progress" } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "call-diff", status: "completed", content: [{ type: "diff", path: "src/app.ts", oldText: "line1\nline2\n", newText: "line1\nline2-changed\nline3\n" }] } } });
      chunk("agent_message_chunk", "计划完成");
      return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 20 } } });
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

function spawnSpecFor(agent, extraEnv = {}) {
  return (_harness, { cwd }) => ({
    command: process.execPath,
    args: [agent],
    env: { ...process.env, FAKE_ACP_CWD: cwd, ...extraEnv },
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
    assert.deepEqual(log.map((e) => e.event), ["meta", "thinking", "tool", "tool", "delta", "delta", "done"]);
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

test("AcpChatSession mounts operator mcp.json entries into ACP session/new", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const mcpFile = path.join(root, "mcp.json");
  fs.writeFileSync(
    mcpFile,
    JSON.stringify({
      mcpServers: {
        probe: {
          command: process.execPath,
          args: ["--version"],
          envRefs: ["TEST_OPERATOR_TOKEN"],
        },
      },
    }),
  );
  let session;
  try {
    session = new AcpChatSession({
      record: recordFor({ workspace }),
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent, {
        MCP_CONFIG_PATH: mcpFile,
        TEST_OPERATOR_TOKEN: "tkn-123",
      }),
    });
    const result = await session.runTurn("MCPINFO", () => {});
    assert.equal(result.status, "done");
    const textBlock = result.blocks.find((b) => b.kind === "text");
    assert.ok(textBlock, "expected mcpinfo text block");
    assert.match(textBlock.text, /^mcpinfo:/);
    const rows = JSON.parse(textBlock.text.slice("mcpinfo:".length));
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      name: "probe",
      command: process.execPath,
      args: ["--version"],
      env: [{ name: "TEST_OPERATOR_TOKEN", value: "tkn-123" }],
    });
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

function makeStoredZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.from(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, dataBuf);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + dataBuf.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cdBuf, eocd]);
}

test("buildPromptBlocks inlines text/docs/transcripts for text-only ACP agents and embeds only declared capabilities", () => {
  const { root, workspace } = makeTempRoot();
  try {
    const notePath = path.join(workspace, "note.txt");
    const imagePath = path.join(workspace, "pixel.png");
    const audioPath = path.join(workspace, "clip.wav");
    const docxPath = path.join(workspace, "report.docx");
    const zipPath = path.join(workspace, "project.zip");
    fs.writeFileSync(notePath, "hello-block");
    fs.writeFileSync(imagePath, Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(audioPath, Buffer.from("RIFF-audio-bytes"));
    fs.writeFileSync(
      docxPath,
      makeStoredZip([
        {
          name: "word/document.xml",
          data: '<w:document><w:body><w:p><w:r><w:t>Facet upload test document</w:t></w:r></w:p></w:body></w:document>',
        },
      ]),
    );
    fs.writeFileSync(zipPath, makeStoredZip([{ name: "note.txt", data: "archive note" }]));
    const attachments = [
      { name: "note.txt", path: notePath, mimeType: "text/plain", size: 11, kind: "text" },
      { name: "pixel.png", path: imagePath, mimeType: "image/png", size: 4, kind: "image" },
      {
        name: "clip.wav",
        path: audioPath,
        mimeType: "audio/wav",
        size: 16,
        kind: "audio",
        transcript: "这是录音转写",
      },
      {
        name: "report.docx",
        path: docxPath,
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        size: fs.statSync(docxPath).size,
        kind: "binary",
      },
      { name: "project.zip", path: zipPath, mimeType: "application/zip", size: fs.statSync(zipPath).size, kind: "binary" },
    ];

    const fallback = buildPromptBlocks({
      text: "看附件",
      attachments,
      capabilities: { promptCapabilities: {} },
      cwd: workspace,
    });
    assert.deepEqual(fallback.map((b) => b.type), ["text", "text", "text", "text", "text", "text"]);
    assert.match(fallback[1].text, /hello-block/);
    assert.match(fallback[1].text, /工作区路径：note\.txt/);
    assert.match(fallback[2].text, /pixel\.png/);
    assert.match(fallback[3].text, /这是录音转写/);
    assert.match(fallback[4].text, /Facet upload test document/);
    assert.match(fallback[5].text, /note\.txt/);
    assert.match(fallback[5].text, /archive note/);

    const embedded = buildPromptBlocks({
      text: "看附件",
      attachments,
      capabilities: { promptCapabilities: { image: true, embeddedContext: true } },
    });
    assert.deepEqual(embedded.map((b) => b.type), ["text", "resource", "image", "text", "text", "text"]);
    assert.equal(embedded[1].resource.text, "hello-block");
    assert.equal(embedded[2].data, Buffer.from([137, 80, 78, 71]).toString("base64"));

    const withAudio = buildPromptBlocks({
      text: "听录音",
      attachments,
      capabilities: { promptCapabilities: { audio: true } },
    });
    assert.deepEqual(withAudio.map((b) => b.type), ["text", "text", "text", "audio", "text", "text"]);
    assert.equal(withAudio[3].mimeType, "audio/wav");
    assert.equal(withAudio[3].data, Buffer.from("RIFF-audio-bytes").toString("base64"));

    const limited = buildPromptBlocks({
      text: "",
      attachments: [
        { name: "note.txt", path: notePath, mimeType: "text/plain", size: 11, kind: "text" },
        { name: "clip.wav", path: audioPath, mimeType: "audio/wav", size: 16, kind: "audio", transcript: "第二段转写" },
      ],
      capabilities: { promptCapabilities: {} },
      maxAttachmentTextBytes: 40,
    });
    assert.equal(limited.length, 2);
    assert.ok(Buffer.byteLength(`${limited[0].text}${limited[1].text}`, "utf8") < 400);

    assert.deepEqual(extractMentionPaths("看看 @note.txt 和 @sub/file.md。"), ["note.txt", "sub/file.md"]);
    const mentions = resolveWorkspaceMentions("看看 @note.txt 和 @../outside.txt", workspace);
    assert.deepEqual(mentions.map((m) => m.name), ["note.txt"]);
    const mentionBlocks = buildPromptBlocks({ text: "看看 @note.txt", mentions, capabilities: { promptCapabilities: {} }, cwd: workspace });
    assert.match(mentionBlocks[1].text, /hello-block/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("routes: auth, harness discovery, session CRUD, SSE turn, delete", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const app = express();
  app.use(express.json());
  const monitorRows = [];
  const monitorEvents = [];
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => {
      const email = req.headers["x-test-user"];
      return typeof email === "string" && email ? { email } : null;
    },
    dataRoot: path.join(root, "data"),
    defaultCwd: workspace,
    availableHarnesses: () => ["doubao", "claude-code"],
    spawnSpecFor: spawnSpecFor(agent),
    agentMonitoring: {
      publish: async (event) => {
        monitorEvents.push(event);
      },
      recordPackUsage: async (row) => {
        monitorRows.push(row);
        return { ok: true };
      },
    },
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

    const docxForm = new FormData();
    docxForm.append("file", new Blob(["PK-docx"], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), "report.docx");
    const docxRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/uploads`, {
      method: "POST",
      headers: { "x-test-user": "u@local" },
      body: docxForm,
    });
    assert.equal(docxRes.status, 201);
    const docx = await docxRes.json();
    assert.equal(docx.kind, "binary");
    assert.match(docx.mimeType, /wordprocessingml/);

    const audioForm = new FormData();
    audioForm.append("file", new Blob(["RIFF-audio"], { type: "audio/wav" }), "recording.wav");
    const audioRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/uploads`, {
      method: "POST",
      headers: { "x-test-user": "u@local" },
      body: audioForm,
    });
    assert.equal(audioRes.status, 201);
    const audio = await audioRes.json();
    assert.equal(audio.kind, "audio");
    assert.equal(audio.mimeType, "audio/wav");
    assert.ok(fs.existsSync(path.join(workspace, ".facet", "uploads", created.id, audio.id, "recording.wav")));

    const commandsRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "COMMANDS with file", attachments: [upload.id] }),
    });
    assert.equal(commandsRes.status, 200);
    const commandEvents = await readSse(commandsRes);
    assert.deepEqual(commandEvents.map((e) => e.event), ["meta", "commands", "delta", "done"]);
    assert.deepEqual(commandEvents[1].data.commands.map((c) => c.name), ["review", "compact"]);
    assert.equal(commandEvents[1].data.commands[0].input.hint, "url");
    assert.equal(commandEvents[2].data.text, "commands-ok");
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
    assert.deepEqual(events.map((e) => e.event), ["meta", "thinking", "tool", "tool", "delta", "delta", "done"]);
    assert.equal(events.at(-1).data.status, "done");

    // ACP usage lands on the pack usage fact row (and task.execution payload),
    // not just in the transcript: prompt/completion/total tokens + model.
    const usageTurn = monitorRows.find((r) => r.session_id === created.id && r.total_tokens === 7);
    assert.ok(usageTurn, `expected token usage row, got ${JSON.stringify(monitorRows)}`);
    assert.equal(usageTurn.prompt_tokens, 3);
    assert.equal(usageTurn.completion_tokens, 4);
    assert.equal(usageTurn.cache_read_tokens, 0);
    assert.equal(usageTurn.cache_write_tokens, 0);
    assert.equal(usageTurn.model, "claude-sonnet-4-5");
    assert.equal(usageTurn.outcome, "done");
    assert.ok("cost_usd" in usageTurn);
    assert.ok("cost_basis" in usageTurn);
    const completedEvent = monitorEvents.find((e) => e.category === "task.execution" && e.type === "completed" && e.payload?.tokensUsed === 7);
    assert.ok(completedEvent, "task.execution completed payload should carry tokensUsed");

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

    // Context Inspector: actual prompt payload, section sizes, Harness metadata,
    // and the agent-readable Markdown projection.
    const ctxRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/context`, { headers });
    assert.equal(ctxRes.status, 200);
    const ctx = await ctxRes.json();
    assert.equal(ctx.schemaVersion, 1);
    assert.equal(ctx.latestPrompt.captured, true);
    assert.match(ctx.latestPrompt.promptHash, /^[a-f0-9]{64}$/);
    assert.ok(ctx.latestPrompt.totals.bytes > 0);
    const userSection = ctx.latestPrompt.manifest.sections.find((section) => section.id === "user");
    assert.equal(userSection.text, "TOOL route");
    const extraSection = ctx.latestPrompt.manifest.sections.find((section) => section.id === "attachments_mentions");
    assert.equal(extraSection.empty, true);
    assert.equal(ctx.turns.length, 2);
    assert.equal(ctx.turns[0].captured, true);
    assert.ok(ctx.turns[0].attachments.length >= 1);
    assert.equal(ctx.harness.protocolVersion, 1);
    assert.equal(ctx.harness.agentInfo.name, "fake-acp");
    assert.ok(Array.isArray(ctx.harness.capabilities.promptCapabilities ? [1] : []));
    assert.ok(ctx.links.markdown.includes("format=markdown"));
    const mdRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/context?format=markdown`, { headers });
    assert.equal(mdRes.status, 200);
    assert.match(mdRes.headers.get("content-type") ?? "", /text\/markdown/);
    const md = await mdRes.text();
    assert.match(md, /# Facet Context Snapshot/);
    assert.match(md, /TOOL route/);
    assert.match(md, /## Harness \(ACP reported\)/);
    assert.match(md, /## Not visible to ACP/);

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

test("routes: warm loads `/` commands without a turn, draft files work without a session, stale running turns recover", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const app = express();
  app.use(express.json());
  const dataRoot = path.join(root, "data");
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => {
      const email = req.headers["x-test-user"];
      return typeof email === "string" && email ? { email } : null;
    },
    dataRoot,
    defaultCwd: workspace,
    availableHarnesses: () => ["doubao", "claude-code"],
    spawnSpecFor: spawnSpecFor(agent, { FAKE_ACP_ANNOUNCE_COMMANDS: "1" }),
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "content-type": "application/json", "x-test-user": "u@local" };
  try {
    fs.writeFileSync(path.join(workspace, "note.txt"), "hello");

    const draftFiles = await fetch(`${base}/api/acp-chat/files?cwd=${encodeURIComponent(workspace)}&q=note`, { headers });
    assert.equal(draftFiles.status, 200);
    assert.deepEqual((await draftFiles.json()).files.map((file) => file.path), ["note.txt"]);

    const missingFiles = await fetch(`${base}/api/acp-chat/files?cwd=${encodeURIComponent(path.join(root, "missing"))}`, { headers });
    assert.equal(missingFiles.status, 400);
    assert.equal((await missingFiles.json()).code, "CWD_NOT_FOUND");

    const createdRes = await fetch(`${base}/api/acp-chat/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ harness: "claude-code", cwd: workspace }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();

    assert.equal(handle.size(), 1);
    const warmRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/warm`, { method: "POST", headers, body: "{}" });
    assert.equal(warmRes.status, 200);
    const warm = await warmRes.json();
    assert.deepEqual(warm.availableCommands.map((c) => c.name), ["review", "compact"]);
    const detail = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.deepEqual(detail.availableCommands.map((c) => c.name), ["review", "compact"]);
    assert.equal(detail.turnCount, 0);

    const staleAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(dataRoot, "acp-chat", "acp-stale.json"),
      JSON.stringify({
        id: "acp-stale",
        harness: "claude-code",
        cwd: workspace,
        model: null,
        title: "中断会话",
        createdAt: staleAt,
        updatedAt: staleAt,
        availableCommands: [],
        capabilities: null,
        uploads: [],
        turns: [
          {
            id: "turn-stale",
            at: staleAt,
            userText: "hello",
            attachments: [],
            blocks: [],
            status: "running",
          },
        ],
      }),
    );
    const staleDetail = await (await fetch(`${base}/api/acp-chat/sessions/acp-stale`, { headers })).json();
    assert.equal(staleDetail.turns[0].status, "error");
    assert.equal(staleDetail.turns[0].stopReason, "interrupted");
    assert.match(staleDetail.turns[0].error, /服务重启时中断/);
    const listed = await (await fetch(`${base}/api/acp-chat/sessions`, { headers })).json();
    assert.equal(listed.sessions.find((s) => s.id === "acp-stale").lastStatus, "error");
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("routes: interactive permission approval, plan/usage persistence, rich tool diff, rename, upload content", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const app = express();
  app.use(express.json());
  const dataRoot = path.join(root, "data");
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => {
      const email = req.headers["x-test-user"];
      return typeof email === "string" && email ? { email } : null;
    },
    dataRoot,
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
    const created = await (
      await fetch(`${base}/api/acp-chat/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ harness: "claude-code", cwd: workspace }),
      })
    ).json();

    // Interactive permission: turn stays open until the UI resolves the request.
    const pendingTurn = fetch(`${base}/api/acp-chat/sessions/${created.id}/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "PERMISSION please" }),
    });
    let pendingPermission = null;
    for (let i = 0; i < 40; i += 1) {
      const detail = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
      if (detail.pendingPermissions?.length > 0) {
        pendingPermission = detail.pendingPermissions[0];
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(pendingPermission, "permission request should surface in session snapshot");
    assert.equal(pendingPermission.title, "执行命令 rm -rf tmp");
    assert.equal(pendingPermission.kind, "execute");
    assert.match(pendingPermission.rawInputText, /rm -rf tmp/);
    assert.deepEqual(pendingPermission.options.map((o) => o.optionId), ["allow-once", "allow-always", "reject-once"]);

    const badOption = await fetch(
      `${base}/api/acp-chat/sessions/${created.id}/permissions/${pendingPermission.id}`,
      { method: "POST", headers, body: JSON.stringify({ optionId: "does-not-exist" }) },
    );
    assert.equal(badOption.status, 400);
    assert.equal((await badOption.json()).code, "BAD_OPTION");

    const allowRes = await fetch(
      `${base}/api/acp-chat/sessions/${created.id}/permissions/${pendingPermission.id}`,
      { method: "POST", headers, body: JSON.stringify({ optionId: "allow-once" }) },
    );
    assert.equal(allowRes.status, 200);
    assert.deepEqual(await allowRes.json(), { id: pendingPermission.id, outcome: "selected", optionId: "allow-once" });
    const permEvents = await readSse(await pendingTurn);
    const permNames = permEvents.map((e) => e.event);
    assert.ok(permNames.includes("permission_request"));
    assert.ok(permNames.includes("permission_resolved"));
    const permText = permEvents.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    assert.match(permText, /permission:selected:allow-once/);
    assert.equal(permEvents.at(-1).event, "done");
    const afterResolve = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(afterResolve.pendingPermissions.length, 0);

    // Plan + usage + rich tool diff.
    const planTurn = await fetch(`${base}/api/acp-chat/sessions/${created.id}/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "PLANUSAGE" }),
    });
    const planEvents = await readSse(planTurn);
    const planNames = planEvents.map((e) => e.event);
    assert.ok(planNames.includes("plan"));
    assert.ok(planNames.includes("usage"));
    assert.equal(planEvents.at(-1).event, "done");
    const planDetail = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    const planTurnData = planDetail.turns.at(-1);
    assert.deepEqual(planTurnData.plan.map((entry) => entry.status), ["completed", "in_progress"]);
    assert.equal(planTurnData.usage.inputTokens, 10);
    assert.equal(planDetail.contextUsage.used, 1200);
    assert.equal(planDetail.contextUsage.size, 8000);
    assert.deepEqual(planDetail.contextUsage.cost, { amount: 0.012, currency: "USD" });
    const diffBlock = planTurnData.blocks.find((b) => b.kind === "toolTrail");
    assert.match(diffBlock.rawInputText, /src\/app\.ts/);
    assert.equal(diffBlock.diffs.length, 1);
    assert.equal(diffBlock.diffs[0].path, "src/app.ts");
    assert.match(diffBlock.diffs[0].newText, /line2-changed/);
    assert.ok(!diffBlock.resultFull, "diff-only content should not duplicate into resultFull");

    // Rename persists on the live session.
    const renamed = await fetch(`${base}/api/acp-chat/sessions/${created.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: "权限与计划实测" }),
    });
    assert.equal(renamed.status, 200);
    assert.equal((await renamed.json()).title, "权限与计划实测");
    const listed = await (await fetch(`${base}/api/acp-chat/sessions`, { headers })).json();
    assert.equal(listed.sessions[0].title, "权限与计划实测");
    const emptyTitle = await fetch(`${base}/api/acp-chat/sessions/${created.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(emptyTitle.status, 400);

    // Uploaded image preview content is served back with its mime type.
    const form = new FormData();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    form.append("file", new Blob([png], { type: "image/png" }), "pixel.png");
    const uploadRes = await fetch(`${base}/api/acp-chat/sessions/${created.id}/uploads`, {
      method: "POST",
      headers: { "x-test-user": "u@local" },
      body: form,
    });
    assert.equal(uploadRes.status, 201);
    const upload = await uploadRes.json();
    assert.equal(upload.kind, "image");
    assert.equal(upload.url, `/api/acp-chat/sessions/${created.id}/uploads/${upload.id}/content`);
    const contentRes = await fetch(`${base}${upload.url}`, { headers });
    assert.equal(contentRes.status, 200);
    assert.match(contentRes.headers.get("content-type") ?? "", /image\/png/);
    assert.deepEqual(Buffer.from(await contentRes.arrayBuffer()), png);
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace routes: tree, file read/write conflict, raw image, git status/diff/stage/commit, exec SSE", async () => {
  const { root, workspace } = makeTempRoot();
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "node_modules", "pkg"), { recursive: true });
  fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "README.md"), "hello workspace\n");
  fs.writeFileSync(path.join(workspace, "src", "app.ts"), "export const answer = 42;\n");
  fs.writeFileSync(path.join(workspace, "node_modules", "pkg", "index.js"), "ignored\n");
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  fs.writeFileSync(path.join(workspace, "pixel.png"), png);
  fs.writeFileSync(path.join(workspace, "vector.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  fs.writeFileSync(path.join(workspace, "blob.bin"), Buffer.from([0, 1, 2, 3, 255]));
  const outside = path.join(root, "outside-secret.txt");
  fs.writeFileSync(outside, "secret");
  fs.symlinkSync(outside, path.join(workspace, "escape.txt"));

  const app = express();
  app.use(express.json());
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => (req.headers["x-test-user"] ? { email: String(req.headers["x-test-user"]) } : null),
    dataRoot: path.join(root, "data"),
    defaultCwd: workspace,
    availableHarnesses: () => [],
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "content-type": "application/json", "x-test-user": "u@local" };
  const qs = (params) => new URLSearchParams(params).toString();
  const readExecSse = async (response) => {
    const events = [];
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx = buf.indexOf("\n\n");
      while (idx >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = "message";
        let data = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (data) events.push({ event, data: JSON.parse(data) });
        idx = buf.indexOf("\n\n");
      }
    }
    return events;
  };
  try {
    assert.equal((await fetch(`${base}/api/acp-chat/workspace/tree?cwd=${encodeURIComponent(workspace)}`)).status, 401);

    const tree = await (await fetch(`${base}/api/acp-chat/workspace/tree?${qs({ cwd: workspace })}`, { headers })).json();
    const names = tree.entries.map((entry) => entry.name);
    assert.ok(names.includes("src"));
    assert.ok(names.includes("README.md"));
    assert.ok(!names.includes("node_modules"), "node_modules must be skipped");
    assert.ok(!names.includes(".git"), ".git must be skipped");
    assert.equal(tree.entries[0].kind, "dir");
    const subTree = await (await fetch(`${base}/api/acp-chat/workspace/tree?${qs({ cwd: workspace, path: "src" })}`, { headers })).json();
    assert.deepEqual(subTree.entries.map((entry) => entry.path), ["src/app.ts"]);
    const badTree = await fetch(`${base}/api/acp-chat/workspace/tree?${qs({ cwd: workspace, path: "../x" })}`, { headers });
    assert.equal(badTree.status, 400);
    assert.equal((await badTree.json()).code, "PATH_INVALID");

    const readRes = await fetch(`${base}/api/acp-chat/workspace/file?${qs({ cwd: workspace, path: "README.md" })}`, { headers });
    assert.equal(readRes.status, 200);
    const read = await readRes.json();
    assert.equal(read.kind, "text");
    assert.equal(read.text, "hello workspace\n");
    assert.equal(read.language, "markdown");
    const originalMtime = read.mtimeMs;
    const saveRes = await fetch(`${base}/api/acp-chat/workspace/file`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ cwd: workspace, path: "README.md", text: "hello edited\n", baseMtimeMs: originalMtime }),
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(fs.readFileSync(path.join(workspace, "README.md"), "utf8"), "hello edited\n");
    assert.notEqual(saved.mtimeMs, originalMtime);
    const conflict = await fetch(`${base}/api/acp-chat/workspace/file`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ cwd: workspace, path: "README.md", text: "stale write", baseMtimeMs: originalMtime }),
    });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "FILE_CHANGED");
    const escaped = await fetch(`${base}/api/acp-chat/workspace/file?${qs({ cwd: workspace, path: "escape.txt" })}`, { headers });
    assert.equal(escaped.status, 403);
    assert.equal((await escaped.json()).code, "PATH_OUTSIDE_WORKSPACE");
    const binary = await (await fetch(`${base}/api/acp-chat/workspace/file?${qs({ cwd: workspace, path: "blob.bin" })}`, { headers })).json();
    assert.equal(binary.kind, "binary");

    const image = await (await fetch(`${base}/api/acp-chat/workspace/file?${qs({ cwd: workspace, path: "pixel.png" })}`, { headers })).json();
    assert.equal(image.kind, "image");
    assert.match(image.rawUrl, /^\/api\/acp-chat\/workspace\/raw\?/);
    const rawRes = await fetch(`${base}${image.rawUrl}`, { headers });
    assert.equal(rawRes.status, 200);
    assert.match(rawRes.headers.get("content-type") ?? "", /image\/png/);
    assert.match(rawRes.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.deepEqual(Buffer.from(await rawRes.arrayBuffer()), png);
    const svgRaw = await fetch(`${base}/api/acp-chat/workspace/raw?${qs({ cwd: workspace, path: "vector.svg" })}`, { headers });
    assert.equal(svgRaw.status, 400);
    assert.equal((await svgRaw.json()).code, "UNSUPPORTED_PREVIEW");

    // Git: initialise a repo inside a separate folder to test status/diff/stage/commit.
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    git("config", "user.email", "test@local");
    git("config", "user.name", "Test User");
    fs.writeFileSync(path.join(repo, "tracked.txt"), "one\n");
    git("add", "tracked.txt");
    git("commit", "-q", "-m", "initial");
    fs.writeFileSync(path.join(repo, "tracked.txt"), "one\nchanged\n");
    fs.writeFileSync(path.join(repo, "new-file.txt"), "brand new\n");

    const notRepo = await (await fetch(`${base}/api/acp-chat/workspace/git?${qs({ cwd: workspace })}`, { headers })).json();
    assert.equal(notRepo.isRepo, false);
    const statusRes = await fetch(`${base}/api/acp-chat/workspace/git?${qs({ cwd: repo })}`, { headers });
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.isRepo, true);
    assert.equal(status.repoRoot, fs.realpathSync(repo));
    assert.equal(status.head.subject, "initial");
    const byPath = new Map(status.files.map((file) => [file.path, file]));
    assert.equal(byPath.get("tracked.txt").status, "M");
    assert.equal(byPath.get("new-file.txt").status, "??");

    const trackedDiff = await (await fetch(`${base}/api/acp-chat/workspace/git/diff?${qs({ cwd: repo, path: "tracked.txt" })}`, { headers })).json();
    assert.match(trackedDiff.unstagedDiff, /\+changed/);
    const untrackedDiff = await (await fetch(`${base}/api/acp-chat/workspace/git/diff?${qs({ cwd: repo, path: "new-file.txt" })}`, { headers })).json();
    assert.match(untrackedDiff.untrackedDiff, /\+brand new/);

    const staged = await fetch(`${base}/api/acp-chat/workspace/git/stage`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, paths: ["tracked.txt"], action: "stage" }),
    });
    assert.equal(staged.status, 200);
    const stagedBody = await staged.json();
    assert.equal(stagedBody.status.files.find((file) => file.path === "tracked.txt").status, "M");
    assert.equal(stagedBody.status.files.find((file) => file.path === "tracked.txt").index, "M");
    const unstaged = await fetch(`${base}/api/acp-chat/workspace/git/stage`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, paths: ["tracked.txt"], action: "unstage" }),
    });
    assert.equal(unstaged.status, 200);
    const unstagedBody = await unstaged.json();
    assert.equal(unstagedBody.status.files.find((file) => file.path === "tracked.txt").worktree, "M");

    await fetch(`${base}/api/acp-chat/workspace/git/stage`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, paths: ["tracked.txt", "new-file.txt"], action: "stage" }),
    });
    const emptyMessage = await fetch(`${base}/api/acp-chat/workspace/git/commit`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, message: "   " }),
    });
    assert.equal(emptyMessage.status, 400);
    assert.equal((await emptyMessage.json()).code, "MESSAGE_REQUIRED");
    const commitRes = await fetch(`${base}/api/acp-chat/workspace/git/commit`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, message: "workspace commit test" }),
    });
    assert.equal(commitRes.status, 200);
    const commit = await commitRes.json();
    assert.equal(commit.commit.subject, "workspace commit test");
    assert.match(commit.commit.hash, /^[0-9a-f]{7,}/);
    assert.equal(commit.status.files.length, 0);

    // Git history log + commit detail (show).
    const gitLogRes = await fetch(`${base}/api/acp-chat/workspace/git/log?${qs({ cwd: repo, limit: 5 })}`, { headers });
    assert.equal(gitLogRes.status, 200);
    const gitLog = await gitLogRes.json();
    assert.equal(gitLog.isRepo, true);
    assert.ok(gitLog.commits.length >= 2);
    assert.equal(gitLog.commits[0].shortHash, commit.commit.hash);
    assert.equal(gitLog.commits[0].subject, "workspace commit test");
    assert.match(gitLog.commits[0].date, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(gitLog.commits[1].subject, "initial");
    const gitShowRes = await fetch(`${base}/api/acp-chat/workspace/git/show?${qs({ cwd: repo, hash: commit.commit.hash })}`, { headers });
    assert.equal(gitShowRes.status, 200);
    const gitShow = await gitShowRes.json();
    assert.equal(gitShow.commit.hash, gitLog.commits[0].hash);
    assert.equal(gitShow.commit.subject, "workspace commit test");
    assert.equal(gitShow.commit.author, "Test User");
    assert.ok(gitShow.files.some((file) => file.path === "tracked.txt" && file.status === "M"));
    assert.ok(gitShow.files.some((file) => file.path === "new-file.txt" && file.status === "A"));
    assert.match(gitShow.diff, /\+changed/);
    assert.match(gitShow.diff, /\+brand new/);
    assert.equal(gitShow.truncated, false);
    const gitShowBad = await fetch(`${base}/api/acp-chat/workspace/git/show?${qs({ cwd: repo, hash: "HEAD;rm" })}`, { headers });
    assert.equal(gitShowBad.status, 400);
    assert.equal((await gitShowBad.json()).code, "COMMIT_INVALID");
    const gitShowMissing = await fetch(`${base}/api/acp-chat/workspace/git/show?${qs({ cwd: repo, hash: "deadbeef" })}`, { headers });
    assert.equal(gitShowMissing.status, 404);
    assert.equal((await gitShowMissing.json()).code, "COMMIT_NOT_FOUND");
    const notRepoLog = await (await fetch(`${base}/api/acp-chat/workspace/git/log?${qs({ cwd: workspace })}`, { headers })).json();
    assert.equal(notRepoLog.isRepo, false);

    // Exec SSE: stdout/stderr/exit, non-zero exit, cancel, validation.
    const execOk = await fetch(`${base}/api/acp-chat/workspace/exec`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, command: "printf out-ok; printf err-ok >&2; pwd" }),
    });
    assert.equal(execOk.status, 200);
    assert.match(execOk.headers.get("content-type") ?? "", /text\/event-stream/);
    const okEvents = await readExecSse(execOk);
    assert.equal(okEvents[0].event, "start");
    assert.equal(okEvents.at(-1).event, "exit");
    assert.equal(okEvents.at(-1).data.exitCode, 0);
    assert.match(okEvents.filter((e) => e.event === "stdout").map((e) => e.data.text).join(""), /out-ok/);
    assert.match(okEvents.filter((e) => e.event === "stderr").map((e) => e.data.text).join(""), /err-ok/);
    assert.match(okEvents.filter((e) => e.event === "stdout").map((e) => e.data.text).join(""), new RegExp(fs.realpathSync(repo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    const execFail = await fetch(`${base}/api/acp-chat/workspace/exec`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, command: "echo boom; exit 3" }),
    });
    const failEvents = await readExecSse(execFail);
    assert.equal(failEvents.at(-1).data.exitCode, 3);

    const execEmpty = await fetch(`${base}/api/acp-chat/workspace/exec`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, command: "  " }),
    });
    assert.equal(execEmpty.status, 400);
    assert.equal((await execEmpty.json()).code, "COMMAND_REQUIRED");

    const execSleep = await fetch(`${base}/api/acp-chat/workspace/exec`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, command: "echo begin; sleep 15; echo never" }),
    });
    const reader = execSleep.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let runId = null;
    let prefix = "";
    while (!runId) {
      const { done, value } = await reader.read();
      assert.ok(!done, "sleep should not finish before cancel");
      buffer += decoder.decode(value, { stream: true });
      const match = /event: start\ndata: (\{.*\})\n\n/.exec(buffer);
      if (match) {
        runId = JSON.parse(match[1]).runId;
        prefix = buffer.slice(match.index + match[0].length);
      }
    }
    const startedCancel = Date.now();
    const cancelRes = await fetch(`${base}/api/acp-chat/workspace/exec/${runId}/cancel`, { method: "POST", headers, body: "{}" });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).cancelled, true);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      prefix += decoder.decode(value, { stream: true });
    }
    assert.ok(Date.now() - startedCancel < 5_000, "cancel should stop sleep promptly");
    assert.match(prefix, /event: exit/);
    assert.ok(!prefix.includes("never"), "cancelled command must not run trailing echo");
    const cancelAgain = await fetch(`${base}/api/acp-chat/workspace/exec/${runId}/cancel`, { method: "POST", headers, body: "{}" });
    assert.equal((await cancelAgain.json()).cancelled, false);

    // ── Workspace entry mutations: create file/dir, rename, delete ───────────
    const entryPost = async (route, body) => {
      const res = await fetch(`${base}/api/acp-chat/workspace/entry${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ cwd: workspace, ...body }),
      });
      return { status: res.status, body: await res.json() };
    };
    assert.equal((await entryPost("", { path: "missing/child.txt", kind: "file" })).body.code, "PARENT_NOT_FOUND");
    const mkDir = await entryPost("", { path: "notes", kind: "dir" });
    assert.equal(mkDir.status, 201);
    assert.equal(mkDir.body.kind, "dir");
    const mkFile = await entryPost("", { path: "notes/todo.md", kind: "file", content: "first line\n" });
    assert.equal(mkFile.status, 201);
    assert.equal(fs.readFileSync(path.join(workspace, "notes", "todo.md"), "utf8"), "first line\n");
    const dupFile = await entryPost("", { path: "notes/todo.md", kind: "file" });
    assert.equal(dupFile.status, 409);
    assert.equal(dupFile.body.code, "ENTRY_EXISTS");
    const gitProtected = await entryPost("", { path: ".git/hook.sh", kind: "file" });
    assert.equal(gitProtected.status, 403);
    assert.equal(gitProtected.body.code, "PROTECTED_PATH");
    const outsideDir = path.join(root, "outside-dir");
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(workspace, "escape-dir"));
    const escapeCreate = await entryPost("", { path: "escape-dir/pwn.txt", kind: "file" });
    assert.equal(escapeCreate.status, 403);
    assert.equal(escapeCreate.body.code, "PATH_OUTSIDE_WORKSPACE");
    assert.ok(!fs.existsSync(path.join(outsideDir, "pwn.txt")));

    const renameOk = await entryPost("/rename", { from: "notes/todo.md", to: "notes/done.md" });
    assert.equal(renameOk.status, 200);
    assert.equal(renameOk.body.to, "notes/done.md");
    assert.ok(fs.existsSync(path.join(workspace, "notes", "done.md")));
    assert.ok(!fs.existsSync(path.join(workspace, "notes", "todo.md")));
    const renameExists = await entryPost("/rename", { from: "notes/done.md", to: "README.md" });
    assert.equal(renameExists.status, 409);
    const renameInto = await entryPost("/rename", { from: "notes", to: "notes/sub" });
    assert.equal(renameInto.status, 400);
    assert.equal(renameInto.body.code, "MOVE_INTO_SELF");
    const renameGit = await entryPost("/rename", { from: "README.md", to: ".git/README.md" });
    assert.equal(renameGit.status, 403);
    const renameMissing = await entryPost("/rename", { from: "nope.txt", to: "nope2.txt" });
    assert.equal(renameMissing.status, 404);

    const deleteLink = await entryPost("/delete", { path: "escape.txt" });
    assert.equal(deleteLink.status, 200);
    assert.ok(!fs.existsSync(path.join(workspace, "escape.txt")), "deleting a symlink removes the link itself");
    assert.equal(fs.readFileSync(outside, "utf8"), "secret", "symlink target outside workspace stays untouched");
    const deleteFile = await entryPost("/delete", { path: "notes/done.md" });
    assert.equal(deleteFile.status, 200);
    assert.ok(!fs.existsSync(path.join(workspace, "notes", "done.md")));
    const deleteAgain = await entryPost("/delete", { path: "notes/done.md" });
    assert.equal(deleteAgain.status, 404);
    fs.writeFileSync(path.join(workspace, "notes", "nested.txt"), "nested\n");
    const deleteDir = await entryPost("/delete", { path: "notes" });
    assert.equal(deleteDir.status, 200);
    assert.ok(!fs.existsSync(path.join(workspace, "notes")));
    const deleteGit = await entryPost("/delete", { path: ".git" });
    assert.equal(deleteGit.status, 403);

    // ── Git branches: list, create, checkout, validation ────────────────────
    const branchList = await (await fetch(`${base}/api/acp-chat/workspace/git/branches?${qs({ cwd: repo })}`, { headers })).json();
    assert.equal(branchList.isRepo, true);
    assert.equal(branchList.current, branchList.branches.find((b) => b.current)?.name);
    assert.ok(branchList.branches.some((b) => b.current));
    const checkoutPost = async (branch, create = false) => {
      const res = await fetch(`${base}/api/acp-chat/workspace/git/checkout`, {
        method: "POST",
        headers,
        body: JSON.stringify({ cwd: repo, branch, create }),
      });
      return { status: res.status, body: await res.json() };
    };
    const createBranch = await checkoutPost("feature/ui", true);
    assert.equal(createBranch.status, 200);
    assert.equal(createBranch.body.branch, "feature/ui");
    assert.equal(createBranch.body.status.branch, "feature/ui");
    assert.equal((await checkoutPost("feature/ui", true)).status, 409);
    assert.equal((await checkoutPost("bad..name", false)).body.code, "BRANCH_INVALID");
    assert.equal((await checkoutPost("-evilthen", false)).body.code, "BRANCH_INVALID");
    assert.equal((await checkoutPost("no-such-branch", false)).status, 404);
    const backToMain = await checkoutPost(branchList.current, false);
    assert.equal(backToMain.status, 200);
    assert.equal(backToMain.body.status.branch, branchList.current);
    const branchesAfter = await (await fetch(`${base}/api/acp-chat/workspace/git/branches?${qs({ cwd: repo })}`, { headers })).json();
    assert.ok(branchesAfter.branches.some((b) => b.name === "feature/ui" && !b.current));

    // ── Real PTY terminal: input, cd persistence, resize, Ctrl-C, cancel ────
    // Keep the user's shell for the app; tests pin /bin/sh so startup rc files
    // don't add several seconds of nondeterministic latency.
    const previousShell = process.env.SHELL;
    process.env.SHELL = "/bin/sh";
    assert.equal(
      (await fetch(`${base}/api/acp-chat/workspace/pty`, { method: "POST", body: JSON.stringify({ cwd: repo }) })).status,
      401,
    );
    const ptyRes = await fetch(`${base}/api/acp-chat/workspace/pty`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd: repo, cols: 100, rows: 30 }),
    });
    assert.equal(ptyRes.status, 200);
    assert.match(ptyRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const ptyReader = ptyRes.body.getReader();
    const ptyDecoder = new TextDecoder();
    let ptyBuffer = "";
    let ptyText = "";
    let ptyRunId = null;
    let ptyExit = null;
    const ptyEvents = [];
    let ptyDone = false;
    const ptyPump = (async () => {
      try {
        for (;;) {
          const { done, value } = await ptyReader.read();
          if (done) break;
          ptyBuffer += ptyDecoder.decode(value, { stream: true });
          let idx = ptyBuffer.indexOf("\n\n");
          while (idx >= 0) {
            const frame = ptyBuffer.slice(0, idx);
            ptyBuffer = ptyBuffer.slice(idx + 2);
            let event = "message";
            let data = "";
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) event = line.slice(6).trim();
              else if (line.startsWith("data:")) data += line.slice(5).trim();
            }
            if (data) {
              const parsed = { event, data: JSON.parse(data) };
              ptyEvents.push(parsed);
              if (event === "start") ptyRunId = parsed.data.runId;
              else if (event === "data") ptyText += String(parsed.data.data ?? "");
              else if (event === "exit") ptyExit = parsed.data;
            }
            idx = ptyBuffer.indexOf("\n\n");
          }
        }
      } finally {
        ptyDone = true;
      }
    })();
    const waitPty = async (predicate, label, timeoutMs = 8000) => {
      const started = Date.now();
      while (!predicate()) {
        if (Date.now() - started > timeoutMs) throw new Error(`PTY wait timeout: ${label}\n${ptyText.slice(-800)}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const ptyPost = async (suffix, body) => {
      const res = await fetch(`${base}/api/acp-chat/workspace/pty/${ptyRunId}${suffix}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    await waitPty(() => Boolean(ptyRunId), "start event");
    assert.equal(ptyEvents[0].event, "start");
    assert.equal(ptyEvents[0].data.cwd, fs.realpathSync(repo));
    assert.equal((await ptyPost("/input", { data: "printf 'MARK_A:%s\\n' \"$PWD\"\n" })).status, 200);
    await waitPty(() => ptyText.includes(`MARK_A:${fs.realpathSync(repo)}`), "MARK_A with cwd");
    await ptyPost("/input", { data: "cd src\n" });
    await ptyPost("/input", { data: "printf 'MARK_B:%s\\n' \"$PWD\"\n" });
    await waitPty(() => /MARK_B:.*\/src/.test(ptyText), "cd persisted across inputs");
    await ptyPost("/input", { data: "stty size\n" });
    await waitPty(() => ptyText.includes("30 100"), "initial pty size");
    const resizeRes = await ptyPost("/resize", { cols: 120, rows: 40 });
    assert.equal(resizeRes.status, 200);
    assert.equal(resizeRes.body.cols, 120);
    const beforeResizeCheck = ptyText.length;
    await ptyPost("/input", { data: "stty size\n" });
    await waitPty(() => ptyText.slice(beforeResizeCheck).includes("40 120"), "resized pty dimensions");
    // Ctrl-C must interrupt a foreground sleep and return to the same shell.
    const beforeInterrupt = ptyText.length;
    await ptyPost("/input", { data: "sleep 15\n" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    await ptyPost("/input", { data: "\x03" });
    await ptyPost("/input", { data: "printf 'AFTER_%s\\n' 'INT'\n" });
    await waitPty(() => ptyText.slice(beforeInterrupt).includes("AFTER_INT"), "Ctrl-C returns shell prompt", 4000);
    assert.equal((await ptyPost("/input", { data: 123 })).body.code, "DATA_REQUIRED");
    const cancelPty = await ptyPost("/cancel", {});
    assert.equal(cancelPty.status, 200);
    assert.equal(cancelPty.body.cancelled, true);
    await Promise.race([ptyPump, new Promise((_, reject) => setTimeout(() => reject(new Error("pty stream did not close")), 6000))]);
    assert.ok(ptyDone);
    assert.equal(ptyExit?.runId, ptyRunId);
    const cancelPtyAgain = await ptyPost("/cancel", {});
    assert.equal(cancelPtyAgain.body.cancelled, false);
    const missingPty = await fetch(`${base}/api/acp-chat/workspace/pty/pty-missing/input`, {
      method: "POST",
      headers,
      body: JSON.stringify({ data: "x" }),
    });
    assert.equal(missingPty.status, 404);
    process.env.SHELL = previousShell;
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("outcomes routes: session projection, workspace aggregation, errors and auth", async () => {
  const { root, workspace } = makeTempRoot();
  const otherWorkspace = path.join(root, "other-workspace");
  fs.mkdirSync(otherWorkspace, { recursive: true });
  const plainWorkspace = path.join(root, "plain-workspace");
  fs.mkdirSync(plainWorkspace, { recursive: true });
  const realWorkspace = fs.realpathSync(workspace);
  const realOther = fs.realpathSync(otherWorkspace);
  const realPlain = fs.realpathSync(plainWorkspace);
  const dataRoot = path.join(root, "data");
  const storeDir = path.join(dataRoot, "acp-chat");
  fs.mkdirSync(storeDir, { recursive: true });

  const seed = (record) => {
    fs.writeFileSync(path.join(storeDir, `${record.id}.json`), JSON.stringify(record, null, 2));
  };
  const t1 = "2026-12-25T01:00:00.000Z";
  const t2 = "2026-12-25T02:00:00.000Z";
  const t3 = "2026-12-25T03:00:00.000Z";
  const recordA = {
    id: "acp-out-a",
    harness: "doubao",
    cwd: realWorkspace,
    model: null,
    title: "产出会话 A",
    createdAt: t1,
    updatedAt: t2,
    contextUsage: { cost: { amount: 0.1, currency: "USD" } },
    turns: [
      {
        id: "turn-a1",
        at: t1,
        userText: "写方案并跑测试",
        status: "done",
        durationMs: 900,
        usage: { inputTokens: 11, outputTokens: 22 },
        blocks: [
          {
            kind: "toolTrail",
            id: "tool-doc",
            name: "修改文件",
            toolKind: "edit",
            status: "ok",
            resultSummary: "updated",
            diffs: [{ path: "docs/plan.md", oldText: "# 方案\n", newText: "# 方案 A\n正文\n" }],
          },
          {
            kind: "toolTrail",
            id: "tool-verify",
            name: "运行测试",
            toolKind: "execute",
            status: "ok",
            argsSummary: "node --test facet/acp-chat.test.mjs",
            rawInputText: '{"command":"node --test facet/acp-chat.test.mjs"}',
            resultSummary: "9 pass",
          },
          {
            kind: "toolTrail",
            id: "tool-rule",
            name: "修改约束",
            toolKind: "edit",
            status: "ok",
            diffs: [{ path: "constraints/outcomes.md", oldText: "a\n", newText: "b\n" }],
          },
        ],
      },
    ],
  };
  const recordB = {
    id: "acp-out-b",
    harness: "doubao",
    cwd: realWorkspace,
    model: null,
    title: "产出会话 B",
    createdAt: t2,
    updatedAt: t3,
    contextUsage: { cost: { amount: 0.2, currency: "USD" } },
    turns: [
      {
        id: "turn-b1",
        at: t3,
        userText: "继续更新方案",
        status: "done",
        blocks: [
          {
            kind: "toolTrail",
            id: "tool-doc-b",
            name: "修改文件",
            toolKind: "edit",
            status: "ok",
            diffs: [{ path: "docs/plan.md", oldText: "# 方案 A\n正文\n", newText: "# 方案 B\n正文\n" }],
          },
          {
            kind: "toolTrail",
            id: "tool-memory",
            name: "写入记忆",
            toolKind: "edit",
            status: "ok",
            rawInputText: '{"content":"偏好：产出物优先"}',
            resultSummary: "saved",
          },
        ],
      },
    ],
  };
  const recordOther = {
    id: "acp-out-other",
    harness: "doubao",
    cwd: realOther,
    model: null,
    title: "别的目录",
    createdAt: t1,
    updatedAt: t3,
    turns: [
      {
        id: "turn-other",
        at: t3,
        status: "done",
        blocks: [
          {
            kind: "toolTrail",
            id: "tool-other",
            name: "修改文件",
            toolKind: "edit",
            status: "ok",
            diffs: [{ path: "docs/plan.md", oldText: "x", newText: "y" }],
          },
        ],
      },
    ],
  };
  const recordPlain = {
    id: "acp-out-plain",
    harness: "doubao",
    cwd: realPlain,
    model: null,
    title: "纯文本",
    createdAt: t1,
    updatedAt: t1,
    turns: [
      {
        id: "turn-plain",
        at: t1,
        userText: "你好",
        status: "done",
        blocks: [{ kind: "text", id: "text-plain", text: "你好" }],
      },
    ],
  };
  seed(recordA);
  seed(recordB);
  seed(recordOther);
  seed(recordPlain);
  fs.mkdirSync(path.join(realWorkspace, "docs"), { recursive: true });
  fs.mkdirSync(path.join(realWorkspace, "constraints"), { recursive: true });
  fs.writeFileSync(path.join(realWorkspace, "docs/plan.md"), "# 方案 B\n正文\n");
  fs.writeFileSync(path.join(realWorkspace, "constraints/outcomes.md"), "b\n");

  const app = express();
  app.use(express.json());
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => (req.headers["x-test-user"] ? { email: String(req.headers["x-test-user"]) } : null),
    dataRoot,
    defaultCwd: workspace,
    availableHarnesses: () => [],
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "x-test-user": "u@local" };
  const qs = (params) => new URLSearchParams(params).toString();
  try {
    assert.equal((await fetch(`${base}/api/acp-chat/outcomes?${qs({ cwd: realWorkspace })}`)).status, 401);

    const sessionRes = await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-out-a" })}`, { headers });
    assert.equal(sessionRes.status, 200);
    const sessionBody = await sessionRes.json();
    assert.equal(sessionBody.scope, "session");
    assert.equal(sessionBody.sessionId, "acp-out-a");
    assert.equal(sessionBody.cwd, realWorkspace);
    assert.deepEqual(sessionBody.outcomes.map((o) => o.kind).sort(), ["document", "rule_change", "verification"]);
    const doc = sessionBody.outcomes.find((o) => o.kind === "document");
    assert.equal(doc.title, "方案 A");
    assert.equal(doc.occurrences.length, 1);
    assert.equal(doc.occurrences[0].sessionId, "acp-out-a");
    assert.equal(doc.occurrences[0].turnId, "turn-a1");
    assert.equal(doc.status, "produced");
    assert.equal(doc.occurrences[0].turnDurationMs, 900);
    assert.deepEqual(doc.occurrences[0].turnTokens, { input: 11, output: 22, total: 33 });
    assert.deepEqual(doc.cost, {
      durationMs: null,
      toolCalls: 1,
      turnCount: 1,
      turnDurationMs: 900,
      tokens: { input: 11, output: 22, total: 33 },
    });
    assert.equal(doc.freshness.state, "modified");
    assert.ok(doc.freshness.checkedAt);
    const rule = sessionBody.outcomes.find((o) => o.kind === "rule_change");
    assert.equal(rule.status, "pending_confirmation");
    assert.equal(rule.freshness.state, "ok");
    const verify = sessionBody.outcomes.find((o) => o.kind === "verification");
    assert.equal(verify.status, "verified");
    assert.equal(verify.freshness, undefined);
    assert.equal(rule.diff.path, "constraints/outcomes.md");
    assert.equal(rule.diff.oldText, "a\n");
    assert.equal(rule.diff.newText, "b\n");

    const jsonHeaders = { ...headers, "content-type": "application/json" };
    const ruleOccurrenceId = rule.occurrences[0].id;
    const confirmRes = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "acp-out-a", occurrenceId: ruleOccurrenceId, decision: "confirm", note: "LGTM" }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmBody = await confirmRes.json();
    assert.equal(confirmBody.status, "confirmed");
    assert.equal(confirmBody.review.actor, "u@local");
    assert.equal(confirmBody.review.note, "LGTM");
    const ledgerFile = path.join(storeDir, "rule-reviews.json");
    assert.equal(fs.existsSync(ledgerFile), true);
    assert.equal(JSON.parse(fs.readFileSync(ledgerFile, "utf8"))[ruleOccurrenceId].decision, "confirm");

    const afterConfirm = await (
      await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-out-a" })}`, { headers })
    ).json();
    const confirmedRule = afterConfirm.outcomes.find((o) => o.kind === "rule_change");
    assert.equal(confirmedRule.status, "confirmed");
    assert.equal(confirmedRule.review.decision, "confirm");
    assert.equal(confirmedRule.review.actor, "u@local");

    const workspaceConfirmed = await (
      await fetch(`${base}/api/acp-chat/outcomes?${qs({ cwd: realWorkspace })}`, { headers })
    ).json();
    assert.equal(workspaceConfirmed.outcomes.find((o) => o.kind === "rule_change").status, "confirmed");

    const rejectRes = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "acp-out-a", occurrenceId: ruleOccurrenceId, decision: "reject" }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal((await rejectRes.json()).status, "rejected");

    const resetRes = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "acp-out-a", occurrenceId: ruleOccurrenceId, decision: "reset" }),
    });
    assert.equal(resetRes.status, 200);
    const resetBody = await resetRes.json();
    assert.equal(resetBody.status, "pending_confirmation");
    assert.equal(resetBody.review, null);
    assert.deepEqual(JSON.parse(fs.readFileSync(ledgerFile, "utf8")), {});

    const invalidDecision = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "acp-out-a", occurrenceId: ruleOccurrenceId, decision: "approve" }),
    });
    assert.equal(invalidDecision.status, 400);
    assert.equal((await invalidDecision.json()).code, "DECISION_INVALID");

    const unknownOccurrence = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "acp-out-a", occurrenceId: "missing-occ", decision: "confirm" }),
    });
    assert.equal(unknownOccurrence.status, 404);
    assert.equal((await unknownOccurrence.json()).code, "OCCURRENCE_NOT_FOUND");

    const nonRuleOccurrence = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "acp-out-a", occurrenceId: doc.occurrences[0].id, decision: "confirm" }),
    });
    assert.equal(nonRuleOccurrence.status, 400);
    assert.equal((await nonRuleOccurrence.json()).code, "NOT_RULE_OCCURRENCE");

    const missingTarget = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ occurrenceId: ruleOccurrenceId, decision: "confirm" }),
    });
    assert.equal(missingTarget.status, 400);
    assert.equal((await missingTarget.json()).code, "REVIEW_TARGET_REQUIRED");

    const missingRuleSession = await fetch(`${base}/api/acp-chat/outcomes/rule-review`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ sessionId: "no-such-session", occurrenceId: ruleOccurrenceId, decision: "confirm" }),
    });
    assert.equal(missingRuleSession.status, 404);
    assert.equal((await missingRuleSession.json()).code, "NO_SESSION");
    assert.equal(sessionBody.resource.turnCount, 1);
    assert.equal(sessionBody.resource.toolCallCount, 3);
    assert.equal(sessionBody.resource.durationMs, 900);
    assert.deepEqual(sessionBody.resource.tokens, { input: 11, output: 22, total: 33 });
    assert.equal(sessionBody.resource.sessionCount, 1);
    assert.ok(typeof sessionBody.generatedAt === "string");

    const missingSession = await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "no-such-session" })}`, { headers });
    assert.equal(missingSession.status, 404);
    assert.equal((await missingSession.json()).code, "NO_SESSION");

    const workspaceRes = await fetch(`${base}/api/acp-chat/outcomes?${qs({ cwd: realWorkspace })}`, { headers });
    assert.equal(workspaceRes.status, 200);
    const workspaceBody = await workspaceRes.json();
    assert.equal(workspaceBody.scope, "workspace");
    assert.equal(workspaceBody.cwd, realWorkspace);
    assert.deepEqual(workspaceBody.sessionIds, ["acp-out-b", "acp-out-a"]);
    const wsDoc = workspaceBody.outcomes.find((o) => o.kind === "document");
    assert.equal(wsDoc.occurrences.length, 2);
    assert.deepEqual(
      wsDoc.occurrences.map((o) => o.sessionId),
      ["acp-out-b", "acp-out-a"],
    );
    assert.equal(wsDoc.title, "方案 B");
    const workspaceMemory = workspaceBody.outcomes.find((o) => o.kind === "memory" && o.status === "recorded");
    assert.ok(workspaceMemory);
    assert.equal(workspaceMemory.memoryContent, "偏好：产出物优先");
    assert.equal(workspaceBody.resource.sessionCount, 2);
    assert.equal(workspaceBody.resource.turnCount, 2);
    assert.equal(workspaceBody.resource.durationMs, 900);
    assert.deepEqual(workspaceBody.resource.tokens, { input: 11, output: 22, total: 33 });
    assert.deepEqual(workspaceBody.resource.costs, [{ amount: 0.3, currency: "USD" }]);
    assert.deepEqual(workspaceBody.resource.cost, { amount: 0.3, currency: "USD" });
    assert.equal(wsDoc.freshness.state, "ok");
    assert.equal(wsDoc.cost.turnCount, 2);
    assert.equal(wsDoc.cost.turnDurationMs, 900);
    assert.deepEqual(wsDoc.cost.tokens, { input: 11, output: 22, total: 33 });
    assert.equal(workspaceBody.outcomes.find((o) => o.kind === "rule_change").freshness.state, "ok");
    assert.equal(workspaceBody.outcomes.some((o) => o.occurrences.some((occ) => occ.sessionId === "acp-out-other")), false);

    fs.rmSync(path.join(realWorkspace, "constraints/outcomes.md"));
    fs.writeFileSync(path.join(realWorkspace, "docs/plan.md"), "# 方案 B\n外部改\n");
    const changedBody = await (
      await fetch(`${base}/api/acp-chat/outcomes?${qs({ cwd: realWorkspace })}`, { headers })
    ).json();
    const changedDoc = changedBody.outcomes.find((o) => o.kind === "document");
    assert.equal(changedDoc.freshness.state, "modified");
    assert.equal(changedDoc.freshness.reason, "文件内容与最近记录不一致");
    const missingRule = changedBody.outcomes.find((o) => o.kind === "rule_change");
    assert.equal(missingRule.freshness.state, "missing");

    const plainRes = await fetch(`${base}/api/acp-chat/outcomes?${qs({ cwd: realPlain })}`, { headers });
    assert.equal(plainRes.status, 200);
    const plainBody = await plainRes.json();
    assert.deepEqual(plainBody.outcomes, []);
    assert.deepEqual(plainBody.sessionIds, ["acp-out-plain"]);
    assert.equal(plainBody.resource.turnCount, 1);
    assert.equal(plainBody.resource.toolCallCount, 0);
    assert.equal(plainBody.resource.durationMs, null);
    assert.deepEqual(plainBody.resource.tokens, { input: null, output: null, total: null });
    assert.equal(plainBody.resource.cost, null);

    const badCwd = await fetch(`${base}/api/acp-chat/outcomes?${qs({ cwd: path.join(root, "missing-dir") })}`, { headers });
    assert.equal(badCwd.status, 400);
    assert.equal((await badCwd.json()).code, "CWD_NOT_FOUND");
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeMemoryRbacStore() {
  const policies = new Map();
  return {
    policies,
    upsertCalls: [],
    revokeCalls: [],
    async upsertPolicy(policy, meta = {}) {
      this.upsertCalls.push({ policy, meta });
      const prev = policies.get(policy.id);
      const now = new Date().toISOString();
      const row = {
        ...policy,
        actor: meta.actor ?? null,
        created_at: prev?.created_at ?? now,
        updated_at: now,
        revoked_at: null,
      };
      policies.set(policy.id, row);
      return row;
    },
    async revokePolicy(id, meta = {}) {
      this.revokeCalls.push({ id, meta });
      const prev = policies.get(id);
      if (!prev) return null;
      const row = { ...prev, revoked_at: new Date().toISOString(), revoked_by: meta.actor ?? null };
      policies.set(id, row);
      return row;
    },
    async livePolicies() {
      return [...policies.values()].filter((p) => !p.revoked_at);
    },
  };
}

test("routes: rule publish/revoke, facet-rbac directives into RBAC store, ACP turns carry published rules", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const realWorkspace = fs.realpathSync(workspace);
  fs.mkdirSync(path.join(realWorkspace, "constraints"), { recursive: true });
  fs.mkdirSync(path.join(realWorkspace, "rules"), { recursive: true });
  const rbacRuleText = [
    "# 规则：禁止无确认执行",
    "",
    "```json facet-rbac",
    JSON.stringify({
      id: "deny-exec",
      principal: { kind: "agent", id: "acp-chat" },
      resource: "api:acp-chat/exec",
      actions: ["create"],
      effect: "deny",
      mode: "enforce",
    }),
    "```",
    "",
  ].join("\n");
  const plainRuleText = "# 纯文本规则\n\n保持简洁。\n";
  const badRuleText = [
    "# 坏指令规则",
    "",
    "```json facet-rbac",
    '{"id":"bad","principal":{"kind":"agent","id":"acp-chat"},"resource":"*","actions":["purge"],"effect":"deny"}',
    "```",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(realWorkspace, "constraints/publish-rule.md"), rbacRuleText);
  fs.writeFileSync(path.join(realWorkspace, "rules/plain-rule.md"), plainRuleText);
  fs.writeFileSync(path.join(realWorkspace, "rules/bad-rule.md"), badRuleText);
  fs.writeFileSync(path.join(realWorkspace, "rules/stale-rule.md"), "旧\n");

  const dataRoot = path.join(root, "data");
  const storeDir = path.join(dataRoot, "acp-chat");
  fs.mkdirSync(storeDir, { recursive: true });
  const t0 = "2026-12-25T01:00:00.000Z";
  const seed = (record) => fs.writeFileSync(path.join(storeDir, `${record.id}.json`), JSON.stringify(record, null, 2));
  const editBlock = (id, relPath, oldText, newText) => ({
    kind: "toolTrail",
    id,
    name: "修改文件",
    toolKind: "edit",
    argsSummary: relPath,
    status: "ok",
    diffs: [{ path: relPath, oldText, newText }],
  });
  seed({
    id: "acp-pub-a",
    harness: "doubao",
    cwd: realWorkspace,
    model: null,
    title: "发布测试会话",
    createdAt: t0,
    updatedAt: t0,
    turns: [
      {
        id: "turn-pub-1",
        at: t0,
        userText: "写入三条规则",
        status: "done",
        blocks: [
          editBlock("pub-rule-block", "constraints/publish-rule.md", "", rbacRuleText),
          editBlock("pub-plain-block", "rules/plain-rule.md", "", plainRuleText),
          editBlock("pub-bad-block", "rules/bad-rule.md", "", badRuleText),
        ],
      },
    ],
  });
  seed({
    id: "acp-pub-stale",
    harness: "doubao",
    cwd: realWorkspace,
    model: null,
    title: "旧 occurrence 测试",
    createdAt: "2026-12-25T01:10:00.000Z",
    updatedAt: "2026-12-25T01:15:00.000Z",
    turns: [
      {
        id: "turn-stale-1",
        at: "2026-12-25T01:10:00.000Z",
        userText: "写第一版",
        status: "done",
        blocks: [editBlock("stale-old", "rules/stale-rule.md", "", "第一版\n")],
      },
      {
        id: "turn-stale-2",
        at: "2026-12-25T01:15:00.000Z",
        userText: "写第二版",
        status: "done",
        blocks: [editBlock("stale-new", "rules/stale-rule.md", "第一版\n", "第二版\n")],
      },
    ],
  });
  fs.writeFileSync(path.join(realWorkspace, "rules/stale-rule.md"), "第二版\n");

  const app = express();
  app.use(express.json());
  const rbacStore = makeMemoryRbacStore();
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => (req.headers["x-test-user"] ? { email: String(req.headers["x-test-user"]) } : null),
    dataRoot,
    defaultCwd: realWorkspace,
    availableHarnesses: () => ["claude-code"],
    spawnSpecFor: spawnSpecFor(agent),
    rbacStore,
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "x-test-user": "u@local", "content-type": "application/json" };
  const qs = (params) => new URLSearchParams(params).toString();
  const post = (url, body) => fetch(`${base}${url}`, { method: "POST", headers, body: JSON.stringify(body) });

  try {
    // 初始状态：规则待确认、无 publication。
    const initial = await (await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-pub-a" })}`, { headers })).json();
    assert.equal(initial.outcomes.length, 3);
    const ruleCard = initial.outcomes.find((o) => o.path === "constraints/publish-rule.md");
    assert.equal(ruleCard.status, "pending_confirmation");
    assert.equal(ruleCard.publication, undefined);
    const ruleOccurrenceId = ruleCard.occurrences[0].id;
    const plainCard = initial.outcomes.find((o) => o.path === "rules/plain-rule.md");
    const badCard = initial.outcomes.find((o) => o.path === "rules/bad-rule.md");

    // 未确认 → 拒绝发布。
    const notConfirmed = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-a",
      occurrenceId: ruleOccurrenceId,
    });
    assert.equal(notConfirmed.status, 409);
    assert.equal((await notConfirmed.json()).code, "RULE_NOT_CONFIRMED");
    assert.equal(fs.existsSync(path.join(storeDir, "rule-publications.json")), false);

    // 确认后发布非法 RBAC 规则 → 拒绝且无 active 记录。
    await post("/api/acp-chat/outcomes/rule-review", {
      sessionId: "acp-pub-a",
      occurrenceId: badCard.occurrences[0].id,
      decision: "confirm",
    });
    const badPublish = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-a",
      occurrenceId: badCard.occurrences[0].id,
    });
    assert.equal(badPublish.status, 400);
    const badBody = await badPublish.json();
    assert.equal(badBody.code, "RULE_RBAC_INVALID");
    assert.match(badBody.error, /未知 action：purge/);
    assert.equal(rbacStore.policies.size, 0);

    // 旧 occurrence → RULE_OCCURRENCE_STALE。
    const staleOutcomes = await (await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-pub-stale" })}`, { headers })).json();
    const staleCard = staleOutcomes.outcomes.find((o) => o.path === "rules/stale-rule.md");
    const [staleLatest, staleOld] = staleCard.occurrences;
    await post("/api/acp-chat/outcomes/rule-review", {
      sessionId: "acp-pub-stale",
      occurrenceId: staleOld.id,
      decision: "confirm",
    });
    const staleRes = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-stale",
      occurrenceId: staleOld.id,
    });
    assert.equal(staleRes.status, 409);
    assert.equal((await staleRes.json()).code, "RULE_OCCURRENCE_STALE");
    assert.notEqual(staleLatest.id, staleOld.id);

    // 确认并发布带 RBAC 指令的规则。
    const confirmRes = await post("/api/acp-chat/outcomes/rule-review", {
      sessionId: "acp-pub-a",
      occurrenceId: ruleOccurrenceId,
      decision: "confirm",
      note: "同意发布",
    });
    assert.equal(confirmRes.status, 200);
    const publishRes = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-a",
      occurrenceId: ruleOccurrenceId,
    });
    assert.equal(publishRes.status, 200);
    const publishBody = await publishRes.json();
    assert.equal(publishBody.ok, true);
    assert.equal(publishBody.publication.status, "active");
    assert.equal(publishBody.publication.publishedBy, "u@local");
    assert.equal(publishBody.publication.path, "constraints/publish-rule.md");
    assert.equal(publishBody.publication.rbacPolicies.length, 1);
    const pubId = publishBody.publication.publicationId;
    const policyId = `rulepub:${pubId}:deny-exec`;
    assert.equal(publishBody.publication.rbacPolicies[0].policyId, policyId);
    assert.equal(publishBody.activeRuleCount, 1);
    const storedPolicy = rbacStore.policies.get(policyId);
    assert.equal(storedPolicy.mode, "enforce");
    assert.equal(storedPolicy.effect, "deny");
    assert.equal(storedPolicy.revoked_at, null);
    assert.equal(rbacStore.upsertCalls.at(-1).meta.actor, "rule-publish:u@local");
    assert.match(storedPolicy.note, /由规则发布 constraints\/publish-rule\.md/);

    // 产出投影带 publication，GET /rules 只看 active。
    const afterPublish = await (await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-pub-a" })}`, { headers })).json();
    const publishedCard = afterPublish.outcomes.find((o) => o.path === "constraints/publish-rule.md");
    assert.equal(publishedCard.publication.status, "active");
    assert.equal(publishedCard.publication.sameOccurrence, true);
    assert.equal(publishedCard.publication.rbacPolicies[0].policyId, policyId);
    assert.equal(publishedCard.publication.review.note, "同意发布");
    const rulesBody = await (await fetch(`${base}/api/acp-chat/rules?${qs({ cwd: realWorkspace })}`, { headers })).json();
    assert.deepEqual(rulesBody.rules.map((r) => r.path), ["constraints/publish-rule.md"]);

    // 发布纯文本规则：不新增 RBAC 策略。
    await post("/api/acp-chat/outcomes/rule-review", {
      sessionId: "acp-pub-a",
      occurrenceId: plainCard.occurrences[0].id,
      decision: "confirm",
    });
    const plainPublish = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-a",
      occurrenceId: plainCard.occurrences[0].id,
    });
    assert.equal(plainPublish.status, 200);
    const plainBody = await plainPublish.json();
    assert.equal(plainBody.publication.rbacPolicies.length, 0);
    assert.equal(plainBody.activeRuleCount, 2);
    assert.equal(rbacStore.policies.size, 1);

    // ACP 回合：新会话拿到已发布规则（标题/路径/正文），turn.userText 保持用户原文。
    const sessionRes = await post("/api/acp-chat/sessions", { harness: "claude-code", cwd: realWorkspace });
    assert.equal(sessionRes.status, 201);
    const created = await sessionRes.json();
    const turnRes = await post(`/api/acp-chat/sessions/${created.id}/turn`, { text: "发布后第一问" });
    assert.equal(turnRes.status, 200);
    const events = await readSse(turnRes);
    const reply = events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    assert.match(reply, /【已发布规则 · 必须遵守】/);
    assert.match(reply, /规则：禁止无确认执行/);
    assert.match(reply, /constraints\/publish-rule\.md/);
    assert.match(reply, /纯文本规则/);
    assert.match(reply, /发布后第一问/);
    const sessionDetail = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(sessionDetail.turns[0].userText, "发布后第一问");
    assert.equal(sessionDetail.turns[0].contextMeta.publishedRules, 2);

    // 会话级关闭已发布规则注入：后续回合不再前置规则块，重新开启后恢复。
    const ctxOff = await post(`/api/acp-chat/sessions/${created.id}/context`, { injectPublishedRules: false });
    assert.equal(ctxOff.status, 200);
    const turnOff = await post(`/api/acp-chat/sessions/${created.id}/turn`, { text: "关闭规则注入后提问" });
    const eventsOff = await readSse(turnOff);
    const replyOff = eventsOff.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    assert.equal(replyOff.includes("【已发布规则 · 必须遵守】"), false);
    assert.equal(replyOff.includes("纯文本规则"), false);
    assert.match(replyOff, /关闭规则注入后提问/);
    const detailsOff = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(detailsOff.contextControls.injectPublishedRules, false);
    assert.equal(detailsOff.turns.at(-1).contextMeta.publishedRules, 0);
    const ctxOn = await post(`/api/acp-chat/sessions/${created.id}/context`, { injectPublishedRules: true });
    assert.equal(ctxOn.status, 200);
    const turnOn = await post(`/api/acp-chat/sessions/${created.id}/turn`, { text: "恢复规则注入后提问" });
    const eventsOn = await readSse(turnOn);
    const replyOn = eventsOn.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    assert.match(replyOn, /纯文本规则/);
    const detailsOn = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(detailsOn.turns.at(-1).contextMeta.publishedRules, 2);

    // 停用发布：撤销 RBAC 策略；后续回合不再携带该规则，纯文本规则仍在。
    const revokeRes = await post("/api/acp-chat/outcomes/rule-revoke", {
      sessionId: "acp-pub-a",
      path: "constraints/publish-rule.md",
    });
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.publication.status, "revoked");
    assert.deepEqual(revokeBody.revokedPolicyIds, [policyId]);
    assert.equal(revokeBody.publication.revokedBy, "u@local");
    assert.equal(rbacStore.revokeCalls.at(-1).meta.actor, "rule-revoke:u@local");
    assert.notEqual(rbacStore.policies.get(policyId).revoked_at, null);
    const rulesAfterRevoke = await (await fetch(`${base}/api/acp-chat/rules?${qs({ cwd: realWorkspace })}`, { headers })).json();
    assert.deepEqual(rulesAfterRevoke.rules.map((r) => r.path), ["rules/plain-rule.md"]);
    const turnRes2 = await post(`/api/acp-chat/sessions/${created.id}/turn`, { text: "停用后第二问" });
    const events2 = await readSse(turnRes2);
    const reply2 = events2.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    assert.equal(reply2.includes("规则：禁止无确认执行"), false);
    assert.match(reply2, /纯文本规则/);
    assert.match(reply2, /停用后第二问/);
    const afterRevoke = await (await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-pub-a" })}`, { headers })).json();
    const revokedCard = afterRevoke.outcomes.find((o) => o.path === "constraints/publish-rule.md");
    assert.equal(revokedCard.publication.status, "revoked");
    assert.equal(revokedCard.publication.revokedBy, "u@local");
    assert.equal(revokedCard.publication.sameOccurrence, true);

    // 再次停用 → RULE_NOT_PUBLISHED。
    const revokeAgain = await post("/api/acp-chat/outcomes/rule-revoke", {
      sessionId: "acp-pub-a",
      path: "constraints/publish-rule.md",
    });
    assert.equal(revokeAgain.status, 409);
    assert.equal((await revokeAgain.json()).code, "RULE_NOT_PUBLISHED");

    // 确认后文件被外部改动 → RULE_CONTENT_CHANGED，发布仍保持 revoked 不变成 active。
    fs.writeFileSync(path.join(realWorkspace, "constraints/publish-rule.md"), `${rbacRuleText}\n外部改动\n`);
    const changedRes = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-a",
      occurrenceId: ruleOccurrenceId,
    });
    assert.equal(changedRes.status, 409);
    const changedBody = await changedRes.json();
    assert.equal(changedBody.code, "RULE_CONTENT_CHANGED");
    assert.notEqual(changedBody.approvedHash, changedBody.currentHash);
    const afterChanged = await (await fetch(`${base}/api/acp-chat/outcomes?${qs({ sessionId: "acp-pub-a" })}`, { headers })).json();
    assert.equal(afterChanged.outcomes.find((o) => o.path === "constraints/publish-rule.md").publication.status, "revoked");

    // 恢复文件内容后可重新发布（同一 policyId upsert 解除 revoked）。
    fs.writeFileSync(path.join(realWorkspace, "constraints/publish-rule.md"), rbacRuleText);
    const republish = await post("/api/acp-chat/outcomes/rule-publish", {
      sessionId: "acp-pub-a",
      occurrenceId: ruleOccurrenceId,
    });
    assert.equal(republish.status, 200);
    const republishBody = await republish.json();
    assert.equal(republishBody.publication.status, "active");
    assert.equal(rbacStore.policies.get(policyId).revoked_at, null);
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("routes: ACP configOptions handshake cache, live model/effort switch, draft apply, context controls", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const dataRoot = path.join(root, "data");
  const storeDir = path.join(dataRoot, "acp-chat");
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(path.join(workspace, "note.md"), "# Note\nhello\n");
  const callsFile = path.join(root, "config-calls.jsonl");

  const app = express();
  app.use(express.json());
  const handle = registerAcpChatRoutes(app, {
    resolveUser: (req) => (req.headers["x-test-user"] ? { email: String(req.headers["x-test-user"]) } : null),
    dataRoot,
    defaultCwd: workspace,
    availableHarnesses: () => ["claude-code", "codex"],
    spawnSpecFor: (id, opts) => {
      const extra = {
        FAKE_ACP_CONFIG_OPTIONS: "1",
        FAKE_ACP_CONFIG_CALLS: callsFile,
        ...(id === "codex" ? { FAKE_ACP_CONFIG_UNSUPPORTED: "1" } : {}),
      };
      return spawnSpecFor(agent, extra)(id, opts);
    },
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "x-test-user": "u@local", "content-type": "application/json" };
  const post = (url, body) => fetch(`${base}${url}`, { method: "POST", headers, body: JSON.stringify(body) });

  try {
    // Before any handshake: static hints only, no agentInfo/version.
    const before = await (await fetch(`${base}/api/acp-chat/harnesses`, { headers })).json();
    const claudeBefore = before.harnesses.find((h) => h.id === "claude-code");
    assert.ok(claudeBefore.models.includes("default"));
    assert.equal(claudeBefore.agentInfo, null);
    assert.equal(claudeBefore.modelOptions.length, claudeBefore.models.length);

    // Draft selects model-b + high; first turn must apply them via real ACP session/set_config_option.
    const created = await (await post("/api/acp-chat/sessions", {
      harness: "claude-code",
      cwd: workspace,
      model: "model-b",
      effort: "high",
    })).json();
    assert.equal(created.model, "model-b");
    assert.equal(created.effort, "high");

    const turn1 = await post(`/api/acp-chat/sessions/${created.id}/turn`, { text: "STATUS @note.md" });
    assert.equal(turn1.status, 200);
    const events1 = await readSse(turn1);
    const meta1 = events1.find((e) => e.event === "meta");
    assert.ok(meta1, "handshake meta event must be emitted");
    assert.equal(meta1.data.agentInfo.version, "1.0.0");
    assert.equal(meta1.data.model, "model-b");
    assert.equal(meta1.data.effort, "high");
    assert.deepEqual(meta1.data.configOptions.map((o) => o.id), ["model", "effort"]);
    assert.equal(meta1.data.configOptions[0].options[1].name, "Model B");
    assert.equal(meta1.data.configOptions[0].options[1].description, "Strong model");
    assert.deepEqual(meta1.data.modes.availableModes.map((m) => m.id), ["code", "plan"]);
    const done1 = events1.find((e) => e.event === "done");
    assert.equal(done1.data.model, "model-b");
    assert.equal(done1.data.contextMeta.mentions.length, 1);
    assert.match(done1.data.contextMeta.mentions[0], /note\.md$/);

    const calls1 = fs.readFileSync(callsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(calls1, [
      { configId: "model", value: "model-b" },
      { configId: "effort", value: "high" },
    ]);

    // Session detail + harness cache now carry the real configOptions from the agent.
    const detail1 = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(detail1.model, "model-b");
    assert.equal(detail1.effort, "high");
    assert.equal(detail1.agentInfo.version, "1.0.0");
    assert.deepEqual(detail1.contextControls, { injectPublishedRules: true });
    assert.equal(detail1.turns.length, 1);
    const after = await (await fetch(`${base}/api/acp-chat/harnesses`, { headers })).json();
    const claudeAfter = after.harnesses.find((h) => h.id === "claude-code");
    assert.deepEqual(claudeAfter.models, ["model-a", "model-b"]);
    assert.equal(claudeAfter.defaultModel, "model-b");
    assert.deepEqual(claudeAfter.modelOptions.find((o) => o.value === "model-a"), {
      value: "model-a",
      name: "Model A",
      description: "Fast model",
    });
    assert.equal(claudeAfter.agentInfo.version, "1.0.0");
    assert.deepEqual(claudeAfter.configOptions.map((o) => o.id), ["model", "effort"]);

    // Live switch on the active session: calls ACP again, keeps turns/session id.
    const switched = await post(`/api/acp-chat/sessions/${created.id}/config`, { configId: "model", value: "model-a" });
    assert.equal(switched.status, 200);
    const switchedBody = await switched.json();
    assert.equal(switchedBody.model, "model-a");
    assert.equal(switchedBody.configOptions[0].currentValue, "model-a");
    assert.equal(switchedBody.effort, "high");
    const calls2 = fs.readFileSync(callsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(calls2.at(-1), { configId: "model", value: "model-a" });
    const detail2 = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(detail2.turns.length, 1);
    assert.equal(detail2.model, "model-a");

    // Second turn records the new model on the turn; earlier turn keeps model-b.
    const turn2 = await post(`/api/acp-chat/sessions/${created.id}/turn`, { text: "after switch" });
    assert.equal(turn2.status, 200);
    await readSse(turn2);
    const detail3 = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.equal(detail3.turns[0].model, "model-b");
    assert.equal(detail3.turns[1].model, "model-a");
    assert.equal(detail3.turns[1].effort, "high");
    assert.equal(detail3.turns[1].contextMeta.publishedRules, 0);

    // Invalid value and unknown config id are named errors and leave the session intact.
    const badValue = await post(`/api/acp-chat/sessions/${created.id}/config`, { configId: "model", value: "nope" });
    assert.equal(badValue.status, 400);
    assert.equal((await badValue.json()).code, "CONFIG_VALUE_INVALID");
    const badId = await post(`/api/acp-chat/sessions/${created.id}/config`, { configId: "temperature", value: "1" });
    assert.equal(badId.status, 409);
    assert.equal((await badId.json()).code, "CONFIG_OPTION_UNSUPPORTED");

    // Context controls persist per session.
    const ctxOff = await post(`/api/acp-chat/sessions/${created.id}/context`, { injectPublishedRules: false });
    assert.equal(ctxOff.status, 200);
    assert.deepEqual((await ctxOff.json()).contextControls, { injectPublishedRules: false });
    const detail4 = await (await fetch(`${base}/api/acp-chat/sessions/${created.id}`, { headers })).json();
    assert.deepEqual(detail4.contextControls, { injectPublishedRules: false });
    const ctxOn = await post(`/api/acp-chat/sessions/${created.id}/context`, { injectPublishedRules: true });
    assert.deepEqual((await ctxOn.json()).contextControls, { injectPublishedRules: true });

    // Unsupported harness: draft value cannot be applied -> explicit configWarning, not silent; live switch 409.
    const codex = await (await post("/api/acp-chat/sessions", {
      harness: "codex",
      cwd: workspace,
      model: "model-b",
    })).json();
    const codexTurn = await post(`/api/acp-chat/sessions/${codex.id}/turn`, { text: "UNSUPPORTED" });
    assert.equal(codexTurn.status, 200);
    const codexEvents = await readSse(codexTurn);
    const codexDone = codexEvents.find((e) => e.event === "done");
    assert.match(codexDone.data.configWarning ?? "", /不支持/);
    const codexDetail = await (await fetch(`${base}/api/acp-chat/sessions/${codex.id}`, { headers })).json();
    assert.equal(codexDetail.model, "model-a", "falls back to the agent's actual default model");
    const codexSwitch = await post(`/api/acp-chat/sessions/${codex.id}/config`, { configId: "model", value: "model-b" });
    assert.equal(codexSwitch.status, 409);
    assert.equal((await codexSwitch.json()).code, "CONFIG_OPTION_UNSUPPORTED");
    const codexAfter = await (await fetch(`${base}/api/acp-chat/sessions/${codex.id}`, { headers })).json();
    assert.equal(codexAfter.turns.length, 1);
  } finally {
    await handle.stopAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("context snapshot: manifest sections, legacy turns, opaque note, markdown", () => {
  const rulesText = "# 已发布规则\n\n- 规则一\n正文";
  const prompt = [
    { type: "text", text: `${rulesText}\n\n帮我检查 @note.txt` },
    { type: "text", text: "附件摘要" },
    { type: "image", mimeType: "image/png", data: Buffer.from("fake-image").toString("base64") },
  ];
  const manifest = buildTurnContextManifest({
    prompt,
    publishedRulesText: rulesText,
    userText: "帮我检查 @note.txt",
    activeRules: [{ publicationId: "pub-1", path: "rules/a.md", title: "规则一", contentHash: "abc", content: "正文" }],
    attachments: [],
    mentions: [{ name: "note.txt", path: "/tmp/note.txt", mimeType: "text/plain", size: 12 }],
    acpSessionId: "acp-sess-1",
    cwd: "/tmp",
    model: "m1",
    effort: "high",
  });
  assert.equal(manifest.captured, true);
  assert.equal(manifest.totals.blocks, 3);
  assert.equal(manifest.totals.estimatedTokensComplete, true);
  assert.ok(manifest.totals.estimatedTokens > 0);
  assert.match(manifest.totals.estimateMethod, /CJK/);
  assert.equal(manifest.totals.mediaBlocks, 1);
  assert.equal(manifest.sections.find((section) => section.id === "rules").text, rulesText);
  assert.equal(manifest.sections.find((section) => section.id === "user").text, "帮我检查 @note.txt");
  assert.ok(manifest.sections.find((section) => section.id === "rules").estimatedTokens > 0);
  assert.ok(manifest.sections.find((section) => section.id === "user").estimatedTokens > 0);
  const extra = manifest.sections.find((section) => section.id === "attachments_mentions");
  assert.equal(extra.blocks.length, 2);
  assert.ok(extra.estimatedTokens > 0);
  assert.equal(extra.blocks[0].estimatedTokens, 4);
  assert.equal(extra.blocks[1].type, "image");
  assert.equal(extra.blocks[1].estimatedTokens, null);
  assert.equal(extra.blocks[1].media, true);
  assert.equal(extra.blocks[1].chars, Buffer.from("fake-image").toString("base64").length);
  assert.ok(extra.blocks[1].bytes > 0);
  assert.equal(extra.blocks[1].data, undefined);
  assert.match(manifest.promptHash, /^[a-f0-9]{64}$/);

  const record = {
    id: "acp-test",
    harness: "codex",
    cwd: "/tmp/ws",
    model: "m1",
    effort: "high",
    title: "上下文测试",
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:01:00.000Z",
    contextControls: { injectPublishedRules: true },
    contextUsage: { used: 9200, size: 10000, cost: { amount: 0.12, currency: "USD" } },
    agentInfo: { name: "codex-acp", title: "Codex", version: "0.16.0" },
    handshake: { protocolVersion: 1, authMethods: [{ id: "oauth", name: "OAuth" }] },
    capabilities: { promptCapabilities: { image: true } },
    configOptions: [{ id: "model", name: "Model", currentValue: "m1", options: [] }],
    modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
    availableCommands: [{ name: "compact", description: "Compact context" }],
    turns: [
      { id: "turn-old", at: "2026-12-24T00:00:10.000Z", status: "done", userText: "旧消息", contextMeta: { publishedRules: 2 }, blocks: [] },
      {
        id: "turn-new",
        at: "2026-12-24T00:00:20.000Z",
        status: "done",
        userText: "帮我检查 @note.txt",
        model: "m1",
        effort: "high",
        blocks: [],
        contextMeta: { publishedRules: 1 },
        contextManifest: manifest,
      },
    ],
  };
  const snapshot = buildSessionContextSnapshot(record, {
    harnessRow: { id: "codex", label: "Codex", transport: "npx", version: "0.16.0", source: "curated" },
    activeRulesNow: [{ publicationId: "pub-1", path: "rules/a.md", title: "规则一", contentHash: "abc", content: "正文" }],
  });
  assert.equal(snapshot.contextWindow.percent, 92);
  assert.equal(snapshot.contextWindow.level, "danger");
  assert.equal(snapshot.contextWindow.usedTokens, 9200);
  assert.equal(snapshot.contextWindow.sizeTokens, 10000);
  assert.equal(snapshot.contextWindow.freeTokens, 800);
  assert.equal(snapshot.contextWindow.overTokens, 0);
  assert.equal(snapshot.contextWindow.breakdown.visible, false);
  assert.equal(snapshot.contextWindow.breakdown.captured, true);
  assert.equal(snapshot.contextWindow.breakdown.measured, true);
  const facets = snapshot.contextWindow.breakdown.facets;
  assert.equal(facets.captured, true);
  assert.equal(facets.mediaBlocks, 1);
  assert.ok(facets.rules.estimatedTokens > 0);
  assert.ok(facets.user.estimatedTokens > 0);
  assert.ok(facets.attachmentsMentions.estimatedTokens > 0);
  const visibleTotal = facets.rules.estimatedTokens + facets.user.estimatedTokens + facets.attachmentsMentions.estimatedTokens;
  assert.equal(facets.visibleEstimatedTokens, visibleTotal);
  assert.equal(facets.unattributedTokens, 9200 - visibleTotal);
  assert.match(facets.unattributedLabel, /Harness 内部/);
  const diagnosticCodes = snapshot.contextWindow.diagnostics.map((item) => item.code);
  assert.ok(diagnosticCodes.includes("CONTEXT_CRITICAL"));
  assert.ok(diagnosticCodes.includes("OPAQUE_DOMINANT"));
  assert.ok(diagnosticCodes.includes("MEDIA_NOT_ESTIMATED"));
  assert.equal(snapshot.turns[0].captured, false);
  assert.match(snapshot.turns[0].manifest.note, /早于 Context 快照/);
  assert.equal(snapshot.turns[1].captured, true);
  assert.equal(snapshot.latestPrompt.turnId, "turn-new");
  assert.equal(snapshot.harness.handshake, undefined);
  assert.equal(snapshot.harness.protocolVersion, 1);
  assert.equal(snapshot.harness.authMethods[0].id, "oauth");
  assert.equal(snapshot.injection.activeRulesNow.length, 1);
  assert.equal(snapshot.links.json, "/api/acp-chat/sessions/acp-test/context");

  const legacyOnly = buildSessionContextSnapshot({ ...record, turns: [record.turns[0]] });
  assert.equal(legacyOnly.contextWindow.breakdown.captured, false);
  assert.equal(legacyOnly.contextWindow.breakdown.facets.rules.estimatedTokens, null);
  assert.equal(legacyOnly.contextWindow.breakdown.facets.attachmentsMentions.estimatedTokens, null);
  assert.ok(legacyOnly.contextWindow.breakdown.facets.user.estimatedTokens > 0);
  assert.equal(legacyOnly.contextWindow.breakdown.facets.unattributedTokens, 9200 - legacyOnly.contextWindow.breakdown.facets.user.estimatedTokens);
  assert.ok(legacyOnly.contextWindow.diagnostics.some((item) => item.code === "LEGACY_TURN"));

  const md = formatContextSnapshotMarkdown(snapshot);
  assert.match(md, /# Facet Context Snapshot/);
  assert.match(md, /Context window: 92%/);
  assert.match(md, /## Context Usage \(Harness-reported \+ Facet-visible estimate\)/);
  assert.match(md, /Measured: 9,200 \/ 10,000 tokens \(92%\)/);
  assert.match(md, /free 800 tokens/);
  assert.match(md, /Unattributed: ≈ [\d,]+ tokens/);
  assert.match(md, /\[danger\] CONTEXT_CRITICAL/);
  assert.match(md, /MEDIA_NOT_ESTIMATED/);
  assert.match(md, /帮我检查 @note\.txt/);
  assert.match(md, /规则一/);
  assert.match(md, /protocolVersion/);
  assert.match(md, /compact/);
  assert.match(md, /captured=no/);
  assert.match(md, /Not visible to ACP/);
  assert.match(md, /Harness 内置 system prompt/);
});


test("AcpChatSession (resident) mounts bound ability and refreshes at turn boundary without republishing pack", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const manifest = (version, content) => ({
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规并核验效力",
    version,
    skills: [{ name: "research", content }],
  });
  store.publish({ manifest: manifest("1.0.0", "v1.0.0 先核验效力再引用") });
  const abilityRuntime = {
    resolve: ({ refs, agentId }) => {
      const r = store.resolve({ bindings: refs, agentId, mode: "resident" });
      return { ok: true, snapshot: r.snapshot, mountId: r.mountId };
    },
    refresh: ({ mountId }) => {
      const r = store.refreshMount(mountId);
      return { ok: true, changed: r.changed, snapshot: r.snapshot, mountId };
    },
  };
  let session;
  try {
    const record = recordFor({ workspace });
    record.abilityRefs = [{ id: "legal-research", range: "^1.0.0" }];
    session = new AcpChatSession({
      record,
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent),
      abilityRuntime,
    });
    const first = await session.runTurn("第一轮", () => {});
    assert.equal(first.status, "done");
    assert.match(first.blocks.find((b) => b.kind === "text").text, /v1\.0\.0 先核验效力再引用/);
    assert.equal(first.contextMeta.abilities, 1);
    assert.ok(first.contextMeta.abilityMountId);
    const firstMountId = first.contextMeta.abilityMountId;
    const firstDigest = first.contextMeta.abilityDigest;
    assert.deepEqual(session.summary().abilityRefs, [{ id: "legal-research", range: "^1.0.0" }]);
    assert.equal(session.summary().abilityMount.abilities[0].id, "legal-research");
    assert.equal(session.summary().abilityMount.abilities[0].version, "1.0.0");
    const firstAbilityDigest = session.summary().abilityMount.abilities[0].digest;
    assert.equal(firstAbilityDigest.length, 64);
    assert.notEqual(firstAbilityDigest, firstDigest, "per-ability digest differs from the mount set digest");
    assert.deepEqual(session.snapshot().abilityMount.abilities, session.summary().abilityMount.abilities);

    store.publish({ manifest: manifest("1.1.0", "v1.1.0 新增类案检索指引") });
    const second = await session.runTurn("第二轮", () => {});
    assert.equal(second.status, "done");
    const secondText = second.blocks.find((b) => b.kind === "text").text;
    assert.match(secondText, /v1\.1\.0 新增类案检索指引/);
    assert.doesNotMatch(secondText, /v1\.0\.0 先核验效力再引用/);
    assert.equal(second.contextMeta.abilityMountId, firstMountId, "resident session reuses its mount record across turns");
    assert.notEqual(second.contextMeta.abilityDigest, firstDigest, "turn boundary picks up the new ability version");
    assert.equal(second.contextMeta.abilities, 1);
    assert.equal(session.summary().abilityMount.mountId, firstMountId);
    assert.equal(session.summary().abilityMount.abilities[0].version, "1.1.0");
    assert.notEqual(session.summary().abilityMount.abilities[0].digest, firstAbilityDigest);
    assert.notEqual(session.summary().abilityMount.abilities[0].digest, second.contextMeta.abilityDigest);
    assert.ok(session.summary().abilityMount.refreshedAt);
    assert.equal(session.record.turns.at(-1).contextManifest.sections.find((sec) => sec.id === "abilities").empty, false);
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("routes: reloaded session summary/detail keeps abilityRefs, packId and abilityMount", async () => {
  const { root, workspace } = makeTempRoot();
  const dataRoot = path.join(root, "data");
  const storeDir = path.join(dataRoot, "acp-chat");
  fs.mkdirSync(storeDir, { recursive: true });
  const record = recordFor({ workspace });
  record.id = "acp-reloaded-ability";
  record.abilityRefs = [{ id: "legal-research", range: "*", channel: "stable" }];
  record.packId = "legal-solution";
  record.abilityMount = {
    mountId: "mount-1",
    digest: "a".repeat(64),
    resolvedAt: "2026-12-29T00:00:00.000Z",
    abilities: [{ id: "legal-research", version: "1.1.0", digest: "b".repeat(64) }],
  };
  fs.writeFileSync(path.join(storeDir, `${record.id}.json`), JSON.stringify(record, null, 2));

  const app = express();
  app.use(express.json());
  registerAcpChatRoutes(app, {
    resolveUser: (req) => ({ email: String(req.headers["x-test-user"] || "") }),
    dataRoot,
    defaultCwd: workspace,
    availableHarnesses: () => ["claude-code"],
    spawnSpecFor: spawnSpecFor(path.join(root, "unused-agent.mjs")),
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "x-test-user": "u@local" };
  try {
    const listed = await (await fetch(`${base}/api/acp-chat/sessions`, { headers })).json();
    const row = listed.sessions.find((s) => s.id === record.id);
    assert.ok(row, "reloaded session must appear in the list");
    assert.deepEqual(row.abilityRefs, record.abilityRefs);
    assert.equal(row.packId, "legal-solution");
    assert.deepEqual(row.abilityMount, record.abilityMount);

    const detail = await (await fetch(`${base}/api/acp-chat/sessions/${record.id}`, { headers })).json();
    assert.deepEqual(detail.abilityRefs, record.abilityRefs);
    assert.equal(detail.packId, "legal-solution");
    assert.deepEqual(detail.abilityMount, record.abilityMount);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ACP chat session receives minted Anthropic credential env for claude-code", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const envFile = path.join(root, "agent-env.jsonl");
  const calls = [];
  let session;
  try {
    const record = recordFor({ workspace });
    record.ownerEmail = "owner@example.com";
    session = new AcpChatSession({
      record,
      storeDir,
      log: SILENT,
      spawnSpecFor: spawnSpecFor(agent, { FAKE_ACP_ENV_FILE: envFile }),
      acpCredentialFor: async (args) => {
        calls.push(args);
        return {
          ANTHROPIC_BASE_URL: "http://127.0.0.1:32080",
          ANTHROPIC_AUTH_TOKEN: "sk-minted",
          ANTHROPIC_API_KEY: "sk-minted",
          ANTHROPIC_MODEL: "deepseek-flash",
        };
      },
    });
    const result = await session.runTurn("hello", () => {});
    assert.equal(result.status, "done");
    assert.deepEqual(calls[0], { email: "owner@example.com", harness: "claude-code", model: null });
    const seen = JSON.parse(fs.readFileSync(envFile, "utf8").trim().split("\n")[0]);
    assert.deepEqual(seen, {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:32080",
      ANTHROPIC_AUTH_TOKEN: "sk-minted",
      ANTHROPIC_MODEL: "deepseek-flash",
    });
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("route session creation records owner email for later credential resolution", async () => {
  const { root, workspace } = makeTempRoot();
  const dataRoot = path.join(root, "data");
  const app = express();
  app.use(express.json());
  registerAcpChatRoutes(app, {
    resolveUser: (req) => ({ email: String(req.headers["x-test-user"] || "") }),
    dataRoot,
    defaultCwd: workspace,
    availableHarnesses: () => ["claude-code"],
    spawnSpecFor: spawnSpecFor(path.join(root, "unused-agent.mjs")),
    acpCredentialFor: async () => null,
    log: SILENT,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/acp-chat/sessions`, {
      method: "POST",
      headers: { "x-test-user": "owner@example.com", "content-type": "application/json" },
      body: JSON.stringify({ harness: "claude-code", cwd: workspace }),
    });
    assert.equal(res.status, 201);
    const created = await res.json();
    const saved = JSON.parse(fs.readFileSync(path.join(dataRoot, "acp-chat", `${created.id}.json`), "utf8"));
    assert.equal(saved.ownerEmail, "owner@example.com");
    assert.equal(created.ownerEmail, undefined, "owner email is not exposed in session summaries");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("AcpChatSession ability contract blocks required MCP missing before session/new; wired server passes", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "legal-research",
      name: "法律检索",
      description: "检索法律法规并核验效力",
      version: "1.0.0",
      skills: [{ name: "research", content: "先核验效力再引用" }],
      mcpServers: [{ registryName: "legal-search", required: true, allowTools: ["search"] }],
    },
  });
  const abilityRuntime = {
    resolve: ({ refs, agentId }) => {
      const r = store.resolve({ bindings: refs, agentId, mode: "resident" });
      return { ok: true, snapshot: r.snapshot, mountId: r.mountId };
    },
    refresh: ({ mountId }) => {
      const r = store.refreshMount(mountId);
      return { ok: true, changed: r.changed, snapshot: r.snapshot, mountId };
    },
  };
  const makeSession = () => {
    const record = recordFor({ workspace });
    record.abilityRefs = [{ id: "legal-research", range: "^1.0.0" }];
    return new AcpChatSession({ record, storeDir, log: SILENT, spawnSpecFor: spawnSpecFor(agent), abilityRuntime });
  };
  const missingConfig = path.join(root, "missing-mcp.json");
  const wiredConfig = path.join(root, "wired-mcp.json");
  fs.writeFileSync(wiredConfig, JSON.stringify({ mcpServers: { "legal-search": { url: "http://127.0.0.1:9999/mcp" } } }));
  let blocked;
  let wired;
  try {
    blocked = makeSession();
    blocked.env = { MCP_CONFIG_PATH: missingConfig, PATH: process.env.PATH || "" };
    const errors = [];
    const denied = await blocked.runTurn("检索法条", (event, payload) => { if (event === "error") errors.push(payload); });
    assert.equal(denied.status, "error");
    assert.match(denied.error, /ABILITY_CONTRACT_VIOLATION/);
    assert.match(denied.error, /legal-research/);
    assert.match(denied.error, /legal-search/);
    assert.equal(blocked.acpSessionId, null, "session/new must not be opened when the ability contract is unsatisfied");
    assert.equal(errors[0]?.code, "ABILITY_CONTRACT_VIOLATION");
    assert.equal(denied.contextMeta.abilityError.includes("legal-search"), true);

    wired = makeSession();
    wired.env = { MCP_CONFIG_PATH: wiredConfig, PATH: process.env.PATH || "" };
    const ok = await wired.runTurn("检索法条", () => {});
    assert.equal(ok.status, "done");
    const text = ok.blocks.find((b) => b.kind === "text").text;
    assert.match(text, /能力契约状态/);
    assert.match(text, /必需 MCP：已接线 legal-search/);
    const turnAbility = wired.record.turns.at(-1).ability;
    assert.equal(turnAbility.contract.ok, true);
    assert.deepEqual(turnAbility.contract.resolvedMcp, ["legal-search"]);
  } finally {
    await blocked?.stop();
    await wired?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("AcpChatSession host-mounts ability-declared MCP rows onto session/new (gateway-narrowed)", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "erp-ledger-core",
      name: "ERP 台账内核",
      description: "对账与凭证",
      version: "1.0.0",
      mcpServers: [
        {
          registryName: "fd-erp-ledger-mcp",
          required: true,
          allowTools: ["query_balance", "submit_proposal"],
          endpoint: "https://mcp.example/fd-erp-ledger-mcp/mcp",
        },
      ],
    },
  });
  const abilityRuntime = {
    resolve: ({ refs, agentId }) => {
      const r = store.resolve({ bindings: refs, agentId, mode: "resident" });
      return { ok: true, snapshot: r.snapshot, mountId: r.mountId };
    },
    refresh: ({ mountId }) => {
      const r = store.refreshMount(mountId);
      return { ok: true, changed: r.changed, snapshot: r.snapshot, mountId };
    },
  };
  const gatewayScript = path.join(root, "mcp-ability-gateway.mjs");
  fs.writeFileSync(gatewayScript, "// test stub\n");
  const record = recordFor({ workspace, harness: "claude" });
  record.abilityRefs = [{ id: "erp-ledger-core", range: "^1.0.0" }];
  const session = new AcpChatSession({ record, storeDir, log: SILENT, spawnSpecFor: spawnSpecFor(agent), abilityRuntime });
  try {
    session.env = {
      MCP_CONFIG_PATH: path.join(root, "missing-mcp.json"),
      FACET_MCP_ABILITY_GATEWAY_SCRIPT: gatewayScript,
      HOME: root,
      PATH: process.env.PATH || "",
    };
    const result = await session.runTurn("MCPINFO", () => {});
    assert.equal(result.status, "done");
    const block = result.blocks.find((b) => b.kind === "text" && String(b.text).startsWith("mcpinfo:"));
    assert.ok(block, "expected mcpinfo text block");
    const rows = JSON.parse(block.text.slice("mcpinfo:".length));
    assert.equal(rows.length, 1, "ability-declared MCP server must reach session/new without operator config");
    assert.equal(rows[0].name, "fd-erp-ledger-mcp");
    assert.equal(rows[0].command, process.execPath);
    assert.equal(Object.hasOwn(rows[0], "type"), false, "http harness (claude) wire row must omit type");
    assert.ok(rows[0].args.includes("--allow"));
    assert.ok(rows[0].args.includes("query_balance,submit_proposal"));
    assert.ok(rows[0].args.includes("--http-url"));
    assert.ok(rows[0].args.includes("https://mcp.example/fd-erp-ledger-mcp/mcp"));
    const turnAbility = session.record.turns.at(-1).ability;
    assert.equal(turnAbility.contract.ok, true);
    assert.deepEqual(turnAbility.contract.resolvedMcp, ["fd-erp-ledger-mcp"]);
    assert.deepEqual(session.record.abilityMount.mcp.wired, ["fd-erp-ledger-mcp"]);
    assert.equal(session.record.abilityMount.mcp.mode, "http");
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("AcpChatSession ability contract marks optional MCP unresolved transparently and enforces env permissions", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "legal-research",
      name: "法律检索",
      description: "检索法律法规并核验效力",
      version: "1.0.0",
      skills: [{ name: "research", content: "先核验效力再引用" }],
      mcpServers: [{ registryName: "optional-tool" }],
      permissions: ["legal:read"],
    },
  });
  const abilityRuntime = {
    resolve: ({ refs, agentId }) => {
      const r = store.resolve({ bindings: refs, agentId, mode: "resident" });
      return { ok: true, snapshot: r.snapshot, mountId: r.mountId };
    },
    refresh: ({ mountId }) => {
      const r = store.refreshMount(mountId);
      return { ok: true, changed: r.changed, snapshot: r.snapshot, mountId };
    },
  };
  const record = recordFor({ workspace });
  record.abilityRefs = [{ id: "legal-research", range: "^1.0.0" }];
  const session = new AcpChatSession({ record, storeDir, log: SILENT, spawnSpecFor: spawnSpecFor(agent), abilityRuntime });
  const missingConfig = path.join(root, "missing-mcp.json");
  try {
    session.env = { MCP_CONFIG_PATH: missingConfig, PATH: process.env.PATH || "" };
    const ok = await session.runTurn("可选工具未接线时仍应工作", () => {});
    assert.equal(ok.status, "done");
    const text = ok.blocks.find((b) => b.kind === "text").text;
    assert.match(text, /可选 MCP：未接线 optional-tool/);
    const turnAbility = session.record.turns.at(-1).ability;
    assert.equal(turnAbility.contract.ok, true);
    assert.deepEqual(turnAbility.contract.unresolvedMcp, ["optional-tool"]);
    assert.equal(turnAbility.contract.permissionsEvaluated, false);

    session.record.grantedPermissions = ["other:perm"];
    const denied = await session.runTurn("权限不足", () => {});
    assert.equal(denied.status, "error");
    assert.match(denied.error, /ABILITY_CONTRACT_VIOLATION/);
    assert.match(denied.error, /legal:read/);
  } finally {
    await session.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("AcpChatSession ability grants: persistent grant, record/env precedence, and contract events persisted", async () => {
  const { resolveAbilityGrantedPermissions, recordAbilityContractEvent } = await import("../lib/ability-runtime.js");
  const { root, workspace, agent } = makeTempRoot();
  const storeDir = path.join(root, "acp-chat");
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "legal-research",
      name: "法律检索",
      description: "检索法律法规并核验效力",
      version: "1.0.0",
      skills: [{ name: "research", content: "先核验效力再引用" }],
      permissions: ["legal:read"],
    },
  });
  const abilityRuntime = {
    resolve: ({ refs, agentId }) => {
      const r = store.resolve({ bindings: refs, agentId, mode: "resident" });
      return { ok: true, snapshot: r.snapshot, mountId: r.mountId };
    },
    refresh: ({ mountId }) => {
      const r = store.refreshMount(mountId);
      return { ok: true, changed: r.changed, snapshot: r.snapshot, mountId };
    },
    getGrantedPermissions: ({ agentId, packId }) => resolveAbilityGrantedPermissions({ agentId, packId, store }),
    recordContractEvent: (record) => recordAbilityContractEvent({ ...record, store }),
  };
  const makeSession = () => {
    const record = recordFor({ workspace });
    record.abilityRefs = [{ id: "legal-research", range: "^1.0.0" }];
    return new AcpChatSession({ record, storeDir, log: SILENT, spawnSpecFor: spawnSpecFor(agent), abilityRuntime });
  };
  const missingConfig = path.join(root, "missing-mcp.json");
  let session;
  try {
    session = makeSession();
    session.env = { MCP_CONFIG_PATH: missingConfig, PATH: process.env.PATH || "" };
    const noGrant = await session.runTurn("没有授权记录时不评估权限", () => {});
    assert.equal(noGrant.status, "done");
    let turnAbility = session.record.turns.at(-1).ability;
    assert.equal(turnAbility.contract.permissionsEvaluated, false);
    assert.equal(turnAbility.contract.grantedPermissionsSource, "none");
    let events = store.listContractEvents({ abilityId: "legal-research", ok: true });
    assert.equal(events.length, 1);
    assert.equal(events[0].contract.grantedPermissionsSource, "none");
    assert.equal(events[0].mountId, session.record.abilityMount.mountId);
    assert.equal(events[0].abilityEntries[0].id, "legal-research");
    assert.equal(events[0].abilityEntries[0].version, "1.0.0");
    assert.ok(events[0].abilityEntries[0].digest);

    store.setGrant({ agentId: "acp-test", permissions: ["legal:read"], updatedBy: "ops" });
    const granted = await session.runTurn("持久化授权", () => {});
    assert.equal(granted.status, "done");
    turnAbility = session.record.turns.at(-1).ability;
    assert.equal(turnAbility.contract.ok, true);
    assert.equal(turnAbility.contract.permissionsEvaluated, true);
    assert.equal(turnAbility.contract.grantedPermissionsSource, "grant");
    assert.deepEqual(turnAbility.contract.missingPermissions, []);
    events = store.listContractEvents({ abilityId: "legal-research", ok: true });
    assert.equal(events.length, 2);
    assert.equal(events[0].contract.grantedPermissionsSource, "grant");

    session.record.grantedPermissions = ["other:perm"];
    const recordDenied = await session.runTurn("记录级权限覆盖 grant", () => {});
    assert.equal(recordDenied.status, "error");
    assert.match(recordDenied.error, /legal:read/);
    events = store.listContractEvents({ abilityId: "legal-research", ok: false });
    assert.equal(events.length, 1);
    assert.equal(events[0].contract.grantedPermissionsSource, "record");

    delete session.record.grantedPermissions;
    store.setGrant({ agentId: "acp-test", permissions: [] });
    session.env = { MCP_CONFIG_PATH: missingConfig, PATH: process.env.PATH || "", FACET_ABILITY_GRANTED_PERMISSIONS: "legal:read" };
    const envGranted = await session.runTurn("显式空 grant 优先于环境变量", () => {});
    assert.equal(envGranted.status, "error", "explicit empty persistent grant takes precedence over env");
    events = store.listContractEvents({ abilityId: "legal-research", ok: false });
    assert.equal(events.length, 2);
    assert.equal(events[0].contract.grantedPermissionsSource, "grant");

    const envRecord = recordFor({ workspace });
    envRecord.id = "acp-test-env";
    envRecord.abilityRefs = [{ id: "legal-research", range: "^1.0.0" }];
    const envSession = new AcpChatSession({ record: envRecord, storeDir, log: SILENT, spawnSpecFor: spawnSpecFor(agent), abilityRuntime });
    envSession.env = { MCP_CONFIG_PATH: missingConfig, PATH: process.env.PATH || "", FACET_ABILITY_GRANTED_PERMISSIONS: "legal:read" };
    const envOk = await envSession.runTurn("env 兜底", () => {});
    assert.equal(envOk.status, "done");
    const envTurn = envSession.record.turns.at(-1).ability;
    assert.equal(envTurn.contract.grantedPermissionsSource, "env");
    await envSession.stop();
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
