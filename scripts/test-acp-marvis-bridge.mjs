import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bridgePath = path.join(here, "acp-marvis-bridge.mjs");

function startBridge(env = {}) {
  const child = spawn(process.execPath, [bridgePath], {
    env: { ...process.env, TIDE_ACP_MARVIS_TRANSPORT: "fake", ...env },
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

async function withFakeGateway(handler, fn) {
  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = srv.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}/v1/chat/completions`);
  } finally {
    srv.close();
  }
}

test("initialize 声明 loadSession:false 且无需 authMethods", async () => {
  const b = startBridge();
  b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientInfo: { name: "facet-agent-runner", version: "1.0.0" } } });
  const r = await b.waitFor((m) => m.id === 1);
  assert.equal(r.result.protocolVersion, 1);
  assert.equal(r.result.agentCapabilities.loadSession, false);
  assert.deepEqual(r.result.authMethods, []);
  b.child.kill();
});

test("session/new + set_config_option + prompt → agent_message_chunk + end_turn (fake)", async () => {
  const b = startBridge({ TIDE_ACP_MARVIS_FAKE_REPLY: "梅维斯通" });
  b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  await b.waitFor((m) => m.id === 1);
  b.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
  const nr = await b.waitFor((m) => m.id === 2);
  assert.ok(nr.result.sessionId);
  b.send({ jsonrpc: "2.0", id: 3, method: "session/set_config_option", params: { sessionId: nr.result.sessionId, configId: "model", value: "marvis-agent" } });
  assert.deepEqual((await b.waitFor((m) => m.id === 3)).result, {});
  b.send({ jsonrpc: "2.0", id: 4, method: "session/prompt", params: { sessionId: nr.result.sessionId, prompt: [{ type: "text", text: "ping" }, { type: "text", text: "pong" }] } });
  const pr = await b.waitFor((m) => m.id === 4);
  assert.equal(pr.result.stopReason, "end_turn");
  const chunk = b.lines.find((m) => m.method === "session/update" && m.params?.update?.sessionUpdate === "agent_message_chunk");
  assert.ok(chunk, "no agent_message_chunk notification");
  assert.equal(chunk.params.update.content.text, "梅维斯通");
  assert.ok(b.lines.indexOf(chunk) < b.lines.indexOf(pr), "chunk must arrive before prompt response");
  b.child.kill();
});

test("HTTP 形态：POST /v1/chat/completions 的 choices[0].message.content 成为回复文本", async () => {
  let seen = null;
  await withFakeGateway((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen = { url: req.url, method: req.method, body: JSON.parse(body) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "MV-HTTP-OK" } }] }));
    });
  }, async (url) => {
    const b = startBridge({ TIDE_ACP_MARVIS_TRANSPORT: "http", TIDE_ACP_MARVIS_URL: url, TIDE_ACP_MARVIS_MODEL: "marvis-agent" });
    b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await b.waitFor((m) => m.id === 1);
    b.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
    const nr = await b.waitFor((m) => m.id === 2);
    b.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: nr.result.sessionId, prompt: [{ type: "text", text: "回复令牌 MV-HTTP-OK" }] } });
    const pr = await b.waitFor((m) => m.id === 3);
    assert.equal(pr.result.stopReason, "end_turn");
    const chunk = b.lines.find((m) => m.method === "session/update" && m.params?.update?.sessionUpdate === "agent_message_chunk");
    assert.equal(chunk.params.update.content.text, "MV-HTTP-OK");
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, "/v1/chat/completions");
    assert.equal(seen.body.model, "marvis-agent");
    assert.deepEqual(seen.body.messages, [{ role: "user", content: "回复令牌 MV-HTTP-OK" }]);
    assert.equal(seen.body.stream, false);
    b.child.kill();
  });
});

test("HTTP 502 → JSON-RPC error -32000，带状态码与响应片段", async () => {
  await withFakeGateway((_req, res) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "gateway down" } }));
  }, async (url) => {
    const b = startBridge({ TIDE_ACP_MARVIS_TRANSPORT: "http", TIDE_ACP_MARVIS_URL: url });
    b.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await b.waitFor((m) => m.id === 1);
    b.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
    const nr = await b.waitFor((m) => m.id === 2);
    b.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: nr.result.sessionId, prompt: [{ type: "text", text: "hi" }] } });
    const er = await b.waitFor((m) => m.id === 3);
    assert.equal(er.error.code, -32000);
    assert.match(er.error.message, /HTTP 502/);
    assert.match(er.error.message, /gateway down/);
    b.child.kill();
  });
});

test("未知方法 → -32601", async () => {
  const b = startBridge();
  b.send({ jsonrpc: "2.0", id: 9, method: "session/resume", params: {} });
  const r = await b.waitFor((m) => m.id === 9);
  assert.equal(r.error.code, -32601);
  b.child.kill();
});