// expose-edge — 对外入口的数据面（按 Host 路由 + 出站 node-agent 隧道 + 逐次审计）。
//
// 硬约束（设计契约）：
// - 不是开放代理：只转发目录里登记过的 service（host → slug → service；upstream 回源
//   地址由目录给，请求方不能指定 host/CONNECT）。
// - 授权前不读 body（避免未授权的大包攻击）；默认拒绝；撤销每次现判。
// - 边缘只做字节转发与裁决：不解析业务协议（WS 透传除外）。
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { decideExposeAccess, createRateLimiter } from "./expose-authorize.js";
import { verifyExposeGrant, extractGrantToken } from "./expose-grants.js";
import { machineFromRequest, parseHubDirectUrl, parseHubWebUrl } from "./expose-ability-projection.js";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Host 头 → slug（域名后缀匹配）。不是对外域名返回 null（交给 FACET 自己的路由）；
 * 恰好等于裸域名返回 ""（没有服务）。
 */
export function parseHostSlug(hostHeader, domain) {
  const host = String(hostHeader ?? "").trim().toLowerCase().split(":")[0].replace(/\.$/, "");
  const d = String(domain ?? "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  if (!host || !d) return null;
  if (host === d) return "";
  const suffix = `.${d}`;
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  if (!slug || slug.includes(".")) return null;
  return slug;
}

export function clientIp(req) {
  const fwd = String(req?.headers?.["x-forwarded-for"] ?? "").split(",")[0].trim();
  if (fwd) return fwd;
  return String(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? "");
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        reject(Object.assign(new Error("body-too-large"), { code: "body-too-large" }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!settled) resolve(Buffer.concat(chunks));
    });
    req.on("error", (e) => {
      if (!settled) reject(e);
    });
  });
}

function requestHeadersForUpstream(req, hostHeader, { stripCallerCredentials = false } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(req.headers || {})) {
    const key = k.toLowerCase();
    if (HOP_BY_HOP.has(key) || key === "content-length" || key.startsWith("x-expose-")) continue;
    // 机器凭据（exn_… + x-expose-machine）只给边缘裁决用，不透传给上游服务。
    if (stripCallerCredentials && key === "authorization") continue;
    if (v !== undefined) out[key] = v;
  }
  const upstreamHost = hostHeader;
  out.host = upstreamHost;
  out["x-forwarded-host"] = String(req.headers?.host ?? "");
  out["x-forwarded-proto"] = String(req.headers?.["x-forwarded-proto"] ?? (req.socket?.encrypted ? "https" : "http"));
  const priorFwd = String(req.headers?.["x-forwarded-for"] ?? "").trim();
  out["x-forwarded-for"] = priorFwd ? `${priorFwd}, ${clientIp(req)}` : clientIp(req);
  return out;
}

