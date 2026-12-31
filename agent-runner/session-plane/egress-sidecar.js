// ── 沙箱内的凭证注入出口（egress sidecar） ─────────────────────────────────
//
// 目标不变式：**模型凭证不进沙箱**。会话容器里跑的是 agent 代码（别人写的、未来
// 自己写的都算），它拿到的只能是「一个指向本机代理的 base URL + 一个假 key」。
// 真 key 只在代理进程里，而代理是同一个 Pod 的另一个容器、跑另一个 uid。
//
// 为什么不是「平台级出口代理统一注入」：平台出口代理（services/sandbox-egress，
// 在本仓之外）走 CONNECT 隧道时**看不到 TLS 内容，没法注入**；走明文 absolute-form
// 又能被沙箱自己改 Host 头，语义上不安全。这里选择让会话容器只跟 127.0.0.1 说话：
// 代理**终结**这一跳、用 https 重新向真上游发起、把凭证补上。于是：
//   - 会话容器 env 里没有 key，文件系统里也没有（它读不到另一个 uid 的 /proc/PID/environ）
//   - 会话容器的出网只剩 loopback（NetworkPolicy 仍只放 egress-proxy，双保险）
//   - 注入只发生在**按前缀路由**的请求上，未知前缀 404，绝不「兜底转发」
//
// 与 exec-harness 的关系：exec-harness 起的是模型 CLI；CLI 读 env 里的
// ANTHROPIC_BASE_URL / OPENAI_BASE_URL 指向本代理，读到的 key 是假的。代理把
// 假 key 摘掉、换成真凭证再出网。CLI 因此**不需要改造**就能在沙箱里工作。

import { createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { URL } from "node:url";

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
  "host",
  "content-length",
]);

// 客户端**永远**不该自己带这些头：带了就必须被摘掉（并计数），不能和注入值混在一起。
// x-facet-grant（会话授信）也属凭证类：绝不透传给上游，上游只该看到网关注入的模型凭证。
const CREDENTIAL_HEADERS = ["x-facet-grant", "authorization", "x-api-key", "api-key", "cookie", "proxy-authorization"];

export const SIDECAR_CODES = {
  ROUTE_NOT_FOUND: "ROUTE_NOT_FOUND",
  METHOD_NOT_ALLOWED: "METHOD_NOT_ALLOWED",
  BODY_TOO_LARGE: "BODY_TOO_LARGE",
  UPSTREAM_TIMEOUT: "UPSTREAM_TIMEOUT",
  UPSTREAM_ERROR: "UPSTREAM_ERROR",
  BAD_ROUTE: "BAD_ROUTE",
  ENV_MISSING: "ENV_MISSING",
  GRANT_REQUIRED: "GRANT_REQUIRED",
  GRANT_INVALID: "GRANT_INVALID",
};

// ── 会话授信（grant）：网关凭什么相信这个请求来自某个真会话 ─────────────────
//
// 占位 key 早期是「写死的字符串」，等于谁都能用网关。现在换成**调度层签发、网关验签**的
// 轻量凭证：`facetg1.<b64url {sid, exp}>.<hmac>`。它是**能力令牌**（只代表「可以打这个
// 网关，且是会话 X」），不是模型凭证 —— 真模型 key 永远只在网关 env 里。
// 网关无状态：只要有签名密钥就能验，不需要回查注册表。

export const GRANT_VERSION = "facetg1";

export function mintGrant({ sessionId, key, ttlMs = 24 * 3600 * 1000, now = () => Date.now() }) {
  if (!sessionId) throw new Error("mintGrant 需要 sessionId");
  if (!key) throw new Error("mintGrant 需要签名 key");
  const payload = Buffer.from(JSON.stringify({ sid: String(sessionId), exp: Math.floor((now() + ttlMs) / 1000) })).toString("base64url");
  const sig = createHmac("sha256", key).update(`${GRANT_VERSION}.${payload}`).digest("base64url");
  return `${GRANT_VERSION}.${payload}.${sig}`;
}

