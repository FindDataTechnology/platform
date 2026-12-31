// Acceptance for cross-machine-expose：跨机对外入口（目录 + 可插拔鉴权 + 边缘 + 节点代理）。
//
// 真机纵切见 docs/verification/cross-machine-expose.md（本机 FACET 3231 实例 + 真实 CLI +
// 真实 node agent 进程 + 真 HTTP upstream）。本脚本用真 loopback（Express 控制面 + 边缘 +
// 节点代理出站 WS + 一段真 HTTP upstream）把整条链路钉在同一进程内可复跑：
//   1. 可插拔鉴权 provider 配置与身份头边界；
//   2. 目录对象校验与节点密钥 hash；
//   3. 三模式授权裁决（默认拒绝/路径前缀/撤销/TTL/限流）；
//   4. 纵切：登记机器 → 节点上线 → private/granted/public 全通 → revoke 即时 → 离线 503 → 审计；
//   5. 能力端点目录投影：service --ability → GET /api/expose/ability-endpoints（机器凭据）→
//      `facet expose endpoints sync` 落 ability-endpoints/1（0600）→ 节点凭据经边缘调能力端点（200）
//      → 取消 ability/移除机器即拒 → 跨账号机器 403；
//   6. 枢纽直连人类访问面：grant hubGrantUrl → /api/expose/b/g/api/chat?grant= 200 / 越界 403 / 撤销即拒；
//      private 无 cookie HTML 302 登录页、API 401、带 cookie 200；public 直连 200/404；审计 via=hub-direct-web。
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import express from "express";
const execFileP = promisify(execFile);

const root = new URL("../../../../../", import.meta.url);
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

