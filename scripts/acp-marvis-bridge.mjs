#!/usr/bin/env node
// ACP stdio agent：把 session/prompt 转发给本机 Marvis AG-UI 桥（OpenAI 兼容 /v1/chat/completions）。
// 该桥（%MARVIS%\tools\agui_bridge.py，监听 127.0.0.1:18790）经 Marvis 桌面端 CDP(9223)
// 从渲染进程取本机 gateway token，再把对话交给 Marvis 客户端 agent.run —— 即「marvis-cdp」通道。
//
// 环境变量：
//   TIDE_ACP_MARVIS_URL        完整 chat/completions URL（默认 http://127.0.0.1:18790/v1/chat/completions）
//   TIDE_ACP_MARVIS_MODEL      模型名（默认 marvis-agent）
//   TIDE_ACP_MARVIS_TIMEOUT_SEC 单次对话超时秒（默认 1800）
//   TIDE_ACP_MARVIS_TRANSPORT  "http"（默认）| "fake"（测试用）
//   TIDE_ACP_MARVIS_FAKE_REPLY fake 模式回复文本
import { randomUUID } from "node:crypto";

const URL_ = process.env.TIDE_ACP_MARVIS_URL || "http://127.0.0.1:18790/v1/chat/completions";
const MODEL = process.env.TIDE_ACP_MARVIS_MODEL || "marvis-agent";
const TIMEOUT_SEC = Number(process.env.TIDE_ACP_MARVIS_TIMEOUT_SEC || 1800);
const TRANSPORT = process.env.TIDE_ACP_MARVIS_TRANSPORT || "http";
const FAKE_REPLY = process.env.TIDE_ACP_MARVIS_FAKE_REPLY || "pong";

const sessions = new Map();
let active = null; // { sessionId, abort: AbortController }

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const replyResult = (id, result) => send({ jsonrpc: "2.0", id, result });
const replyError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
const notifyChunk = (sessionId, text) =>
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });

async function marvisTransport(text, signal) {
  if (TRANSPORT === "fake") return FAKE_REPLY;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_SEC * 1000);
  signal.abort = () => ctl.abort();
  try {
    const res = await fetch(URL_, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: text }], stream: false }),
      signal: ctl.signal,
    });
    const raw = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch {}
    if (!res.ok) throw new Error(`marvis bridge HTTP ${res.status}: ${String(raw).slice(0, 400)}`);
    const content = parsed?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error(`marvis bridge returned no content: ${String(raw).slice(0, 400)}`);
    return content;
  } catch (e) {
    if (ctl.signal.aborted && signal.cancelled) throw Object.assign(new Error("cancelled"), { cancelled: true });
    if (ctl.signal.aborted) throw new Error(`marvis transport timeout after ${TIMEOUT_SEC}s`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function handlePrompt(id, params) {
  const sessionId = params?.sessionId;
  const text = (Array.isArray(params?.prompt) ? params.prompt : [])
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
  const signal = { sessionId, abort: null, cancelled: false };
  active = signal;
  try {
    const reply = await marvisTransport(text, signal);
    notifyChunk(sessionId, reply);
    replyResult(id, { stopReason: "end_turn" });
  } catch (e) {
    if (e && e.cancelled) replyResult(id, { stopReason: "cancelled" });
    else replyError(id, -32000, String((e && e.message) || e));
  } finally {
    if (active === signal) active = null;
  }
}

function handleLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    replyResult(id, { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] });
    return;
  }
  if (method === "session/new") {
    const sessionId = randomUUID();
    sessions.set(sessionId, { cwd: params?.cwd || process.cwd() });
    replyResult(id, { sessionId });
    return;
  }
  if (method === "session/set_config_option") {
    if (id !== undefined) replyResult(id, {});
    return;
  }
  if (method === "session/prompt") {
    void handlePrompt(id, params);
    return;
  }
  if (method === "session/cancel") {
    if (active && (!params?.sessionId || params.sessionId === active.sessionId)) {
      active.cancelled = true;
      active.abort?.();
    }
    if (id !== undefined) replyResult(id, {});
    return;
  }
  if (id !== undefined) replyError(id, -32601, `Method not found: ${method}`);
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let idx = buf.indexOf("\n");
  while (idx >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) handleLine(line);
    idx = buf.indexOf("\n");
  }
});
process.stdin.on("end", () => process.exit(0));