export function verifyGrant(token, { key, now = () => Date.now(), sessionId = null } = {}) {
  if (!key) return { ok: false, reason: "NO_KEY" };
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3 || parts[0] !== GRANT_VERSION) return { ok: false, reason: "MALFORMED" };
  const expected = createHmac("sha256", key).update(`${GRANT_VERSION}.${parts[1]}`).digest("base64url");
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "BAD_SIG" };
  let doc;
  try {
    doc = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (!doc || typeof doc.sid !== "string" || !Number.isFinite(doc.exp)) return { ok: false, reason: "MALFORMED" };
  if (doc.exp * 1000 <= now()) return { ok: false, reason: "EXPIRED" };
  if (sessionId && doc.sid !== String(sessionId)) return { ok: false, reason: "WRONG_SESSION" };
  return { ok: true, sid: doc.sid, exp: doc.exp };
}

// 客户端怎么出示会话授信：真 harness 的 SDK 通常会把自己「以为的 API key」（占位值）塞进
// authorization / x-api-key —— 那是**模型凭证的位置**，不是授信的位置。所以授信单独走
// `x-facet-grant` 头最干净；同时为兼容不改头的客户端，若 authorization(Bearer) 或
// x-api-key 传的本身就是 `facetg1.` 开头的授信，也认。占位 key 不算授信 → 401 GRANT_REQUIRED。
export const GRANT_HEADER = "x-facet-grant";
const presentedGrant = (headers) => {
  const explicit = headers?.[GRANT_HEADER];
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  const candidates = [];
  const auth = headers?.authorization;
  if (typeof auth === "string") {
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (m) candidates.push(m[1].trim());
  }
  for (const h of ["x-api-key", "api-key"]) {
    if (typeof headers?.[h] === "string" && headers[h].trim()) candidates.push(headers[h].trim());
  }
  return candidates.find((t) => t.startsWith(`${GRANT_VERSION}.`)) ?? null;
};

// 注入值支持在字符串中间插值：`"Bearer ${env:MODEL_API_KEY}"`。
// （真集群冒烟抓到的真 bug：早先只匹配「整串就是 ${env:X}」，于是 "Bearer ${env:X}"
//  被当成字面量原样发给了上游。）
const envValue = (v, env) => {
  if (typeof v !== "string") return null;
  let missing = false;
  const out = v.replace(/\$\{env:([A-Za-z0-9_]+)\}/g, (_m, name) => {
    const got = env?.[name];
    if (typeof got !== "string" || got.length === 0) missing = true;
    return got ?? "";
  });
  return missing ? null : out;
};

/**
 * 校验并归一化路由表。**任何一条不合格就整体拒绝**：宁可起不来，也不能带着半张
 * 表跑（半张表意味着某些请求会 404，而运维以为它通）。
 */
export function assertEgressSidecarRoutes(routes, env = process.env) {
  if (!Array.isArray(routes) || routes.length === 0) {
    const e = new Error("egress sidecar: routes must be a non-empty array");
    e.code = SIDECAR_CODES.BAD_ROUTE;
    throw e;
  }
  const seen = new Set();
  const normalized = routes.map((raw, i) => {
    if (!raw || typeof raw !== "object") {
      const e = new Error(`egress sidecar: route[${i}] must be an object`);
      e.code = SIDECAR_CODES.BAD_ROUTE;
      throw e;
    }
    const prefix = String(raw.prefix ?? "");
    if (!prefix.startsWith("/") || prefix.length < 2) {
      const e = new Error(`egress sidecar: route[${i}].prefix must be like "/deepseek"`);
      e.code = SIDECAR_CODES.BAD_ROUTE;
      throw e;
    }
    if (seen.has(prefix)) {
      const e = new Error(`egress sidecar: duplicate prefix ${prefix}`);
      e.code = SIDECAR_CODES.BAD_ROUTE;
      throw e;
    }
    seen.add(prefix);
    let upstream;
    try {
      upstream = new URL(String(raw.upstream ?? ""));
    } catch {
      const e = new Error(`egress sidecar: route[${i}].upstream must be an absolute URL`);
      e.code = SIDECAR_CODES.BAD_ROUTE;
      throw e;
    }
    if (upstream.protocol !== "https:" && upstream.protocol !== "http:") {
      const e = new Error(`egress sidecar: route[${i}].upstream protocol ${upstream.protocol} not allowed`);
      e.code = SIDECAR_CODES.BAD_ROUTE;
      throw e;
    }
    const inject = {};
    for (const [k, v] of Object.entries(raw.inject ?? {})) {
      const value = envValue(v, env);
      if (value === null) {
        const e = new Error(`egress sidecar: route[${i}].inject.${k} references missing env`);
        e.code = SIDECAR_CODES.ENV_MISSING;
        throw e;
      }
      inject[String(k).toLowerCase()] = value;
    }
    const methods = (raw.methods ?? ["GET", "POST"]).map((m) => String(m).toUpperCase());
    return {
      prefix,
      upstream: upstream.origin,
      upstreamBasePath: upstream.pathname.replace(/\/+$/, ""),
      inject,
      methods,
      requireGrant: Boolean(raw.requireGrant),
      // 有些上游要求「不许带真 key 头以外的东西」，允许按路由再删一批。
      dropHeaders: (raw.dropHeaders ?? []).map((h) => String(h).toLowerCase()),
    };
  });
  // 长前缀优先：/deepseek/v1 命中时不能被 /deepseek 抢走。
  normalized.sort((a, b) => b.prefix.length - a.prefix.length);
  return normalized;
}

