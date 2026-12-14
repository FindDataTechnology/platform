#!/usr/bin/env node
// ── ACP handshake probe (acp-harness-execute-rollout 4.1) ──────────────────
// Spawn one harness's ACP entry, do initialize + session/new over stdio
// JSON-RPC (protocol v1), and report the wire result. Proves the channel and
// session setup; a full turn + double reading still needs each harness's
// model credential — handshake green is NOT the verified.execute tier.
//
//   node scripts/probe-acp-handshake.mjs            # all entries
//   node scripts/probe-acp-handshake.mjs qwen       # one entry
//
// Env per entry is deliberately empty: this probe verifies the WIRE, and a
// credentialed run belongs to the matrix rig (verify-harness-matrix.mjs).
import { spawn } from "node:child_process";

const ENTRIES = [
  ["claude-code", "claude-code-acp", []], // the runner's current allowlist entry
  ["codex", "npx", ["-y", "@agentclientprotocol/codex-acp"]],
  ["gemini-cli", "gemini", ["--acp"]],
  ["hermes", "hermes", ["acp"]],
  ["kimi", "kimi", ["acp"]],
  ["opencode", "opencode", ["acp"]],
  ["openclaw", "openclaw", ["acp"]],
  ["pi", "npx", ["-y", "pi-acp"]],
  ["qoder", "qoder", ["--acp"]],
  ["qwen", "qwen", ["--acp"]],
];
const ONLY = process.argv[2] ?? null;
const toRun = ONLY ? ENTRIES.filter(([id]) => id === ONLY) : ENTRIES;
if (toRun.length === 0) {
  console.error(`no entry for '${ONLY}' (known: ${ENTRIES.map((e) => e[0]).join(", ")})`);
  process.exit(2);
}

const results = [];
const jobs = toRun.map(async ([label, cmd, cargs]) => {
  const child = spawn(cmd, cargs, { stdio: ["pipe", "pipe", "pipe"], env: process.env });
  let buf = "";
  const pending = new Map();
  let nextId = 1;
  const result = { id: label, ok: false, init: null, session: null, error: null, stderr: "" };
  let done = false;
  function finish() {
    if (done) return;
    done = true;
    try { child.kill("SIGKILL"); } catch {}
    results.push(result);
  }
  child.stderr.on("data", (d) => {
    result.stderr += d.toString().slice(0, 400);
  });
  child.on("error", (e) => {
    result.error = `spawn: ${e.message}`;
    finish();
  });
  child.on("exit", (code, sig) => {
    if (!result.ok) {
      result.error = result.error || `exit ${code ?? sig}`;
      finish();
    }
  });
  child.stdout.on("data", (d) => {
    buf += d.toString();
    let nl;
    while (true) {
      nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error).slice(0, 300)));
        else resolve(msg.result);
      } else if (msg.method && msg.id != null) {
        // Server-initiated request (permission/fs): answer cancelled so the
        // harness never blocks the handshake waiting on a human.
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "cancelled" } } }) + "\n");
      }
    }
  });
  function rpc(method, params, timeoutMs = 20000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`timeout ${method}`));
        }
      }, timeoutMs);
    });
  }
  setTimeout(() => {
    result.error = result.error || "overall timeout";
    finish();
  }, 45000);
  return (async () => {
    try {
      result.init = await rpc("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
      }, 25000);
      const cwd = `/tmp/acp-handshake-ws-${label.replace(/\W/g, "")}`;
      const { mkdirSync } = await import("node:fs");
      mkdirSync(cwd, { recursive: true }); // qoder refuses a non-existent cwd
      result.session = await rpc("session/new", { cwd, mcpServers: [] }, 25000);
      result.ok = true;
    } catch (e) {
      result.error = e.message;
    } finally {
      finish();
    }
  })();
});
await Promise.all(jobs);
for (const r of results) console.log(JSON.stringify(r));