let lastUpstreamHeaders = null;
const upstream = http.createServer((req, res) => {
  lastUpstreamHeaders = { ...req.headers };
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
  // ── 5. 能力端点目录投影（ability-endpoints/1） ──
  {
    const reg2 = await reqJson(port, { method: "POST", path: "/api/expose/machines", headers: C, body: { name: "win-laptop" } });
    assert.equal(reg2.status, 201);
    const callerMachine = reg2.json.machine;
    const callerToken = reg2.json.nodeToken;
    const sAb = await reqJson(port, {
      method: "POST",
      path: "/api/expose/services",
      headers: C,
      body: { machineId: machine.id, name: "永忆", slug: "fd-memory", upstream: `127.0.0.1:${upPort}`, mode: "private", pathPrefixes: "/mcp/fd-memory", ability: "fd-memory" },
    });
    assert.equal(sAb.status, 201);
    assert.equal(sAb.json.service.ability, "fd-memory");
    assert.equal(sAb.json.service.abilityEndpoint, "http://fd-memory.apps.localhost/mcp/fd-memory");
    // 无凭据 / 错令牌 → 401
    assert.equal((await reqJson(port, { path: "/api/expose/ability-endpoints" })).status, 401);
    assert.equal((await reqJson(port, { path: "/api/expose/ability-endpoints", headers: { "x-expose-machine": callerMachine.id, authorization: "Bearer exn_wrong" } })).status, 401);
    // 正确节点凭据 → 投影（只有 url，无令牌）
    const M = { "x-expose-machine": callerMachine.id, authorization: `Bearer ${callerToken}` };
    const projRes = await reqJson(port, { path: "/api/expose/ability-endpoints", headers: M });
    assert.equal(projRes.status, 200);
    assert.equal(projRes.json.schema, "ability-endpoints/1");
    assert.equal(projRes.json.endpoints["fd-memory"].url, `http://127.0.0.1:${port}/api/expose/x/fd-memory/mcp/fd-memory`);
    assert.equal(projRes.json.endpoints["fd-memory"].publicUrl, "http://fd-memory.apps.localhost/mcp/fd-memory");
    assert.equal(projRes.text.includes(callerToken), false, "投影响应不含节点令牌");
    // 节点凭据经边缘（Host 泛域名口径）调能力端点 → 200；上游看不到调用者凭据（exn_ 不外泄）
    lastUpstreamHeaders = null;
    const callAb = await reqJson(port, { host: "fd-memory.apps.localhost", path: "/mcp/fd-memory", headers: M });
    assert.equal(callAb.status, 200);
    assert.equal(callAb.text, "up:GET:/mcp/fd-memory");
    assert.equal(lastUpstreamHeaders.authorization, undefined, "机器凭据不透传给上游");
    assert.equal(lastUpstreamHeaders["x-expose-machine"], undefined);
    // 枢纽直连（不依赖泛域名 DNS/TLS）：<hub>/api/expose/x/<slug><path>，同样只认同账号节点凭据
    assert.equal((await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory" })).status, 401, "枢纽直连无凭据 401");
    assert.equal((await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory", headers: { "x-expose-machine": callerMachine.id, authorization: "Bearer exn_wrong" } })).status, 401);
    lastUpstreamHeaders = null;
    const hubCall = await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory?x=1", headers: M });
    assert.equal(hubCall.status, 200);
    assert.equal(hubCall.text, "up:GET:/mcp/fd-memory?x=1", "直连转发保持原路径与查询串");
    assert.equal(lastUpstreamHeaders.authorization, undefined, "枢纽直连也不把机器凭据透传给上游");
    assert.equal(lastUpstreamHeaders["x-expose-machine"], undefined);
    assert.equal((await reqJson(port, { path: "/api/expose/x/fd-memory/other", headers: M })).status, 404, "直连越界 404");
    assert.equal((await reqJson(port, { path: "/api/expose/x/demo/a", headers: M })).status, 404, "直连不放非能力服务");
    // 越界路径 404；普通服务（无 ability）带机器凭据仍走 private → 401 login-required
    assert.equal((await reqJson(port, { host: "fd-memory.apps.localhost", path: "/other", headers: M })).status, 404);
    assert.equal((await reqJson(port, { host: "demo.apps.localhost", path: "/a", headers: M })).status, 401);
    // 审计 subject 是 machine:<name>，并记录通道
    const auditAb = await reqJson(port, { path: "/api/expose/audit?limit=200", headers: C });
    assert.ok(auditAb.json.audit.some((r) => r.allow && r.slug === "fd-memory" && r.subject === "machine:win-laptop"));
    assert.ok(auditAb.json.audit.some((r) => r.allow && r.via === "hub-direct" && r.slug === "fd-memory"));
    // 真实 CLI：`facet expose endpoints sync --config … --out …` 落 ability-endpoints/1（0600，含调用头）
    const tmpNode = fs.mkdtempSync(path.join(os.tmpdir(), "acc-ep-node-"));
    const cfgPath = path.join(tmpNode, "node.json");
    fs.writeFileSync(cfgPath, JSON.stringify({ machineId: callerMachine.id, nodeToken: callerToken, edgeUrl: hub }), { mode: 0o600 });
    const outFile = path.join(tmpNode, "ability-endpoints.json");
    const { stdout: cliOut } = await execFileP(process.execPath, ["facet/cli/facet.js", "expose", "endpoints", "sync", "--config", cfgPath, "--out", outFile, "--hub", hub, "--json"], {
      cwd: new URL("../../../../../", import.meta.url).pathname,
      encoding: "utf8",
    });
    assert.equal(cliOut.includes(callerToken), false, "CLI 输出不回显令牌");
    const written = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(written.schema, "ability-endpoints/1");
    assert.equal(written.projection.source, "facet-expose");
    assert.equal(written.endpoints["fd-memory"].url, `http://127.0.0.1:${port}/api/expose/x/fd-memory/mcp/fd-memory`);
    assert.equal(written.endpoints["fd-memory"].headers.Authorization, `Bearer ${callerToken}`);
    assert.equal(written.endpoints["fd-memory"].headers["x-expose-machine"], callerMachine.id);
    assert.equal(fs.statSync(outFile).mode & 0o777, 0o600);
    fs.rmSync(tmpNode, { recursive: true, force: true });
    // 取消 ability 标记 → 机器凭据立刻失效（回落 private → 401 login-required）
    await reqJson(port, { method: "PATCH", path: `/api/expose/services/${sAb.json.service.id}`, headers: C, body: { ability: "none" } });
    assert.equal((await reqJson(port, { host: "fd-memory.apps.localhost", path: "/mcp/fd-memory", headers: M })).status, 401);
    assert.equal((await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory", headers: M })).status, 404, "取消 ability 后直连也不可达");
    // 重新标记 → 恢复 200；移除调用机器后其凭据立刻 401
    await reqJson(port, { method: "PATCH", path: `/api/expose/services/${sAb.json.service.id}`, headers: C, body: { ability: "fd-memory" } });
    assert.equal((await reqJson(port, { host: "fd-memory.apps.localhost", path: "/mcp/fd-memory", headers: M })).status, 200);
    assert.equal((await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory", headers: M })).status, 200);
    await reqJson(port, { method: "DELETE", path: `/api/expose/machines/${callerMachine.id}`, headers: C });
    assert.equal((await reqJson(port, { host: "fd-memory.apps.localhost", path: "/mcp/fd-memory", headers: M })).status, 401);
    assert.equal((await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory", headers: M })).status, 401);
  }
  // ── 6. 枢纽直连的人类访问面（/api/expose/b/<slug><rest>，别的机器浏览器可开看板） ──
  {
    const remote = { host: "chengs-mac:3155" }; // 非回环 Host：local provider 才会按匿名处理（回环隐式 owner）
    // grant add 带 hubBaseUrl → 返回 hubGrantUrl（枢纽直连短链）
    const g2 = await reqJson(port, { method: "POST", path: `/api/expose/services/${sG.json.service.id}/grants`, headers: C, body: { sub: "browser:guest", scopes: "/api/chat", ttlSec: 120, hubBaseUrl: "http://100.64.0.2:3155" } });
    assert.equal(g2.status, 201);
    const gt2 = g2.json.token;
    assert.equal(g2.json.hubGrantUrl, `http://100.64.0.2:3155/api/expose/b/g/api/chat?grant=${gt2}`);
    // granted：?grant= 经枢纽直连面访问 → 200；越界 403；无 grant 401
    const gw = await reqJson(port, { ...remote, path: `/api/expose/b/g/api/chat?grant=${gt2}` });
    assert.equal(gw.status, 200);
    assert.ok(gw.text.startsWith("up:GET:/api/chat"), `upstream got ${gw.text}`);
    assert.equal((await reqJson(port, { ...remote, path: `/api/expose/b/g/join?grant=${gt2}` })).status, 403);
    assert.equal((await reqJson(port, { ...remote, path: "/api/expose/b/g/api/chat" })).status, 401);
    // 撤销后立即 403 grant-revoked
    await reqJson(port, { method: "POST", path: `/api/expose/grants/${g2.json.grant.id}/revoke`, headers: C });
    const gwRev = await reqJson(port, { ...remote, path: `/api/expose/b/g/api/chat?grant=${gt2}` });
    assert.equal(gwRev.status, 403);
    assert.equal(gwRev.json.error, "grant-revoked");
    // private：无 cookie 的浏览器（Accept: text/html）→ 302 到登录页；API 调用仍 401；带 cookie 200
    const redir = await reqJson(port, { ...remote, path: "/api/expose/b/demo/a?x=1", headers: { accept: "text/html,application/xhtml+xml" } });
    assert.equal(redir.status, 302);
    assert.ok(String(redir.headers.location || "").startsWith("/api/expose/auth/login?next="));
    assert.ok(decodeURIComponent(redir.headers.location).includes("/api/expose/b/demo/a?x=1"));
    assert.equal((await reqJson(port, { ...remote, path: "/api/expose/b/demo/a?x=1" })).status, 401);
    const pw = await reqJson(port, { ...remote, path: "/api/expose/b/demo/a?x=1", headers: C });
    assert.equal(pw.status, 200);
    assert.equal(pw.text, "up:GET:/a?x=1", "枢纽直连人类面保留原路径与查询串");
    // 登录页 HTML：200，含表单与安全化的 next；非法 next 回落到 /
    const lp = await reqJson(port, { ...remote, path: "/api/expose/auth/login?next=%2Fapi%2Fexpose%2Fb%2Fdemo%2Fa" });
    assert.equal(lp.status, 200);
    assert.ok(String(lp.headers["content-type"]).includes("text/html"));
    assert.ok(lp.text.includes("FACET 对外入口登录") && lp.text.includes('id="password"'));
    assert.ok(lp.text.includes('"/api/expose/b/demo/a"'));
    const evil = await reqJson(port, { ...remote, path: "/api/expose/auth/login?next=%2F%2Fevil.example%2Fx" });
    assert.equal(evil.status, 200);
    assert.equal(evil.text.includes("evil.example"), false, "next 只允许站内绝对路径");
    // public-anonymous 经直连面同样 200，越界 404
    assert.equal((await reqJson(port, { ...remote, path: "/api/expose/b/pub/join" })).status, 200);
    assert.equal((await reqJson(port, { ...remote, path: "/api/expose/b/pub/other" })).status, 404);
    // 审计记录 via=hub-direct-web
    const auditWeb = await reqJson(port, { path: "/api/expose/audit?limit=300", headers: C });
    assert.ok(auditWeb.json.audit.some((r) => r.via === "hub-direct-web" && r.slug === "demo" && r.allow && r.status === 200));
    assert.ok(auditWeb.json.audit.some((r) => r.via === "hub-direct-web" && r.slug === "g" && r.reason === "grant-revoked"));
  }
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
  // 另一个账号的机器：投影为空；带自己节点凭据调我的能力端点 → 403 machine-not-owner
  {
    const regOther = await reqJson(port, { method: "POST", path: "/api/expose/machines", headers: C2, body: { name: "other-laptop" } });
    const MOther = { "x-expose-machine": regOther.json.machine.id, authorization: `Bearer ${regOther.json.nodeToken}` };
    const otherProj = await reqJson(port, { path: "/api/expose/ability-endpoints", headers: MOther });
    assert.equal(otherProj.status, 200);
    assert.deepEqual(otherProj.json.endpoints, {});
    const cross = await reqJson(port, { host: "fd-memory.apps.localhost", path: "/mcp/fd-memory", headers: MOther });
    assert.equal(cross.status, 403);
    assert.equal(cross.json.error, "machine-not-owner");
    const crossHub = await reqJson(port, { path: "/api/expose/x/fd-memory/mcp/fd-memory", headers: MOther });
    assert.equal(crossHub.status, 403, "直连跨账号 403");
    assert.equal(crossHub.json.error, "machine-not-owner");
  }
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