/**
 * 路由表不做缓存、可在运行期 reload：凭证轮换不该需要重启会话容器。
 */
export function createEgressSidecar({
  routes,
  env = process.env,
  // 验签密钥（来自部署 secret）：给了它，带 requireGrant 的路由才会要求会话授信；
  // 路由要求授信却没给 key，直接拒绝起服（不能「配了却没验」）。
  grantKey = null,
  port = 8899,
  host = "127.0.0.1",
  maxBodyBytes = 32 * 1024 * 1024,
  upstreamTimeoutMs = 600_000,
  log = () => {},
  now = () => Date.now(),
  requestImpl = null,
}) {
  let table = assertEgressSidecarRoutes(routes, env);
  const checkGrantKey = (t) => {
    if (t.some((r) => r.requireGrant) && !grantKey) {
      const e = new Error("egress sidecar: 路由要求会话授信(requireGrant) 但没给 grantKey");
      e.code = SIDECAR_CODES.BAD_ROUTE;
      throw e;
    }
    return t;
  };
  checkGrantKey(table);
  const stats = { requests: 0, injected: 0, stripped: 0, denied: 0, failed: 0, bytesOut: 0, grantUses: 0, grantDenied: 0 };
  // 每个会话用了多少次（只留最近的，别让 stats 无界增长）；只记 sid 与次数，不记 token。
  const grantUses = new Map();

  const health = () => ({
    ok: true,
    // 只报前缀和方法，**永远不报注入值**：healthz 是最容易被 agent 读到的地方。
    routes: table.map((r) => ({ prefix: r.prefix, upstream: r.upstream, inject: Object.keys(r.inject), methods: r.methods, requireGrant: r.requireGrant })),
    stats: { ...stats },
  });

  const match = (pathname) => table.find((r) => pathname === r.prefix || pathname.startsWith(`${r.prefix}/`));

  const deny = (res, status, code, extra = {}) => {
    stats.denied += 1;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: code, ...extra }));
  };

  const handler = (req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(health()));
      return;
    }
    stats.requests += 1;
    const started = now();
    let url;
    try {
      url = new URL(req.url, "http://127.0.0.1");
    } catch {
      return deny(res, 400, SIDECAR_CODES.BAD_ROUTE);
    }
    const route = match(url.pathname);
    if (!route) {
      // 绝不兜底转发：未知前缀就是 404，越权探测留痕但不外发。
      log({ event: "deny", reason: SIDECAR_CODES.ROUTE_NOT_FOUND, path: url.pathname, method: req.method });
      return deny(res, 404, SIDECAR_CODES.ROUTE_NOT_FOUND);
    }
    if (!route.methods.includes(String(req.method).toUpperCase())) {
      log({ event: "deny", reason: SIDECAR_CODES.METHOD_NOT_ALLOWED, path: url.pathname, method: req.method });
      return deny(res, 405, SIDECAR_CODES.METHOD_NOT_ALLOWED, { allow: route.methods });
    }

    // 会话授信：要求授信的路由必须带有效的签名 grant（占位 key 时代结束了）。
    let grantSid = null;
    if (route.requireGrant) {
      const presented = presentedGrant(req.headers);
      if (!presented) {
        stats.grantDenied += 1;
        log({ event: "deny", reason: SIDECAR_CODES.GRANT_REQUIRED, path: url.pathname, method: req.method });
        return deny(res, 401, SIDECAR_CODES.GRANT_REQUIRED);
      }
      const verdict = verifyGrant(presented, { key: grantKey, now });
      if (!verdict.ok) {
        stats.grantDenied += 1;
        log({ event: "deny", reason: SIDECAR_CODES.GRANT_INVALID, detail: verdict.reason, path: url.pathname, method: req.method });
        return deny(res, 401, SIDECAR_CODES.GRANT_INVALID, { reason: verdict.reason });
      }
      grantSid = verdict.sid;
      stats.grantUses += 1;
      if (grantUses.size > 500) grantUses.delete(grantUses.keys().next().value);
      grantUses.set(grantSid, (grantUses.get(grantSid) ?? 0) + 1);
    }

    // 声明了 Content-Length 且已超限：不必起上游请求，直接 413 并把请求体读空丢弃
    // （立刻 destroy 会让还在写 body 的客户端收到 RST/ECONNRESET 而不是 413）。
    const declaredBody = Number(req.headers["content-length"]);
    if (Number.isFinite(declaredBody) && declaredBody > maxBodyBytes) {
      stats.denied += 1;
      log({ event: "deny", reason: SIDECAR_CODES.BODY_TOO_LARGE, prefix: route.prefix, bytes: declaredBody });
      res.writeHead(413, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ error: SIDECAR_CODES.BODY_TOO_LARGE, limit: maxBodyBytes }));
      req.resume();
      return;
    }

    const rest = url.pathname.slice(route.prefix.length);
    const headers = {};
    const strippedNames = [];
    for (const [k, v] of Object.entries(req.headers)) {
      const name = k.toLowerCase();
      if (HOP_BY_HOP.has(name)) continue;
      if (CREDENTIAL_HEADERS.includes(name) || route.dropHeaders.includes(name)) {
        strippedNames.push(name);
        continue;
      }
      headers[name] = v;
    }
    if (strippedNames.length) stats.stripped += 1;
    const injectedNames = [];
    for (const [k, v] of Object.entries(route.inject)) {
      headers[k] = v;
      injectedNames.push(k);
    }
    if (injectedNames.length) stats.injected += 1;

    const upstreamUrl = new URL(`${route.upstreamBasePath}${rest}${url.search}`, route.upstream);
    headers.host = upstreamUrl.host;
    const mod = upstreamUrl.protocol === "https:" ? https : http;
    const request = requestImpl ?? mod.request;

    let received = 0;
    let aborted = false;
    let bodyRejected = false;
    const up = request(
      {
        protocol: upstreamUrl.protocol,
        hostname: upstreamUrl.hostname,
        port: upstreamUrl.port || (upstreamUrl.protocol === "https:" ? 443 : 80),
        path: `${upstreamUrl.pathname}${upstreamUrl.search}`,
        method: req.method,
        headers,
        timeout: upstreamTimeoutMs,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        let out = 0;
        upRes.on("data", (chunk) => {
          out += chunk.length;
          stats.bytesOut += chunk.length;
        });
        // pipe 保背压：代理不做缓冲，SSE 才能逐块穿过。
        upRes.pipe(res);
        upRes.on("end", () => {
          log({
            event: "allow",
            prefix: route.prefix,
            method: req.method,
            status: upRes.statusCode,
            ms: now() - started,
            bytes_in: received,
            bytes_out: out,
            injected: injectedNames,
            stripped: strippedNames,
            ...(grantSid ? { grant_sid: grantSid } : {}),
          });
        });
      },
    );
    up.on("timeout", () => {
      aborted = true;
      stats.failed += 1;
      up.destroy(new Error(SIDECAR_CODES.UPSTREAM_TIMEOUT));
    });
    up.on("error", (e) => {
      // 请求体超限已回 413 时，上游被主动掐断产生的 error 不得再掐掉已写出的响应。
      if (bodyRejected) return;
      stats.failed += 1;
      const code = e?.message === SIDECAR_CODES.UPSTREAM_TIMEOUT ? SIDECAR_CODES.UPSTREAM_TIMEOUT : SIDECAR_CODES.UPSTREAM_ERROR;
      log({ event: "fail", prefix: route.prefix, method: req.method, code, message: String(e?.message ?? e).slice(0, 200) });
      if (!res.headersSent) {
        res.writeHead(code === SIDECAR_CODES.UPSTREAM_TIMEOUT ? 504 : 502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: code }));
      } else {
        try {
          res.destroy();
        } catch {
          /* ignore */
        }
      }
      try {
        up.destroy();
      } catch {
        /* ignore */
      }
      try {
        req.destroy();
      } catch {
        /* ignore */
      }
    });
    req.on("data", (chunk) => {
      if (aborted) return;
      received += chunk.length;
      if (received > maxBodyBytes) {
        aborted = true;
        bodyRejected = true;
        stats.denied += 1;
        log({ event: "deny", reason: SIDECAR_CODES.BODY_TOO_LARGE, prefix: route.prefix, bytes: received });
        req.unpipe(up);
        up.destroy();
        if (!res.headersSent) {
          // 同 Content-Length 路径：413 必须可送达，不能立刻 req.destroy()——
          // CI 上客户端还在写大 body 时会被 RST（socket hang up / ECONNRESET）。
          res.writeHead(413, { "content-type": "application/json", connection: "close" });
          res.end(JSON.stringify({ error: SIDECAR_CODES.BODY_TOO_LARGE, limit: maxBodyBytes }));
        }
        // 剩余 body 读空丢弃（后续 data 走 aborted 早退），让 413 完整到客户端。
        req.resume();
      }
    });
    req.pipe(up);
  };

  const server = http.createServer(handler);
  return {
    server,
    handler,
    health,
    stats: () => ({ ...stats }),
    routes: () => table.map((r) => ({ prefix: r.prefix, upstream: r.upstream })),
    reload: (nextRoutes) => {
      table = checkGrantKey(assertEgressSidecarRoutes(nextRoutes, env));
      return table.length;
    },
    listen: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          log({ event: "listening", host, port, routes: table.map((r) => r.prefix) });
          resolve(server.address());
        });
      }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// ── 入口：配置来自部署 env（`EGRESS_SIDECAR_ROUTES`，JSON）─────────────────