export function createExposeEdge({
  store,
  signingKey,
  authProvider,
  publicDomain = "apps.localhost",
  now = () => Date.now(),
  log = console,
  maxBodyBytes = 2 * 1024 * 1024,
  requestTimeoutMs = 30_000,
  rateLimitPerMin = 120,
} = {}) {
  if (!store) throw new Error("expose edge 需要 store");
  const agents = new Map(); // machineId -> ws
  const pending = new Map(); // id -> {resolve, reject, timer, machineId}
  const rateLimiter = createRateLimiter({ limit: rateLimitPerMin, windowMs: 60_000, now });

  function attachAgent(machineId, ws) {
    const prev = agents.get(machineId);
    agents.set(machineId, ws);
    if (prev && prev !== ws) {
      try {
        prev.close(4001, "replaced");
      } catch {
        /* ignore */
      }
    }
    store.heartbeatMachine(machineId);
    ws.on("message", (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "http-response") {
        const p = pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          pending.delete(msg.id);
          p.resolve(msg);
        }
      } else if (msg.type === "hello") {
        store.heartbeatMachine(machineId, { agentVersion: msg.agentVersion });
      } else if (msg.type === "heartbeat" || msg.type === "ping") {
        store.heartbeatMachine(machineId, msg.health ? { health: msg.health } : {});
        if (msg.type === "ping") {
          try {
            ws.send(JSON.stringify({ type: "pong" }));
          } catch {
            /* ignore */
          }
        }
      }
    });
    const onGone = () => {
      if (agents.get(machineId) === ws) agents.delete(machineId);
      for (const [id, p] of pending) {
        if (p.machineId === machineId) {
          clearTimeout(p.timer);
          pending.delete(id);
          p.reject(Object.assign(new Error("machine-disconnected"), { code: "machine-offline" }));
        }
      }
    };
    ws.on("close", onGone);
    ws.on("error", onGone);
  }

  function isOnline(machineId) {
    const ws = agents.get(machineId);
    return Boolean(ws && ws.readyState === 1);
  }

  // 令牌轮换后立刻踢掉用旧密钥建立的 agent 连接（否则旧连接会继续代理请求）。
  // ws.close 后 onGone 会清理 agents/pending；节点若仍持旧密钥重连会在 /agent 握手 401。
  function disconnectMachine(machineId, { code = 4003, reason = "token-rotated" } = {}) {
    const ws = agents.get(machineId);
    if (!ws) return false;
    agents.delete(machineId);
    try {
      ws.close(code, reason);
    } catch {
      /* ignore */
    }
    return true;
  }

  function forwardToAgent(machineId, payload) {
    const ws = agents.get(machineId);
    if (!ws || ws.readyState !== 1) {
      return Promise.reject(Object.assign(new Error("machine-offline"), { code: "machine-offline" }));
    }
    const id = `r_${crypto.randomBytes(8).toString("hex")}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error("agent-timeout"), { code: "agent-timeout" }));
      }, requestTimeoutMs);
      pending.set(id, { resolve, reject, timer, machineId });
      try {
        ws.send(JSON.stringify({ type: "http-request", id, ...payload }), (err) => {
          if (err) {
            clearTimeout(timer);
            pending.delete(id);
            reject(Object.assign(new Error("agent-send-failed"), { code: "machine-offline" }));
          }
        });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(Object.assign(new Error("agent-send-failed"), { code: "machine-offline" }));
      }
    });
  }

  function middleware() {
    return async function exposeEdgeMiddleware(req, res, next) {
      const hostSlug = parseHostSlug(req.headers?.host, publicDomain);
      // 枢纽直连两条通道（都不依赖 <slug>.<domain> 的泛域名解析/TLS）：
      // - 机器调用面 <hub>/api/expose/x/<slug><原路径>：只认同账号节点凭据、只放能力服务；
      // - 人类访问面 <hub>/api/expose/b/<slug><原路径>：走正常 private/granted/public-anonymous
      //   裁决（cookie 登录 / ?grant= 短链 / 匿名限流），别的机器浏览器可直接打开看板。
      const hubMachine = parseHubDirectUrl(req.url);
      const hubWeb = hubMachine ? null : parseHubWebUrl(req.url);
      const hubDirect = hubMachine || hubWeb;
      if (hostSlug === null && !hubDirect) return next ? next() : undefined;
      const slug = hubDirect ? hubDirect.slug : hostSlug;
      const started = now();
      const rawUrl = hubDirect ? hubDirect.restUrl : String(req.url || "/");
      const qi = rawUrl.indexOf("?");
      const pathname = qi >= 0 ? rawUrl.slice(0, qi) : rawUrl;
      const ip = clientIp(req);
      let service = null;
      let subject = null;

      const audit = (decision, extra = {}) => {
        store.appendAudit({
          via: hubMachine ? "hub-direct" : hubWeb ? "hub-direct-web" : "host",
          slug: slug || null,
          serviceId: service?.id ?? null,
          machineId: service?.machineId ?? null,
          mode: service?.mode ?? null,
          method: req.method,
          path: pathname,
          subject: extra.subject ?? subject ?? decision?.subject ?? null,
          ip,
          allow: Boolean(decision?.allow),
          status: extra.status ?? decision?.status ?? null,
          reason: extra.reason ?? decision?.reason ?? null,
          durationMs: Math.max(0, now() - started),
          requestId: extra.requestId ?? null,
        });
      };
      const replyJson = (status, body, extraHeaders = {}) => {
        const text = JSON.stringify(body);
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders });
        res.end(text);
      };

      if (!slug) {
        const d = { allow: false, status: 404, reason: "service-not-found" };
        replyJson(404, { error: "service-not-found" });
        audit(d, { status: 404 });
        return;
      }
      service = store.findServiceBySlug(slug);
      if (!service) {
        const d = { allow: false, status: 404, reason: "service-not-found" };
        replyJson(404, { error: "service-not-found" });
        audit(d, { status: 404 });
        return;
      }

      // 授权前解析身份/授权（不读 body）
      // 能力端点：先认节点凭据（同账号机器；凭据无效时明确报 machine-credential-invalid）。
      let machineCaller = null;
      if (hubMachine) {
        if (!service.ability) {
          const d = { allow: false, status: 404, reason: "service-not-found" };
          replyJson(404, { error: "service-not-found" });
          audit(d, { status: 404 });
          return;
        }
        const m = machineFromRequest(store, req.headers);
        if (!m.ok) {
          const status = 401;
          replyJson(status, { error: m.reason }, { "www-authenticate": 'Bearer realm="expose-machine"' });
          audit({ allow: false, status, reason: m.reason }, { status });
          return;
        }
        machineCaller = { attempted: true, machine: m.machine };
      } else if (!hubWeb && service.ability) {
        const m = machineFromRequest(store, req.headers);
        machineCaller = m.ok ? { attempted: true, machine: m.machine } : { attempted: m.attempted, error: m.reason };
      }
      let user = null;
      if (service.mode === "private" && !machineCaller?.machine) {
        try {
          user = await authProvider.whoami(req);
        } catch (e) {
          log?.warn?.(`[expose] whoami 失败: ${e?.message || e}`);
          user = null;
        }
        subject = user?.email ?? null;
      }
      let grant = null;
      if (service.mode === "granted" && !machineCaller?.machine) {
        const token = extractGrantToken(req);
        if (token) {
          const v = verifyExposeGrant(token, signingKey.publicKey, { nowMs: now() });
          if (v.ok) {
            grant = { payload: v.payload, record: store.getGrant(v.payload.jti) };
            subject = v.payload.sub ?? null;
          } else {
            grant = { error: v.error };
          }
        }
      }
      let rate = null;
      if (service.mode === "public-anonymous" && !machineCaller?.machine) {
        rate = rateLimiter.check(`${service.slug}|${ip}`);
      }

      const decision = decideExposeAccess({ service, now: now(), user, grant, pathname, rate, machineCaller });
      if (!decision.allow) {
        const headers = {};
        if (decision.status === 429) headers["retry-after"] = String(rate?.retryAfterSec || 60);
        if (decision.status === 401 && service.mode === "private") headers["www-authenticate"] = 'Facet realm="expose"';
        // 浏览器直接打开私有看板（人类直连面）：带去登录页，登录后回到原地址。
        if (decision.status === 401 && service.mode === "private" && hubWeb && String(req.headers?.accept ?? "").includes("text/html")) {
          headers.location = `/api/expose/auth/login?next=${encodeURIComponent(String(req.url || "/"))}`;
          res.writeHead(302, { "cache-control": "no-store", ...headers });
          res.end();
          audit(decision, { status: 302, reason: "login-redirect" });
          return;
        }
        replyJson(decision.status, { error: decision.reason }, headers);
        audit(decision, { status: decision.status });
        return;
      }
      subject = decision.subject ?? subject;

      if (!isOnline(service.machineId)) {
        const d = { allow: false, status: 503, reason: "machine-offline", subject };
        replyJson(503, { error: "machine-offline" }, { "retry-after": "5" });
        audit(d, { status: 503, subject });
        return;
      }

      let body = Buffer.alloc(0);
      if (req.method !== "GET" && req.method !== "HEAD") {
        try {
          body = await readBody(req, maxBodyBytes);
        } catch (e) {
          const tooLarge = e?.code === "body-too-large";
          const status = tooLarge ? 413 : 400;
          const reason = tooLarge ? "body-too-large" : "bad-request-body";
          replyJson(status, { error: reason });
          audit({ allow: true, status, reason, subject }, { status, reason, subject });
          return;
        }
      }

      let msg;
      try {
        msg = await forwardToAgent(service.machineId, {
          upstream: service.upstream,
          method: req.method,
          url: rawUrl,
          headers: requestHeadersForUpstream(req, service.upstream, { stripCallerCredentials: Boolean(machineCaller?.machine) }),
          body: body.length ? body.toString("base64") : "",
        });
      } catch (e) {
        const off = e?.code === "machine-offline";
        const timeout = e?.code === "agent-timeout";
        const status = off ? 503 : timeout ? 504 : 502;
        const reason = off ? "machine-offline" : timeout ? "agent-timeout" : "edge-forward-failed";
        replyJson(status, { error: reason }, off ? { "retry-after": "5" } : {});
        audit({ allow: true, status, reason, subject }, { status, reason, subject });
        return;
      }

      const outBody = msg.body ? Buffer.from(String(msg.body), "base64") : Buffer.alloc(0);
      const headers = {};
      const inHeaders = msg.headers && typeof msg.headers === "object" ? msg.headers : {};
      for (const [k, v] of Object.entries(inHeaders)) {
        const key = String(k).toLowerCase();
        if (HOP_BY_HOP.has(key) || key === "content-length" || key.startsWith("x-expose-")) continue;
        if (v !== undefined) headers[key] = v;
      }
      const status = Number.isInteger(msg.status) && msg.status >= 100 && msg.status <= 599 ? msg.status : 502;
      headers["content-length"] = String(outBody.length);
      headers["x-expose-service"] = service.slug;
      res.writeHead(status, headers);
      res.end(req.method === "HEAD" ? undefined : outBody);
      audit({ allow: true, status, reason: "proxied", subject }, { status, reason: "proxied", subject, requestId: msg.id ?? null });
    };
  }

  return {
    middleware,
    attachAgent,
    isOnline,
    disconnectMachine,
    forwardToAgent,
    rateLimiter,
    get onlineMachines() {
      return [...agents.entries()].filter(([, ws]) => ws.readyState === 1).map(([id]) => id);
    },
    get pendingCount() {
      return pending.size;
    },
  };
}

/**
 * 把 `/agent` 的 WebSocket upgrade 接进已有 http.Server（node agent 出站连接）。
 * 非 `/agent` 路径不在此销毁 socket：交给同一 server 上其它 upgrade 监听器（如 chat 代理）
 * 处理；但 `/agent` 会先在这里完成自己的认证握手。
 */
export function attachExposeUpgrade(server, { edge, store, path = "/agent" }) {
  const wss = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 32 * 1024 * 1024 });
  function onUpgrade(req, socket, head) {
    const pathname = String(req.url || "").split("?")[0];
    if (pathname !== path) {
      // "/" 是 chat 代理的端点：只有本 server 上还挂着其它 upgrade 监听器（chat relay
      // 已启用）时才把它交出去；没有别人接管就自己销毁，不能让 socket 悬着。
      if (pathname === "/" && server.listenerCount("upgrade") > 1) return;
      socket.destroy();
      return;
    }
    const machineId = String(req.headers["x-expose-machine"] ?? "").trim();
    const authz = String(req.headers.authorization ?? "");
    const token = authz.toLowerCase().startsWith("bearer ") ? authz.slice(7).trim() : "";
    if (!machineId || !token || !store.verifyNodeCredential(machineId, token)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    // 标记已被本模块接管：同一 server 上其它 upgrade 监听器（chat 代理）见到非 "/"
    // 路径时不得再销毁 socket。
    socket.__facetExposeHandled = true;
    wss.handleUpgrade(req, socket, head, (ws) => {
      edge.attachAgent(machineId, ws);
    });
  }
  server.on("upgrade", onUpgrade);
  return { wss, onUpgrade };
}
