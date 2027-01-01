import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bridgePath = path.join(here, "acp-cdp-bridge.mjs");

function startBridge(env = {}) {
  const child = spawn(process.execPath, [bridgePath], {
    env: { ...process.env, TIDE_ACP_CDP_TRANSPORT: "fake", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  const lines = [];
  const waiters = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let i = buf.indexOf("\n");
    while (i >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
      let msg;
      try { msg = JSON.parse(l); } catch { continue; }
      lines.push(msg);
      for (const w of [...waiters]) {
        if (w.pred(msg)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
    }
  });
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitFor = (pred, ms = 5000) =>
    new Promise((resolve, reject) => {
      const found = lines.find(pred);
      if (found) return resolve(found);
      const w = { pred, resolve };
      waiters.push(w);
      const t = setTimeout(() => reject(new Error("timeout waiting for message")), ms);
      t.unref?.();
    });
  return { child, send, waitFor, lines };
}

test("initialize 声明 loadSession:false", async () => {
  const b = startBridge();
  b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientInfo: { name: "facet-agent-runner", version: "1.0.0" } } });
  const r = await b.waitFor((m) => m.id === 1);
  assert.equal(r.result.protocolVersion, 1);
  assert.equal(r.result.agentCapabilities.loadSession, false);
  b.child.kill();
});

test("session/new + set_config_option + prompt → agent_message_chunk + end_turn", async () => {
  const b = startBridge({ TIDE_ACP_CDP_FAKE_REPLY: "收到" });
  b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  await b.waitFor((m) => m.id === 1);
  b.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
  const nr = await b.waitFor((m) => m.id === 2);
  assert.ok(nr.result.sessionId);
  b.send({ jsonrpc: "2.0", id: 3, method: "session/set_config_option", params: { sessionId: nr.result.sessionId, configId: "model", value: "DeepSeek V4.1 Flash" } });
  assert.deepEqual((await b.waitFor((m) => m.id === 3)).result, {});
  b.send({ jsonrpc: "2.0", id: 4, method: "session/prompt", params: { sessionId: nr.result.sessionId, prompt: [{ type: "text", text: "ping" }, { type: "text", text: "pong" }] } });
  const pr = await b.waitFor((m) => m.id === 4);
  assert.equal(pr.result.stopReason, "end_turn");
  const chunk = b.lines.find((m) => m.method === "session/update" && m.params?.update?.sessionUpdate === "agent_message_chunk");
  assert.ok(chunk, "no agent_message_chunk notification");
  assert.equal(chunk.params.update.content.text, "收到");
  assert.ok(b.lines.indexOf(chunk) < b.lines.indexOf(pr), "chunk must arrive before prompt response");
  b.child.kill();
});

test("未知方法 → -32601", async () => {
  const b = startBridge();
  b.send({ jsonrpc: "2.0", id: 9, method: "session/resume", params: {} });
  const r = await b.waitFor((m) => m.id === 9);
  assert.equal(r.error.code, -32601);
  b.child.kill();
});

test("session/cancel → stopReason cancelled", async () => {
  const b = startBridge({ TIDE_ACP_CDP_FAKE_DELAY_MS: "800" });
  b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  await b.waitFor((m) => m.id === 1);
  b.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
  const nr = await b.waitFor((m) => m.id === 2);
  const sid = nr.result.sessionId;
  b.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "long" }] } });
  setTimeout(() => b.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: sid } }), 60);
  const pr = await b.waitFor((m) => m.id === 3);
  assert.equal(pr.result.stopReason, "cancelled");
  b.child.kill();
});

test("TIDE_ACP_CDP_DOUBAO_ENTRY：用当前 node 执行 JS entry（Windows 上 spawn .cmd 被拦的替代路径）", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-cdp-entry-"));
  const entry = path.join(dir, "fake-doubao-entry.mjs");
  // strip node/script argv → 模拟 doubao-cli：读 argv 里 -- 之后的 prompt，输出 sessions create 的 JSON 形状
  fs.writeFileSync(entry, `const i = process.argv.indexOf("--"); const p = i >= 0 ? process.argv[i + 1] : ""; console.log(JSON.stringify({ status: "completed", reply: { role: "assistant", text: "ENTRY-OK:" + p } }));\n`);
  const b = startBridge({ TIDE_ACP_CDP_TRANSPORT: "doubao", TIDE_ACP_CDP_DOUBAO_ENTRY: entry, TIDE_ACP_CDP_DOUBAO_BIN: "doubao-does-not-exist" });
  try {
    b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await b.waitFor((m) => m.id === 1);
    b.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
    const nr = await b.waitFor((m) => m.id === 2);
    b.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: nr.result.sessionId, prompt: [{ type: "text", text: "hello-entry" }] } });
    const pr = await b.waitFor((m) => m.id === 3);
    assert.equal(pr.result.stopReason, "end_turn");
    const chunk = b.lines.find((m) => m.method === "session/update" && m.params?.update?.sessionUpdate === "agent_message_chunk");
    assert.equal(chunk.params.update.content.text, "ENTRY-OK:hello-entry");
  } finally {
    b.child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
