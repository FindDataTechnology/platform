// openspec: cross-machine-expose — WS upgrade 路由边界单测：
// - /agent 无密钥 → 401（不悬挂）
// - 没有 chat relay 时，非 /agent 的 upgrade（含 /）被销毁，不悬挂
// - 有 chat relay 时，/ 交给 chat relay 处理；/agent 仍归 expose
// Run: node --test facet/expose-upgrade.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";

import { createExposeCapability } from "./expose-capability.js";

function tryConnect(port, wsPath, headers = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, { headers, handshakeTimeout: 1500 });
    const done = (outcome) => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      resolve(outcome);
    };
    ws.on("open", () => done({ outcome: "open" }));
    ws.on("unexpected-response", (_req, res) => done({ outcome: "http", status: res.statusCode }));
    ws.on("error", (e) => done({ outcome: "error", message: e.message }));
    ws.on("close", (code) => done({ outcome: "close", code }));
    setTimeout(() => done({ outcome: "timeout" }), 2500);
  });
}

test("upgrade 路由：/agent 归 expose（无密钥 401），其它路径不悬挂，有 chat relay 时 / 让给 chat", async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-expose-upg-"));
  const capability = createExposeCapability({ dataRoot, env: { FACET_AUTH_MODE: "local" }, log: { warn() {}, log() {} } });
  const server = http.createServer((_req, res) => res.end("ok"));
  capability.attachUpgrade(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  t.after(() => new Promise((r) => server.close(r)));

  // /agent 无密钥 → 401
  const noCred = await tryConnect(port, "/agent");
  assert.equal(noCred.outcome, "http");
  assert.equal(noCred.status, 401);
  // 只有 expose 一个升级监听器：/ 和其它路径都被销毁（旧行为：未知 upgrade 不悬挂）
  const rootAlone = await tryConnect(port, "/");
  assert.notEqual(rootAlone.outcome, "timeout");
  assert.notEqual(rootAlone.outcome, "open");
  const other = await tryConnect(port, "/whatever");
  assert.notEqual(other.outcome, "timeout");

  // 模拟 chat relay 挂上来：/ 应该交给它（这里回 401），/agent 仍归 expose
  let chatSeen = 0;
  server.on("upgrade", (req, socket) => {
    if (String(req.url).split("?")[0] === "/") {
      chatSeen += 1;
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
    } else if (!socket.__facetExposeHandled) {
      socket.destroy();
    }
  });
  const rootWithChat = await tryConnect(port, "/");
  assert.equal(rootWithChat.outcome, "http");
  assert.equal(rootWithChat.status, 401);
  assert.equal(chatSeen, 1);
  const agentStill = await tryConnect(port, "/agent");
  assert.equal(agentStill.outcome, "http");
  assert.equal(agentStill.status, 401);
});
