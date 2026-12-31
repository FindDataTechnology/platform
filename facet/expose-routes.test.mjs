// openspec: cross-machine-expose — 端到端真 loopback 测试：Express 控制面 + 边缘 + 节点代理(WS 出站) + 真 HTTP upstream。
// Run: node --test facet/expose-routes.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

import { createExposeCapability } from "./expose-capability.js";
import { createExposeNodeAgent } from "../lib/expose-node-agent.js";
import { scryptHash } from "../lib/auth-provider.js";

function httpJson(port, { host, method = "GET", path: p = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const h = { ...headers };
    if (host) h.host = host;
    if (payload) {
      h["content-type"] = h["content-type"] || "application/json";
      h["content-length"] = String(payload.length);
    }
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("e2e: 机器注册 → agent 出站连接 → 三模式访问裁决 → 撤销即时 → 逐次审计", async (t) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-expose-e2e-"));
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain", "x-upstream": "1" });
    res.end(`upstream:${req.method}:${req.url}`);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = upstream.address().port;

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
  const hub = `http://127.0.0.1:${port}`;
  const cleanup = [];
  t.after(async () => {
    for (const fn of cleanup.reverse()) {
      try {
        await fn();
      } catch {
        /* ignore */
      }
    }
    await new Promise((r) => server.close(r));
    await new Promise((r) => upstream.close(r));
  });

  // ── 0. 非对外域名不拦截：/api/expose/auth/config 在回环直连下可达（隐式 owner 环境） ──
  const cfg = await httpJson(port, { path: "/api/expose/auth/config" });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.mode, "local");
  assert.equal(cfg.json.bootstrapRequired, true);
  assert.equal(cfg.json.providers.local.enabled, true);
  // bootstrap 前本机直连：占位 owner@local
  assert.equal((await httpJson(port, { path: "/api/expose/summary" })).json.account, "owner@local");

  // ── 1a. 本地 provider bootstrap：一次性令牌建管理员 → 拿会话 cookie ──
  const bootToken = capability.auth.readBootstrapToken();
  const login = await httpJson(port, { method: "POST", path: "/api/expose/auth/local/login", body: { email: "me@example.com", password: "password123", bootstrapToken: bootToken } });
  assert.equal(login.status, 200, login.text);
  const cookie = /facet_auth=([^;]+)/.exec(login.headers["set-cookie"])[1];
  const cookieH = { cookie: `facet_auth=${cookie}` };
  // bootstrap 之后本机直连（CLI 不用带 cookie）与登录账号是同一个身份
  const sumAfterLogin = await httpJson(port, { path: "/api/expose/summary" });
  assert.equal(sumAfterLogin.json.account, "me@example.com");

  // ── 1b. 登记机器（带登录会话） ──
  const reg = await httpJson(port, { method: "POST", path: "/api/expose/machines", headers: cookieH, body: { name: "mac-test" } });
  assert.equal(reg.status, 201, reg.text);
  const machineId = reg.json.machine.id;
  const nodeToken = reg.json.nodeToken;
  assert.match(nodeToken, /^exn_/);
  assert.equal(reg.json.machine.account, "me@example.com");
  // 列表里不再出现 nodeToken/hash
  const listM = await httpJson(port, { path: "/api/expose/machines", headers: cookieH });
  assert.equal(listM.json.machines.length, 1);
  assert.equal(JSON.stringify(listM.json).includes(nodeToken), false);

  // ── 2. 节点代理出站连 /agent；错误密钥被 401 ──
  const badAgent = createExposeNodeAgent({ edgeUrl: hub, machineId, nodeToken: "exn_wrong", reconnect: false, log: { warn() {}, log() {} } });
  badAgent.start();
  await sleep(150);
  assert.equal(badAgent.stats.connected, false);
  badAgent.stop();
  assert.equal(await httpJson(port, { host: "demo.apps.localhost", path: "/" }).then(async () => capability.edge.isOnline(machineId)), false);

  const agent = createExposeNodeAgent({ edgeUrl: hub, machineId, nodeToken, reconnect: true, reconnectBaseMs: 50, log: { warn() {}, log() {} } });
  agent.start();
  cleanup.push(() => agent.stop());
  await agent.waitForConnection(5000);
  assert.equal(capability.edge.isOnline(machineId), true);
  const mAfter = (await httpJson(port, { path: "/api/expose/machines" })).json.machines[0];
  assert.equal(mAfter.online, true);
  assert.equal(mAfter.agentVersion, "0.1.0");
  assert.ok(mAfter.lastSeenAt > 0);

  // ── 3. 私有模式（private）：无登录 401 → 本地登录拿 cookie → 本人 200 → 别人 403 ──
  const svcPriv = await httpJson(port, { method: "POST", path: "/api/expose/services", headers: cookieH, body: { machineId, name: "私有服务", slug: "demo", upstream: `127.0.0.1:${upPort}`, mode: "private" } });
  assert.equal(svcPriv.status, 201, svcPriv.text);
  const privId = svcPriv.json.service.id;
  const noAuth = await httpJson(port, { host: "demo.apps.localhost", path: "/hello?x=1" });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.json.error, "login-required");

  const authed = await httpJson(port, { host: "demo.apps.localhost", path: "/hello?x=1", headers: cookieH });
  assert.equal(authed.status, 200, authed.text);
  assert.equal(authed.text, "upstream:GET:/hello?x=1");
  assert.equal(authed.headers["x-expose-service"], "demo");
  assert.equal(authed.headers["x-upstream"], "1");

  // 第二个账号（直接写入 users.json 模拟管理员另建成员）：同一服务 → 403；管理 API 看不到别人的服务
  const usersFile = path.join(dataRoot, "auth", "users.json");
  const users = JSON.parse(fs.readFileSync(usersFile, "utf8"));
  const salt = "00112233445566778899aabbccddeeff";
  users.users.push({ email: "other@example.com", groups: [], salt, hash: scryptHash("password123", salt), createdAt: Date.now() });
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));
  const login2 = await httpJson(port, { method: "POST", path: "/api/expose/auth/local/login", body: { email: "other@example.com", password: "password123" } });
  const cookie2 = /facet_auth=([^;]+)/.exec(login2.headers["set-cookie"])[1];
  const otherAccess = await httpJson(port, { host: "demo.apps.localhost", path: "/hello", headers: { cookie: `facet_auth=${cookie2}` } });
  assert.equal(otherAccess.status, 403);
  assert.equal(otherAccess.json.error, "not-owner");
  const otherList = await httpJson(port, { path: "/api/expose/services", headers: { cookie: `facet_auth=${cookie2}` } });
  assert.equal(otherList.json.services.length, 0);
  const otherPatch = await httpJson(port, { method: "PATCH", path: `/api/expose/services/${privId}`, headers: { cookie: `facet_auth=${cookie2}` }, body: { name: "hijack" } });
  assert.equal(otherPatch.status, 403);

  // ── 4. granted 模式：无 grant 401；Bearer / ?grant= 放行；越 scope 403；撤销后下一请求 403 ──
  const svcG = await httpJson(port, { method: "POST", path: "/api/expose/services", headers: { cookie: `facet_auth=${cookie}` }, body: { machineId, name: "授权服务", slug: "g", upstream: `127.0.0.1:${upPort}`, mode: "granted", pathPrefixes: "/api/chat,/join" } });
  assert.equal(svcG.status, 201, svcG.text);
  const gId = svcG.json.service.id;
  assert.equal((await httpJson(port, { host: "g.apps.localhost", path: "/api/chat" })).status, 401);
  const grantRes = await httpJson(port, { method: "POST", path: `/api/expose/services/${gId}/grants`, headers: { cookie: `facet_auth=${cookie}` }, body: { sub: "agent:r2", scopes: "/api/chat", ttlSec: 120 } });
  assert.equal(grantRes.status, 201, grantRes.text);
  const grantId = grantRes.json.grant.id;
  const grantToken = grantRes.json.token;
  assert.match(grantToken, /^exg1\./);
  assert.match(grantRes.json.grantUrl, /\/api\/chat\?grant=exg1\./);
  const withGrant = await httpJson(port, { host: "g.apps.localhost", path: "/api/chat?x=1", headers: { authorization: `Bearer ${grantToken}` } });
  assert.equal(withGrant.status, 200, withGrant.text);
  assert.equal(withGrant.text, "upstream:GET:/api/chat?x=1");
  // ?grant= 一次性链接也可用
  const viaQuery = await httpJson(port, { host: "g.apps.localhost", path: `/api/chat?grant=${encodeURIComponent(grantToken)}` });
  assert.equal(viaQuery.status, 200);
  // 越 scope：/join 不在 grant 里（虽然服务登记了）
  const outScope = await httpJson(port, { host: "g.apps.localhost", path: "/join", headers: { authorization: `Bearer ${grantToken}` } });
  assert.equal(outScope.status, 403);
  assert.equal(outScope.json.error, "path-not-in-grant");
  // 伪造签名 token
  const forged = `${grantToken.slice(0, -6)}AAAAAA`;
  const forgedRes = await httpJson(port, { host: "g.apps.localhost", path: "/api/chat", headers: { authorization: `Bearer ${forged}` } });
  assert.equal(forgedRes.status, 401);
  assert.equal(forgedRes.json.error, "grant-bad-signature");
  // 撤销 → 下一请求立刻 403 grant-revoked（无缓存）
  const revoke = await httpJson(port, { method: "POST", path: `/api/expose/grants/${grantId}/revoke`, headers: { cookie: `facet_auth=${cookie}` } });
  assert.equal(revoke.status, 200);
  const afterRevoke = await httpJson(port, { host: "g.apps.localhost", path: "/api/chat", headers: { authorization: `Bearer ${grantToken}` } });
  assert.equal(afterRevoke.status, 403);
  assert.equal(afterRevoke.json.error, "grant-revoked");

  // ── 5. public-anonymous：前缀白名单内放行、以外 404、停用 404 ──
  const svcPub = await httpJson(port, { method: "POST", path: "/api/expose/services", headers: { cookie: `facet_auth=${cookie}` }, body: { machineId, name: "公开入口", slug: "pub", upstream: `127.0.0.1:${upPort}`, mode: "public-anonymous", pathPrefixes: "/join,/qr.png", ttlSec: 60 } });
  assert.equal(svcPub.status, 201, svcPub.text);
  const pubId = svcPub.json.service.id;
  assert.equal((await httpJson(port, { host: "pub.apps.localhost", path: "/join" })).status, 200);
  const pubOut = await httpJson(port, { host: "pub.apps.localhost", path: "/admin" });
  assert.equal(pubOut.status, 404);
  assert.equal(pubOut.json.error, "path-not-exposed");
  const disable = await httpJson(port, { method: "PATCH", path: `/api/expose/services/${pubId}`, headers: { cookie: `facet_auth=${cookie}` }, body: { enabled: false } });
  assert.equal(disable.status, 200, disable.text);
  const afterDisable = await httpJson(port, { host: "pub.apps.localhost", path: "/join" });
  assert.equal(afterDisable.status, 404);
  assert.equal(afterDisable.json.error, "service-disabled");

  // ── 6. 逐次审计：allow + deny 都有记录，字段齐全（谁/从哪/哪个服务/哪条路径/结果） ──
  const audit = await httpJson(port, { path: "/api/expose/audit?limit=200", headers: { cookie: `facet_auth=${cookie}` } });
  assert.equal(audit.status, 200);
  const rows = audit.json.audit;
  assert.ok(rows.length >= 8, `审计条数太少: ${rows.length}`);
  assert.ok(rows.some((r) => r.allow === true && r.slug === "demo" && r.path === "/hello" && r.subject === "me@example.com"));
  assert.ok(rows.some((r) => r.allow === false && r.reason === "login-required" && r.status === 401));
  assert.ok(rows.some((r) => r.allow === false && r.reason === "grant-revoked" && r.status === 403));
  assert.ok(rows.some((r) => r.allow === false && r.reason === "path-not-exposed" && r.status === 404));
  assert.ok(rows.every((r) => typeof r.ip === "string" && typeof r.ts === "number" && typeof r.method === "string"));
  // 别人看不到我的服务审计
  const otherAudit = await httpJson(port, { path: "/api/expose/audit", headers: { cookie: `facet_auth=${cookie2}` } });
  assert.equal(otherAudit.json.audit.length, 0);

  // ── 7. 机器离线 → 503 ──
  agent.stop();
  await sleep(100);
  const offline = await httpJson(port, { host: "demo.apps.localhost", path: "/hello", headers: { cookie: `facet_auth=${cookie}` } });
  assert.equal(offline.status, 503);
  assert.equal(offline.json.error, "machine-offline");

  // ── 8. summary 管理读面组装正确 ──
  const summary = await httpJson(port, { path: "/api/expose/summary", headers: { cookie: `facet_auth=${cookie}` } });
  assert.equal(summary.status, 200);
  assert.equal(summary.json.account, "me@example.com");
  assert.equal(summary.json.services.length, 3);
  assert.equal(summary.json.machines.length, 1);
  assert.equal(summary.json.services.find((s) => s.slug === "demo").url, "http://demo.apps.localhost");

  // ── 9. 令牌轮换：旧密钥/旧连接立即失效，新密钥可重新上线并继续代理 ──
  const agentBeforeRotate = createExposeNodeAgent({ edgeUrl: hub, machineId, nodeToken, reconnect: true, reconnectBaseMs: 50, log: { warn() {}, log() {} } });
  agentBeforeRotate.start();
  cleanup.push(() => agentBeforeRotate.stop());
  await agentBeforeRotate.waitForConnection(5000);
  assert.equal(capability.edge.isOnline(machineId), true);
  const rot = await httpJson(port, { method: "POST", path: `/api/expose/machines/${machineId}/rotate-token`, headers: { cookie: `facet_auth=${cookie}` }, body: {} });
  assert.equal(rot.status, 200, rot.text);
  assert.match(rot.json.nodeToken, /^exn_/);
  assert.notEqual(rot.json.nodeToken, nodeToken);
  assert.equal(rot.json.disconnected, true, "旧密钥建立的连接被立刻踢掉");
  assert.equal(rot.json.machine.nodeKeyHash, undefined);
  assert.ok(rot.json.machine.keyRotatedAt > 0);
  await sleep(150);
  assert.equal(capability.edge.isOnline(machineId), false, "轮换后机器立即离线");
  // 旧密钥不能再建立 /agent 连接（握手 401），且不会再上线
  const staleAgent = createExposeNodeAgent({ edgeUrl: hub, machineId, nodeToken, reconnect: false, log: { warn() {}, log() {} } });
  staleAgent.start();
  await sleep(150);
  assert.equal(staleAgent.stats.connected, false);
  staleAgent.stop();
  assert.equal(capability.edge.isOnline(machineId), false);
  // 新密钥重新上线 → 代理恢复 200
  const agentAfterRotate = createExposeNodeAgent({ edgeUrl: hub, machineId, nodeToken: rot.json.nodeToken, reconnect: true, reconnectBaseMs: 50, log: { warn() {}, log() {} } });
  agentAfterRotate.start();
  cleanup.push(() => agentAfterRotate.stop());
  await agentAfterRotate.waitForConnection(5000);
  assert.equal(capability.edge.isOnline(machineId), true);
  const afterRotate = await httpJson(port, { host: "demo.apps.localhost", path: "/hello", headers: { cookie: `facet_auth=${cookie}` } });
  assert.equal(afterRotate.status, 200, afterRotate.text);
  // 别的账号不能轮换我的机器（403）；不存在的机器 404
  const otherRotate = await httpJson(port, { method: "POST", path: `/api/expose/machines/${machineId}/rotate-token`, headers: { cookie: `facet_auth=${cookie2}` }, body: {} });
  assert.equal(otherRotate.status, 403);
  const missingRotate = await httpJson(port, { method: "POST", path: "/api/expose/machines/m_nope/rotate-token", headers: { cookie: `facet_auth=${cookie}` }, body: {} });
  assert.equal(missingRotate.status, 404);
});