{
  // ConfigMap 卷是符号链接，入口判定必须 realpath，否则进程会静默 exit 0。
  const { realpathSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const isEntry = (() => {
    if (!process.argv[1]) return false;
    try {
      return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
      return false;
    }
  })();
  if (isEntry) {
    const raw = process.env.EGRESS_SIDECAR_ROUTES;
    if (!raw) {
      console.error("[egress-sidecar] EGRESS_SIDECAR_ROUTES missing");
      process.exit(2);
    }
    let routes;
    try {
      routes = JSON.parse(raw);
    } catch (e) {
      console.error(`[egress-sidecar] EGRESS_SIDECAR_ROUTES is not JSON: ${e.message}`);
      process.exit(2);
    }
    const sidecar = createEgressSidecar({
      routes,
      grantKey: process.env.EGRESS_SIDECAR_GRANT_KEY || null,
      port: Number(process.env.EGRESS_SIDECAR_PORT || 8899),
      host: process.env.EGRESS_SIDECAR_HOST || "0.0.0.0",
      maxBodyBytes: Number(process.env.EGRESS_SIDECAR_MAX_BODY || 32 * 1024 * 1024),
      upstreamTimeoutMs: Number(process.env.EGRESS_SIDECAR_TIMEOUT_MS || 600_000),
      log: (e) => console.log(`[egress-sidecar] ${JSON.stringify(e)}`),
    });
    await sidecar.listen();
    const shutdown = () => sidecar.close().then(() => process.exit(0));
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  }
}
