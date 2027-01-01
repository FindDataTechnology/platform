#!/usr/bin/env node
// Minimal long-lived ACP stdio server used by the srt local sandbox probe. It
// speaks newline-delimited JSON-RPC and stays alive across turns so the probe
// exercises real bidirectional stdio through the srt CLI wrapper, then verifies
// that killing the wrapper's process group also reaps a grandchild process.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const raw = line.trim();
  if (!raw) return;
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: false },
        authMethods: [],
        agentInfo: { name: "srt-echo-acp", version: "1.0.0" },
      },
    });
    return;
  }
  if (method === "session/new") {
    send({ jsonrpc: "2.0", id, result: { sessionId: "srt-echo-session" } });
    return;
  }
  if (method === "session/prompt") {
    const text = (params?.prompt ?? []).map((p) => p?.text ?? "").join("");
    if (text.includes("spawn-child")) {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
        detached: false,
      });
      try { fs.writeFileSync(path.join(process.cwd(), ".srt-child-pid"), String(child.pid)); } catch {}
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params?.sessionId ?? "srt-echo-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "pong" },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id,
      result: { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } },
    });
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, result: { ok: true } });
  }
});

process.stdin.on("end", () => process.exit(0));
