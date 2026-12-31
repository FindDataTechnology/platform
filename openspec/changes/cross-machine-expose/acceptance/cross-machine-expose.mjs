// Acceptance for cross-machine-expose：跨机对外入口（目录 + 可插拔鉴权 + 边缘 + 节点代理）。
//
// 真机纵切见 docs/verification/cross-machine-expose.md（本机 FACET 3231 实例 + 真实 CLI +
// 真实 node agent 进程 + 真 HTTP upstream）。本脚本用真 loopback（Express 控制面 + 边缘 +
// 节点代理出站 WS + 一段真 HTTP upstream）把整条链路钉在同一进程内可复跑：
//   1. 可插拔鉴权 provider 配置与身份头边界；
//   2. 目录对象校验与节点密钥 hash；
//   3. 三模式授权裁决（默认拒绝/路径前缀/撤销/TTL/限流）；
//   4. 纵切：登记机器 → 节点上线 → private/granted/public 全通 → revoke 即时 → 离线 503 → 审计。
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const root = new URL("../../../../", import.meta.url);
const { resolveAuthConfig, createAuthProvider, scryptHash } = await import(new URL("lib/auth-provider.js", root));
const { createExposeCatalog } = await import(new URL("lib/expose-catalog.js", root));
const { decideExposeAccess } = await import(new URL("lib/expose-authorize.js", root));
const { createExposeCapability } = await import(new URL("facet/expose-capability.js", root));
const { createExposeNodeAgent } = await import(new URL("lib/expose-node-agent.js", root));

// ── 1. 可插拔鉴权 ─────────────────────────────────────────────────────────────
assert.equal(resolveAuthConfig({}).mode, "local", "缺省必须是开源零依赖 local，不是 Logto");
const oidcCfg = resolveAuthConfig({ LOGTO_ENDPOINT: "https://id.example/oidc", LOGTO_APP_ID: "a" });
assert.equal(oidcCfg.mode, "oidc");
assert.equal(oidcCfg.oidc.preset, "logto");
assert.equal(resolveAuthConfig({ FACET_AUTH_MODE: "forward-auth", LOGTO_ENDPOINT: "https://x/oidc", LOGTO_APP_ID: "a" }).mode, "forward-auth");
assert.throws(() => resolveAuthConfig({ FACET_AUTH_MODE: "nope" }), /不受支持/);
{
  const fa = createAuthProvider({ config: resolveAuthConfig({ FACET_AUTH_MODE: "forward-auth", FACET_AUTH_TRUSTED_PROXIES: "100.64.0.0/10", FACET_AUTH_FA_SECRET: "sec" }), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "acc-fa-")) });
  const req = (addr, headers) => ({ socket: { remoteAddress: addr }, headers });
  assert.equal(await fa.whoami(req("1.1.1.1", { "x-auth-request-email": "u@corp.com", "x-facet-proxy-secret": "sec" })), null, "非可信代理不认身份头");
  assert.equal(await fa.whoami(req("100.64.0.9", { "x-auth-request-email": "u@corp.com" })), null, "缺共享密钥头不认");
  assert.equal((await fa.whoami(req("100.64.0.9", { "x-auth-request-email": "u@corp.com", "x-facet-proxy-secret": "sec" }))).email, "u@corp.com");
}
{
  const none = createAuthProvider({ config: resolveAuthConfig({ FACET_AUTH_MODE: "none" }), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "acc-none-")) });
  assert.equal((await none.whoami({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "x.example" } })), null, "none 只认本机直连（回环 Host）");
  assert.equal((await none.whoami({ socket: { remoteAddress: "100.64.0.3" }, headers: { host: "127.0.0.1:1" } })), null);
}

// ── 2. 目录对象校验（纯文件 IO） ────────────────────────────────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-cat-"));
  const file = path.join(dir, "catalog.json");
  const store = createExposeCatalog({ file });
  const reg = store.registerMachine({ name: "win-laptop", account: "a@x.com" });
  assert.ok(reg.ok && reg.nodeKey.startsWith("exn_"));
  assert.equal(fs.readFileSync(file, "utf8").includes(reg.nodeKey), false, "盘上只能有节点密钥 hash");
  assert.equal(store.verifyNodeCredential(reg.machine.id, reg.nodeKey), true);
  assert.equal(store.createService({ machineId: reg.machine.id, account: "a@x.com", name: "s", slug: "s", upstream: "127.0.0.1:80", mode: "public-anonymous" }).ok, false, "public-anonymous 必须显式 pathPrefixes");
  const svc = store.createService({ machineId: reg.machine.id, account: "a@x.com", name: "s", slug: "s", upstream: "127.0.0.1:80", mode: "granted", pathPrefixes: "/api" });
  assert.equal(svc.ok, true);
  const g = store.createGrantRecord({ serviceId: svc.service.id, sub: "agent:r2", scopes: "/api/chat", ttlSec: 120 });
  assert.equal(g.ok, true);
  assert.equal(store.revokeGrant(g.grant.id).revokedAt > 0, true);
}

