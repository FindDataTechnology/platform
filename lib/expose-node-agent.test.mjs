// openspec: cross-machine-expose — 多边缘节点代理池：一个节点同时接入两个独立枢纽边缘
// （各自 dataRoot/目录/机器凭据），两边都能经各自出站 WS 隧道代理真实 HTTP upstream。
// Run: node --test lib/expose-node-agent.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

import { createExposeCapability } from "../facet/expose-capability.js";
import { createExposeNodeAgentPool } from "./expose-node-agent.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startHub(tag) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), `facet-expose-pool-${tag}-`));
  const capability = createExposeCapability({
    dataRoot,
    env: { FACET_AUTH_MODE: "local", FACET_EXPOSE_DOMAIN: "apps.localhost", FACET_EXPOSE_SCHEME: "http" },
    log: { warn() {}, log() {} },
  });
  const app = express();
  capability.mountEdge(app);
  app.use(express.json());
  capability.registerRoutes(app);
  const server = http.createServer(app);
  capability.attachUpgrade(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return { tag, capability, server, port, url: `http://127.0.0.1:${port}`, dataRoot };
}

test("多边缘节点代理池：同一节点同时接入两个枢纽，各自经本枢纽隧道代理访问", async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`pool-up:${req.method}:${req.url}`);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = upstream.address().port;

  const hubA = await startHub("a");
  const hubB = await startHub("b");
  t.after(async () => {
    await new Promise((r) => hubA.server.close(r));
    await new Promise((r) => hubB.server.close(r));
    await new Promise((r) => upstream.close(r));
  });

  // 每个枢纽各自登记机器 + 一个能力服务（各自独立目录与机器凭据）
  const regA = hubA.capability.store.registerMachine({ name: "laptop", account: "me@example.com" });
  const regB = hubB.capability.store.registerMachine({ name: "laptop", account: "me@example.com" });
  assert.equal(regA.ok && regB.ok, true);
  const svcA = hubA.capability.store.createService({ machineId: regA.machine.id, account: "me@example.com", name: "A", slug: "xa", upstream: `127.0.0.1:${upPort}`, mode: "private", pathPrefixes: "/mcp/x", ability: "ability-a" });
  const svcB = hubB.capability.store.createService({ machineId: regB.machine.id, account: "me@example.com", name: "B", slug: "xb", upstream: `127.0.0.1:${upPort}`, mode: "private", pathPrefixes: "/mcp/x", ability: "ability-b" });
  assert.equal(svcA.ok && svcB.ok, true);

  const pool = createExposeNodeAgentPool({
    edges: [
      { edgeUrl: hubA.url, machineId: regA.machine.id, nodeToken: regA.nodeKey },
      { edgeUrl: hubB.url, machineId: regB.machine.id, nodeToken: regB.nodeKey },
    ],
    reconnect: true,
    reconnectBaseMs: 50,
    log: { warn() {}, log() {} },
  });
  pool.start();
  t.after(() => pool.stop());
  await pool.waitForConnection(5000);
  assert.equal(pool.stats.total, 2);
  assert.equal(pool.stats.connectedCount, 2);
  assert.equal(pool.stats.connected, true);
  assert.equal(hubA.capability.edge.isOnline(regA.machine.id), true);
  assert.equal(hubB.capability.edge.isOnline(regB.machine.id), true);

  // 经枢纽 A 的直连机器通道调用 → 走 A 自己的节点隧道 → 真 upstream
  const viaA = await fetch(`${hubA.url}/api/expose/x/xa/mcp/x?x=1`, {
    headers: { "x-expose-machine": regA.machine.id, authorization: `Bearer ${regA.nodeKey}` },
  });
  assert.equal(viaA.status, 200);
  assert.equal(await viaA.text(), "pool-up:GET:/mcp/x?x=1");
  // 经枢纽 B（另一个边缘、另一份机器凭据）→ 同样 200
  const viaB = await fetch(`${hubB.url}/api/expose/x/xb/mcp/x`, {
    headers: { "x-expose-machine": regB.machine.id, authorization: `Bearer ${regB.nodeKey}` },
  });
  assert.equal(viaB.status, 200);
  assert.equal(await viaB.text(), "pool-up:GET:/mcp/x");
  // 交叉凭据（A 的机器密钥调 B）→ 401，两个边缘的凭据边界互不串
  const cross = await fetch(`${hubB.url}/api/expose/x/xb/mcp/x`, {
    headers: { "x-expose-machine": regA.machine.id, authorization: `Bearer ${regA.nodeKey}` },
  });
  assert.equal(cross.status, 401);

  // 停掉池 → 两边机器都离线
  pool.stop();
  await sleep(100);
  assert.equal(hubA.capability.edge.isOnline(regA.machine.id), false);
  assert.equal(hubB.capability.edge.isOnline(regB.machine.id), false);

  // 负例：空 edges 抛错（不静默降级成空跑）
  assert.throws(() => createExposeNodeAgentPool({ edges: [] }), /至少一个 edge/);
});
