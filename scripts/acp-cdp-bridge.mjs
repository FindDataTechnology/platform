#!/usr/bin/env node
// ACP stdio agent：把 session/prompt 转发给桌面端豆包 CDP 通道
// （doubao-cli `sessions create --workspace <cwd> --runtime local --permission FullAccess --wait --json`）
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const DOUBAO_BIN = process.env.TIDE_ACP_CDP_DOUBAO_BIN || "doubao";
// Windows/跨平台：若给出 JS entry（doubao-cli 的 bin/doubao.mjs），用当前 node 执行它（Windows 上 spawn .cmd 被 Node 22 拦截）。
const DOUBAO_ENTRY = process.env.TIDE_ACP_CDP_DOUBAO_ENTRY || "";
const TIMEOUT_SEC = Number(process.env.TIDE_ACP_CDP_TIMEOUT_SEC || 1800);
const TRANSPORT = process.env.TIDE_ACP_CDP_TRANSPORT || "doubao";
const FAKE_REPLY = process.env.TIDE_ACP_CDP_FAKE_REPLY || "pong";
const FAKE_DELAY_MS = Number(process.env.TIDE_ACP_CDP_FAKE_DELAY_MS || 0);

const sessions = new Map();
let active = null; // { sessionId, onCancel }

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const replyResult = (id, result) => send({ jsonrpc: "2.0", id, result });
const replyError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
const notifyChunk = (sessionId, text) =>
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });

function fakeTransport(_text, _cwd, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(FAKE_REPLY), FAKE_DELAY_MS);
    signal.onCancel = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("cancelled"), { cancelled: true }));
    };
  });
}

function doubaoTransport(text, cwd, signal) {
  return new Promise((resolve, reject) => {
    const args = [
      "sessions", "create",
      "--workspace", cwd,
      "--runtime", "local",
      "--permission", "FullAccess",
      "--wait",
      "--timeout", String(TIMEOUT_SEC),
      "--json",
      "--", text,
    ];
    const spawnCmd = DOUBAO_ENTRY ? process.execPath : DOUBAO_BIN;
    const spawnArgs = DOUBAO_ENTRY ? [DOUBAO_ENTRY, ...args] : args;
    const child = spawn(spawnCmd, spawnArgs, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    let done = false;
    const finish = (fn) => { if (done) return; done = true; clearTimeout(t); fn(); };
    const t = setTimeout(() => {
      child.kill("SIGTERM");
      finish(() => reject(new Error(`doubao transport timeout after ${TIMEOUT_SEC}s`)));
    }, (TIMEOUT_SEC + 30) * 1000);
    signal.onCancel = () => {
      child.kill("SIGTERM");
      finish(() => reject(Object.assign(new Error("cancelled"), { cancelled: true })));
    };
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => finish(() => reject(new Error(`spawn ${DOUBAO_BIN} failed: ${e.message}`))));
    child.on("close", (code) => {
      if (done) return;
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      let parsed = null;
      try { parsed = JSON.parse(out.trim()); } catch { try { parsed = JSON.parse(lines[lines.length - 1] || ""); } catch {} }
      if (code !== 0 || !parsed || !parsed.reply || typeof parsed.reply.text !== "string") {
        finish(() => reject(new Error(`doubao transport failed (rc=${code}): ${String(err || out).slice(0, 500)}`)));
        return;
      }
      finish(() => resolve(parsed.reply.text));
    });
  });
}

async function handlePrompt(id, params) {
  const sessionId = params?.sessionId;
  const text = (Array.isArray(params?.prompt) ? params.prompt : [])
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
  const cwd = sessions.get(sessionId)?.cwd || process.cwd();
  const signal = { sessionId, onCancel: null };
  active = signal;
  try {
    const reply = TRANSPORT === "fake" ? await fakeTransport(text, cwd, signal) : await doubaoTransport(text, cwd, signal);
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
    if (active && (!params?.sessionId || params.sessionId === active.sessionId)) active.onCancel?.();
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