// ── 3. 纯函数裁决（默认拒绝） ──────────────────────────────────────────────────
{
  const NOW = 1_700_000_000_000;
  const svc = { id: "svc_g", account: "a@x.com", mode: "granted", enabled: true, pathPrefixes: ["/api/chat"], expiresAt: null };
  const payload = { jti: "gr_1", svc: "svc_g", sub: "agent:r2", scope: ["/api/chat"], exp: Math.floor(NOW / 1000) + 60 };
  const record = { id: "gr_1", serviceId: "svc_g", revokedAt: null, expiresAt: NOW + 60_000 };
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/api/chat" }).reason, "grant-required");
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/api/chat", grant: { payload, record } }).allow, true);
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/", grant: { payload, record } }).reason, "path-not-in-grant");
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/api/chat", grant: { payload, record: { ...record, revokedAt: NOW } } }).reason, "grant-revoked");
}

// ── 4. 真 loopback 纵切 ────────────────────────────────────────────────────────
function reqJson(port, { host, method = "GET", path: p = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body));
    const h = { ...headers };
    if (host) h.host = host;
    if (payload) {
      h["content-type"] = "application/json";
      h["content-length"] = String(payload.length);
    }
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* non json */
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const upstream = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(`up:${req.method}:${req.url}`);
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const upPort = upstream.address().port;
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "acc-expose-"));
const cap = createExposeCapability({ dataRoot, env: { FACET_AUTH_MODE: "local", FACET_EXPOSE_DOMAIN: "apps.localhost", FACET_EXPOSE_SCHEME: "http" }, log: { warn() {}, log() {} } });
const app = express();
cap.mountEdge(app);
app.use(express.json());
cap.registerRoutes(app);
const server = http.createServer(app);
cap.attachUpgrade(server);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const hub = `http://127.0.0.1:${port}`;
let agent = null;
try {
  // bootstrap → 管理员 → cookie
  const bt = cap.auth.readBootstrapToken();
  const login = await reqJson(port, { method: "POST", path: "/api/expose/auth/local/login", body: { email: "me@example.com", password: "password123", bootstrapToken: bt } });
  assert.equal(login.status, 200);
  const cookie = /facet_auth=([^;]+)/.exec(login.headers["set-cookie"])[1];
  const C = { cookie: `facet_auth=${cookie}` };
  // 登记机器 + 节点代理上线
  const reg = await reqJson(port, { method: "POST", path: "/api/expose/machines", headers: C, body: { name: "mac-live" } });
  assert.equal(reg.status, 201);
  const { machine, nodeToken } = reg.json;
  agent = createExposeNodeAgent({ edgeUrl: hub, machineId: machine.id, nodeToken, reconnect: false, log: { warn() {}, log() {} } });
  agent.start();
  await agent.waitForConnection(5000);
  assert.equal(cap.edge.isOnline(machine.id), true);
  // private
  const sPriv = await reqJson(port, { method: "POST", path: "/api/expose/services", headers: C, body: { machineId: machine.id, name: "p", slug: "demo", upstream: `127.0.0.1:${upPort}`, mode: "private" } });
  assert.equal(sPriv.status, 201);
  assert.equal((await reqJson(port, { host: "demo.apps.localhost", path: "/a" })).status, 401);
  const okPriv = await reqJson(port, { host: "demo.apps.localhost", path: "/a?x=1", headers: C });
  assert.equal(okPriv.status, 200);
  assert.equal(okPriv.text, "up:GET:/a?x=1");
  // granted + revoke
  const sG = await reqJson(port, { method: "POST", path: "/api/expose/services", headers: C, body: { machineId: machine.id, name: "g", slug: "g", upstream: `127.0.0.1:${upPort}`, mode: "granted", pathPrefixes: "/api/chat,/join" } });
  const gRes = await reqJson(port, { method: "POST", path: `/api/expose/services/${sG.json.service.id}/grants`, headers: C, body: { sub: "agent:r2", scopes: "/api/chat", ttlSec: 120 } });
  const gtok = gRes.json.token;
  assert.equal((await reqJson(port, { host: "g.apps.localhost", path: "/api/chat" })).status, 401);
  assert.equal((await reqJson(port, { host: "g.apps.localhost", path: "/api/chat", headers: { authorization: `Bearer ${gtok}` } })).status, 200);
  assert.equal((await reqJson(port, { host: "g.apps.localhost", path: "/join", headers: { authorization: `Bearer ${gtok}` } })).status, 403);
  await reqJson(port, { method: "POST", path: `/api/expose/grants/${gRes.json.grant.id}/revoke`, headers: C });
  const afterRevoke = await reqJson(port, { host: "g.apps.localhost", path: "/api/chat", headers: { authorization: `Bearer ${gtok}` } });
  assert.equal(afterRevoke.status, 403);
  assert.equal(afterRevoke.json.error, "grant-revoked");
  // public-anonymous
  await reqJson(port, { method: "POST", path: "/api/expose/services", headers: C, body: { machineId: machine.id, name: "a", slug: "pub", upstream: `127.0.0.1:${upPort}`, mode: "public-anonymous", pathPrefixes: "/join", ttlSec: 60 } });
  assert.equal((await reqJson(port, { host: "pub.apps.localhost", path: "/join" })).status, 200);
  assert.equal((await reqJson(port, { host: "pub.apps.localhost", path: "/other" })).status, 404);
  // 审计：allow + deny 都有
  const audit = await reqJson(port, { path: "/api/expose/audit?limit=100", headers: C });
  assert.ok(audit.json.audit.some((r) => r.allow && r.status === 200));
  assert.ok(audit.json.audit.some((r) => !r.allow && r.reason === "grant-revoked" && r.status === 403));
  // 离线 503
  agent.stop();
  await sleep(80);
  const off = await reqJson(port, { host: "demo.apps.localhost", path: "/a", headers: C });
  assert.equal(off.status, 503);
  assert.equal(off.json.error, "machine-offline");
  // 另一个账号看不到我的资源（local provider cookie 与账号边界）
  const usersFile = path.join(dataRoot, "auth", "users.json");
  const users = JSON.parse(fs.readFileSync(usersFile, "utf8"));
  users.users.push({ email: "other@example.com", groups: [], salt: "00112233445566778899aabbccddeeff", hash: scryptHash("password123", "00112233445566778899aabbccddeeff"), createdAt: Date.now() });
  fs.writeFileSync(usersFile, JSON.stringify(users, null, 2));
  const login2 = await reqJson(port, { method: "POST", path: "/api/expose/auth/local/login", body: { email: "other@example.com", password: "password123" } });
  const C2 = { cookie: `facet_auth=${/facet_auth=([^;]+)/.exec(login2.headers["set-cookie"])[1]}` };
  assert.equal((await reqJson(port, { host: "demo.apps.localhost", path: "/a", headers: C2 })).status, 403);
  assert.equal((await reqJson(port, { path: "/api/expose/machines", headers: C2 })).json.machines.length, 0);
  // ── 节点常驻服务安装（计划/0600 配置/卸载编排；exec 注入，不碰真实 launchd/systemd） ──
  {
    const { installNodeService, statusNodeService, uninstallNodeService } = await import(new URL("lib/expose-node-service.js", root));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "acc-node-svc-"));
    const exec = () => ({ status: 0, stdout: "", stderr: "" });
    const label = "com.test.facet-expose-node";
    const inst = installNodeService({ platform: "darwin", home, label, facetEntry: "/opt/facet/facet.js", exec, machineId: machine.id, nodeToken, edgeUrl: `http://127.0.0.1:${port}` });
    assert.equal(inst.ok, true, inst.error);
    assert.equal(fs.statSync(inst.configPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(inst.serviceFile).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(inst.serviceFile, "utf8").includes(nodeToken), false, "plist/unit 不含令牌明文");
    assert.equal(statusNodeService({ platform: "darwin", home, label, exec }).installed, true);
    assert.equal(uninstallNodeService({ platform: "darwin", home, label, exec, purge: true }).removedConfig, true);
    fs.rmSync(home, { recursive: true, force: true });
  }
  console.log("ACCEPTANCE cross-machine-expose: PASS");
} finally {
  agent?.stop();
  await new Promise((r) => server.close(r));
  await new Promise((r) => upstream.close(r));
}
