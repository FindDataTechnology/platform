#!/usr/bin/env node
// ── acp-chat: a PERSISTENT, interactive ACP session (ask, then follow up) ────
//
// The one-shot /tmp/run-worker-tracked.sh sends ONE prompt and exits — you can
// never ask a worker "how's it going?" or "why did you stall?". This keeps the
// ACP session alive across many prompts: start it, send a prompt, read the
// answer, then send another prompt in the SAME session (same context). That is
// what "message the worker mid-task" actually requires.
//
// Protocol: spawn the harness (doubao/claude via localAcpSpawnSpec), initialize,
// session/new once, then loop session/prompt on the SAME sessionId. Each prompt
// resolves on the session/prompt RESPONSE (stopReason); the assistant text is
// accumulated from session/update agent_message_chunk events in the meantime.
//
// Driven over a tiny line protocol on stdin (so a parent can talk to it):
//   <a line of text>   → send as the next prompt; prints the answer when it settles
//   /quit              → end the session and exit
// It also prints a ready banner so a parent knows it can start prompting.
//
// For an agent to drive it, spawn this and write prompts to its stdin, reading
// stdout; or import startAcpChat() directly (see below).
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { localAcpSpawnSpec } from "../server/acp-local-harnesses.js";

export function startAcpChat({ harness = "doubao", cwd = process.cwd(), env = {}, onDelta = null, onReady = null } = {}) {
  const spec = localAcpSpawnSpec(harness, { cwd });
  const child = spawn(spec.command, spec.args, { cwd, env: { ...process.env, ...spec.env, ...env } });
  let buf = "";
  let id = 0;
  const pending = new Map();
  const listeners = new Set(); // per-prompt update sinks
  let sessionId = null;

  child.stdout.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.method && m.id !== undefined) {
        // client-side requests the agent makes
        if (m.method === "session/request_permission") {
          const o = m.params?.options?.find((x) => /allow/i.test(x.optionId || x.name || "")) || m.params?.options?.[0];
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: o?.optionId } } }) + "\n");
        } else if (m.method === "fs/write_text_file") {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: null }) + "\n");
        } else if (m.method === "fs/read_text_file") {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "use terminal" } }) + "\n");
        } else {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unsupported" } }) + "\n");
        }
        continue;
      }
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); continue; }
      if (m.method === "session/update") {
        const u = m.params?.update;
        if (u?.sessionUpdate === "agent_message_chunk") {
          const text = u.content?.text || "";
          if (text) { for (const l of listeners) l(text); onDelta?.(text); }
        }
      }
    }
  });
  child.stderr.on("data", () => {});

  const request = (method, params) =>
    new Promise((resolve) => { const mid = ++id; pending.set(mid, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: mid, method, params }) + "\n"); });

  async function init() {
    await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }, clientInfo: { name: "acp-chat", version: "1.0.0" } });
    const ns = await request("session/new", { cwd, mcpServers: [] });
    if (ns.error) throw new Error(`session/new: ${JSON.stringify(ns.error).slice(0, 200)}`);
    sessionId = ns.result.sessionId;
    onReady?.(sessionId);
    return sessionId;
  }

  // Send one prompt on the SAME session; resolves with the assistant text +
  // stopReason. This is the "ask, then follow up" primitive.
  async function prompt(text, { onChunk = null, timeoutMs = 0 } = {}) {
    let acc = "";
    const sink = (t) => { acc += t; onChunk?.(t); };
    listeners.add(sink);
    let timer = null;
    const p = request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    const race = timeoutMs > 0
      ? Promise.race([p, new Promise((res) => { timer = setTimeout(() => res({ __timeout: true }), timeoutMs); })])
      : p;
    const r = await race;
    if (timer) clearTimeout(timer);
    listeners.delete(sink);
    if (r?.__timeout) return { text: acc, stopReason: "timeout(adapter still running)" };
    return { text: acc || "", stopReason: r?.result?.stopReason ?? r?.error?.message ?? "unknown" };
  }

  function close() { try { child.stdin.end(); } catch {} try { child.kill("SIGTERM"); } catch {} }

  return { init, prompt, close, get sessionId() { return sessionId; }, child };
}

// ── CLI driver: persistent session over stdin/stdout ─────────────────────────
async function main() {
  const harness = process.argv.includes("--harness") ? process.argv[process.argv.indexOf("--harness") + 1] : "doubao";
  const cwd = process.argv.includes("--cwd") ? process.argv[process.argv.indexOf("--cwd") + 1] : process.cwd();
  const chat = startAcpChat({ harness, cwd, onDelta: (t) => process.stdout.write(t) });
  await chat.init();
  process.stderr.write(`[acp-chat] ready (harness=${harness} session=${chat.sessionId}); type a prompt per line, /quit to end\n`);
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    const text = line.trim();
    if (!text) continue;
    if (text === "/quit") break;
    process.stderr.write(`[acp-chat] → prompt (${text.length} chars)\n`);
    const r = await chat.prompt(text);
    process.stdout.write(`\n[acp-chat] ✓ done stopReason=${r.stopReason} text=${r.text.length} chars\n`);
  }
  chat.close();
  process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error("[acp-chat]", e.message); process.exit(1); });
}
