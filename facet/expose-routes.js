// expose-routes — 对外入口的管理 API（`/api/expose/*`）与鉴权入口（`/api/expose/auth/*`）。
//
// 所有管理接口都以「登录身份」为账号边界（whoami 的 email）：机器、服务、grant、
// 审计都按账号隔离。没有任何共享口令能绕过这个账号边界——机器接入用一次性节点
// 密钥（注册时返回一次），任务授权用控制面签的短时 grant。
import crypto from "node:crypto";
import { signExposeGrant } from "../lib/expose-grants.js";
import { createPkcePair } from "../lib/auth-provider.js";
import { HUB_WEB_PREFIX, abilityEndpointUrl, machineFromRequest, normalizeHubBaseUrl, projectAbilityEndpoints } from "../lib/expose-ability-projection.js";

const json = (res, status, body) => {
  res.status(status).json(body);
};
const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((e) => {
    if (!res.headersSent) json(res, 500, { ok: false, error: e?.message || "internal error" });
  });
};

export function registerExposeRoutes(app, capability) {
  const { store, auth, edge, signingKey, publicDomain, publicScheme, hubBaseUrl: configuredHubBaseUrl } = capability;
  const oidcTx = new Map(); // state -> {verifier, nonce, redirectUri, expiresAt}

  // 节点拉投影时用的枢纽基址：优先显式配置，否则取这次请求实际到达的地址（x-forwarded-proto/host）。
  const hubBaseUrlForRequest = (req) => {
    if (configuredHubBaseUrl) return configuredHubBaseUrl;
    const proto = String(req.headers?.["x-forwarded-proto"] ?? "").split(",")[0].trim() || (req.socket?.encrypted ? "https" : "http");
    return normalizeHubBaseUrl(`${proto}://${req.headers?.host ?? ""}`);
  };

  const serviceView = (s) => ({
    ...s,
    host: `${s.slug}.${publicDomain}`,
    url: `${publicScheme}://${s.slug}.${publicDomain}`,
    abilityEndpoint: s.ability ? abilityEndpointUrl(s, { publicScheme, publicDomain }) : null,
    online: edge.isOnline(s.machineId),
    expired: Boolean(s.expiresAt && s.expiresAt <= Date.now()),
  });
  const machineView = (m) => ({ ...m, online: edge.isOnline(m.id) });
  const requireUser = async (req, res) => {
    const user = await auth.whoami(req);
    if (!user) {
      json(res, 401, { ok: false, error: "需要登录", loginRequired: true });
      return null;
    }
    return user;
  };
  const ownedService = (id, user) => {
    const svc = store.getService(id);
    if (!svc) return { svc: null, status: 404, error: "服务不存在" };
    if (svc.account !== String(user.email).toLowerCase()) return { svc: null, status: 403, error: "服务不属于当前账号" };
    return { svc };
  };

  // ── 鉴权入口（公开） ──
  app.get("/api/expose/auth/config", (_req, res) => {
    json(res, 200, { ok: true, ...auth.describe() });
  });
  app.get(
    "/api/expose/auth/whoami",
    wrap(async (req, res) => {
      const user = await auth.whoami(req);
      json(res, 200, { ok: true, authenticated: Boolean(user), user });
    }),
  );
  // 浏览器登录页：人类直连面（/api/expose/b/<slug>…）打开私有看板未登录时跳到这里；
  // local provider 提交邮箱+口令换取 facet_auth 会话 cookie 后回到原地址。
  app.get("/api/expose/auth/login", (req, res) => {
    const rawNext = String(req.query?.next ?? "/");
    const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
    const mode = auth.config?.mode || auth.describe().mode;
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const nextJs = JSON.stringify(next).replace(/</g, "\\u003c");
    const head = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FACET 对外入口登录</title><style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f5f6f8;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}main{background:#fff;border:1px solid #e3e5e8;border-radius:12px;padding:28px 30px;width:min(360px,88vw);box-shadow:0 6px 24px rgba(0,0,0,.06)}h1{font-size:18px;margin:0 0 4px}p{color:#555;font-size:13px;margin:0 0 18px}label{display:block;font-size:13px;color:#333;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #ccd0d5;border-radius:8px;font-size:14px}button{margin-top:18px;width:100%;padding:10px;border:0;border-radius:8px;background:#111;color:#fff;font-size:14px;cursor:pointer}#err{color:#c0392b;font-size:13px;min-height:18px;margin-top:10px;white-space:pre-wrap}a{color:#111}</style></head><body><main>`;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    if (mode !== "local") {
      const hint =
        mode === "oidc"
          ? `<p><a href="/api/expose/auth/oidc/login">使用 OIDC 登录</a>，登录后重新打开此链接。</p>`
          : `<p>当前鉴权模式为 ${esc(mode)}，请通过对应入口完成登录后重新打开此链接。</p>`;
      res.end(`${head}<h1>FACET 对外入口</h1>${hint}</main></body></html>`);
      return;
    }
    res.end(
      `${head}<h1>FACET 对外入口登录</h1><p>登录后返回刚才访问的页面。</p><form id="f"><label for="email">邮箱</label><input id="email" type="email" autocomplete="username" required><label for="password">密码</label><input id="password" type="password" autocomplete="current-password" required><label for="bootstrap">首次建管理员：bootstrap 令牌（已有账号留空）</label><input id="bootstrap" type="text" autocomplete="off"><button type="submit">登录</button><div id="err"></div></form></main><script>const NEXT=${nextJs};document.getElementById("f").addEventListener("submit",async(e)=>{e.preventDefault();const err=document.getElementById("err");err.textContent="";const body={email:document.getElementById("email").value.trim(),password:document.getElementById("password").value};const bt=document.getElementById("bootstrap").value.trim();if(bt)body.bootstrapToken=bt;try{const r=await fetch("/api/expose/auth/local/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});const j=await r.json().catch(()=>({}));if(r.ok){location.href=NEXT;return}err.textContent=j.error||"登录失败"}catch(x){err.textContent="网络错误："+(x&&x.message||x)}});</script></body></html>`,
    );
  });
  app.post(
    "/api/expose/auth/local/login",
    wrap(async (req, res) => {
      const r = await auth.loginLocal(req.body || {});
      if (!r.ok) return json(res, r.status || 401, { ok: false, error: r.error });
      res.setHeader("set-cookie", r.cookie);
      json(res, 200, { ok: true, user: r.user });
    }),
  );
  app.post("/api/expose/auth/logout", (_req, res) => {
    res.setHeader("set-cookie", auth.logoutCookie());
    json(res, 200, { ok: true });
  });

  // OIDC（授权码 + PKCE）。tx 只在进程内存里活 10 分钟，一次性消费。
  app.get(
    "/api/expose/auth/oidc/login",
    wrap(async (req, res) => {
      if (auth.mode !== "oidc") return json(res, 404, { ok: false, error: "当前 auth provider 不是 oidc" });
      const redirectUri = auth.config.oidc.redirectUri || `${publicScheme}://${req.headers.host}/api/expose/auth/oidc/callback`;
      const state = crypto.randomBytes(16).toString("base64url");
      const nonce = crypto.randomBytes(16).toString("base64url");
      const { verifier, challenge } = createPkcePair();
      oidcTx.set(state, { verifier, nonce, redirectUri, expiresAt: Date.now() + 10 * 60 * 1000 });
      if (oidcTx.size > 2000) {
        for (const [k, v] of oidcTx) if (v.expiresAt <= Date.now()) oidcTx.delete(k);
      }
      const url = await auth.oidcAuthorizeUrl({ redirectUri, state, nonce, codeChallenge: challenge });
      res.redirect(302, url);
    }),
  );
  app.get(
    "/api/expose/auth/oidc/callback",
    wrap(async (req, res) => {
      if (auth.mode !== "oidc") return json(res, 404, { ok: false, error: "当前 auth provider 不是 oidc" });
      const state = String(req.query?.state ?? "");
      const code = String(req.query?.code ?? "");
      const tx = oidcTx.get(state);
      oidcTx.delete(state);
      if (!tx || tx.expiresAt <= Date.now()) return json(res, 400, { ok: false, error: "OIDC state 无效或已过期" });
      if (!code) return json(res, 400, { ok: false, error: "缺少 code" });
      const out = await auth.oidcExchangeCode({ code, redirectUri: tx.redirectUri, codeVerifier: tx.verifier });
      if (!out.ok) return json(res, 401, { ok: false, error: `OIDC 登录失败: ${out.error}` });
      const session = auth.issueSession(out.user, { via: "oidc" });
      res.setHeader("set-cookie", session.cookie);
      res.redirect(302, "/");
    }),
  );

  // ── 能力端点投影（机器凭据面，不走登录 cookie） ──
  // 执行节点（Windows / 云端 ACP work 节点）凭 x-expose-machine + Bearer <nodeToken> 拉取
  // 本账号带 ability 标记的服务 → ability-endpoints/1（只有 url，没有任何令牌）。
  app.get("/api/expose/ability-endpoints", (req, res) => {
    const m = machineFromRequest(store, req.headers);
    if (!m.ok) return json(res, 401, { ok: false, error: m.reason, machineCredentialsRequired: true });
    const proj = projectAbilityEndpoints({ store, machine: m.machine, publicScheme, publicDomain, hubBaseUrl: hubBaseUrlForRequest(req), now: Date.now() });
    json(res, 200, proj);
  });

  // ── 管理 API（需登录） ──
  app.get(
    "/api/expose/summary",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const machines = store.listMachines(user.email).map(machineView);
      const services = store.listServices(user.email).map(serviceView);
      const grants = store.listGrants({ account: user.email });
      json(res, 200, {
        ok: true,
        account: user.email,
        auth: auth.describe(),
        edge: { publicDomain, publicScheme, onlineMachines: edge.onlineMachines.length },
        machines,
        services,
        grants: {
          total: grants.length,
          active: grants.filter((g) => !g.revokedAt && g.expiresAt > Date.now()).length,
        },
        recentAudit: store.listAudit({ limit: 20 }).filter((a) => services.some((s) => s.id === a.serviceId)),
      });
    }),
  );

  app.post(
    "/api/expose/machines",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const r = store.registerMachine({ name: req.body?.name, account: user.email, agentVersion: null });
      if (!r.ok) return json(res, 400, r);
      json(res, 201, { ok: true, machine: machineView(r.machine), nodeToken: r.nodeKey, agentPath: "/agent" });
    }),
  );
  app.get(
    "/api/expose/machines",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      json(res, 200, { ok: true, machines: store.listMachines(user.email).map(machineView) });
    }),
  );
  app.delete(
    "/api/expose/machines/:id",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const m = store.getMachine(req.params.id);
      if (!m) return json(res, 404, { ok: false, error: "机器不存在" });
      if (m.account !== String(user.email).toLowerCase()) return json(res, 403, { ok: false, error: "机器不属于当前账号" });
      store.removeMachine(m.id);
      json(res, 200, { ok: true });
    }),
  );

  // 令牌轮换：生成新的一次性节点密钥（只返回一次）并立刻踢掉旧密钥建立的 agent 连接；
  // 旧密钥下一请求/下一次 /agent 握手即 401。
  app.post(
    "/api/expose/machines/:id/rotate-token",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const r = store.rotateNodeKey(req.params.id, { account: user.email });
      if (!r.ok) return json(res, r.status || 400, { ok: false, error: r.error });
      const disconnected = edge.disconnectMachine ? edge.disconnectMachine(r.machine.id) : false;
      json(res, 200, { ok: true, machine: machineView(r.machine), nodeToken: r.nodeKey, disconnected });
    }),
  );

  app.post(
    "/api/expose/services",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const r = store.createService({
        machineId: req.body?.machineId,
        account: user.email,
        name: req.body?.name,
        slug: req.body?.slug,
        upstream: req.body?.upstream,
        mode: req.body?.mode,
        pathPrefixes: req.body?.pathPrefixes,
        ttlSec: req.body?.ttlSec,
        ability: req.body?.ability,
      });
      if (!r.ok) return json(res, 400, r);
      json(res, 201, { ok: true, service: serviceView(r.service) });
    }),
  );
  app.get(
    "/api/expose/services",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      json(res, 200, { ok: true, services: store.listServices(user.email).map(serviceView) });
    }),
  );
  app.patch(
    "/api/expose/services/:id",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const body = req.body || {};
      const patch = {};
      for (const k of ["name", "slug", "upstream", "mode", "pathPrefixes", "enabled", "ttlSec", "ability"]) {
        if (body[k] !== undefined) patch[k] = body[k];
      }
      const r = store.updateService(req.params.id, patch, { account: user.email });
      if (!r.ok) return json(res, r.error === "服务不存在" ? 404 : r.error === "服务不属于当前账号" ? 403 : 400, r);
      json(res, 200, { ok: true, service: serviceView(r.service) });
    }),
  );
  app.delete(
    "/api/expose/services/:id",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      if (!store.removeService(req.params.id, { account: user.email })) return json(res, 404, { ok: false, error: "服务不存在或不属于当前账号" });
      json(res, 200, { ok: true });
    }),
  );

  app.post(
    "/api/expose/services/:id/grants",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const { svc, status, error } = ownedService(req.params.id, user);
      if (!svc) return json(res, status, { ok: false, error });
      const r = store.createGrantRecord({
        serviceId: svc.id,
        sub: req.body?.sub,
        scopes: req.body?.scopes ?? req.body?.scope,
        ttlSec: req.body?.ttlSec ?? 600,
        issuedBy: user.email,
      });
      if (!r.ok) return json(res, 400, r);
      const g = r.grant;
      const iat = Math.floor(g.createdAt / 1000);
      const exp = Math.floor(g.expiresAt / 1000);
      const token = signExposeGrant({ jti: g.id, svc: svc.id, sub: g.sub, scope: g.scope, iat, exp, iss: "facet-expose" }, signingKey.privateKey);
      const firstScope = g.scope[0] && g.scope[0] !== "/" ? g.scope[0] : "/";
      const grantUrl = `${publicScheme}://${svc.slug}.${publicDomain}${firstScope}?grant=${token}`;
      // 枢纽直连链接：别的机器（Windows/云端）不需要解析 <slug>.<domain>，浏览器/智能体直开即可。
      const hubBase = normalizeHubBaseUrl(req.body?.hubBaseUrl) || hubBaseUrlForRequest(req);
      const hubGrantUrl = hubBase ? `${hubBase}${HUB_WEB_PREFIX}/${svc.slug}${firstScope}?grant=${token}` : null;
      json(res, 201, { ok: true, grant: g, token, grantUrl, hubGrantUrl });
    }),
  );
  app.get(
    "/api/expose/grants",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const serviceId = typeof req.query?.serviceId === "string" ? req.query.serviceId : undefined;
      const grants = store.listGrants({ serviceId, account: user.email }).map((g) => ({
        ...g,
        active: !g.revokedAt && g.expiresAt > Date.now(),
      }));
      json(res, 200, { ok: true, grants });
    }),
  );
  app.post(
    "/api/expose/grants/:id/revoke",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const g = store.getGrant(req.params.id);
      if (!g) return json(res, 404, { ok: false, error: "grant 不存在" });
      const svc = store.getService(g.serviceId);
      if (!svc || svc.account !== String(user.email).toLowerCase()) return json(res, 403, { ok: false, error: "grant 不属于当前账号" });
      const revoked = store.revokeGrant(g.id);
      json(res, 200, { ok: true, grant: revoked });
    }),
  );
  app.get(
    "/api/expose/audit",
    wrap(async (req, res) => {
      const user = await requireUser(req, res);
      if (!user) return;
      const limitRaw = Number(req.query?.limit);
      const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 50;
      const owned = new Set(store.listServices(user.email).map((s) => s.id));
      const serviceId = typeof req.query?.serviceId === "string" ? req.query.serviceId : undefined;
      const rows = store.listAudit({ limit: 500, serviceId }).filter((r) => owned.has(r.serviceId));
      json(res, 200, { ok: true, audit: rows.slice(-limit) });
    }),
  );
}
