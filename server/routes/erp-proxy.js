// ── ERP 纵向 REST 服务面同源代理（add-erp-supply-chain-gateway-proxy）────────
//
// 页面打 `https://<platform-origin>/erp/supply-chain/v1/*`，平台把该前缀原样
// 代理到集群内的 fd-erp-vertical-api（ClusterIP，不对外暴露）。契约见
// finddata `openspec/changes/serve-erp-vertical-api` design D3。
//
// **本文件的核心是身份头纪律**：fd-erp-vertical-api 的 `X-ERP-Tenant` /
// `X-ERP-Customer|Staff|Supplier|Carrier` 目前是「底座登录态落地前的演示形态」，
// 谁都能填。挂到公网 origin 后若不剥离，任何登录用户都能自封供应商/承运商身份、
// 读他人单据。因此这里**只做三件事**：
//   1. 客户端送来的一切 `X-ERP-*` 头一律丢弃（不转发给上游）；
//   2. 用平台会话解出的身份**重新注入**（租户 + 该会话在绑定表里的角色标识）；
//   3. 无会话 → 401，不做匿名兜底（fail-closed）。
//
// 未绑定某角色 = 不注入该头 = 服务侧如实 401/404。这不是 bug：宁可不给，也不猜。
//
// 上游路径保持全前缀（服务侧路由就挂在 /erp/supply-chain/v1 下），不做重写。

import fs from "node:fs";
import path from "node:path";

export const ERP_PROXY_PREFIX = "/erp/supply-chain/v1";

// 客户端可自带、服务端必须重算的身份头（全部小写，Node 的 headers 是小写键）
const CLIENT_IDENTITY_HEADERS = [
  "x-erp-tenant",
  "x-erp-customer",
  "x-erp-staff",
  "x-erp-supplier",
  "x-erp-carrier",
];

// 逐跳头 + 由 fetch 重算的头：转发它们会破坏连接语义
const DROP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
]);

// 页面集 → 身份头名（与 fd-erp-vertical-api 的 faces/pagesets 一一对应）
const IDENTITY_BY_PAGESET = {
  "supply-chain.ue": "x-erp-customer",
  "supply-chain.se": "x-erp-staff",
  "supply-chain.sp": "x-erp-supplier",
  "supply-chain.cp": "x-erp-carrier",
};

function unifiedError(res, status, code, message, hint = "") {
  return res.status(status).json({
    ok: false,
    error: { code, message, hint, detail: {} },
    rows_returned: 0,
  });
}

/**
 * 读身份绑定表：{ "<email>": { tenant?, customer?, staff?, supplier?, carrier? } }。
 * 缺失/损坏 → 空表（fail-closed：谁都拿不到角色身份，服务侧如实 401/404）。
 *
 * `tenant` 与四个角色是**同一类事实**（这个会话是谁、属于谁），所以同表同源
 * （erp-tenant-from-session D1）。租户标识是**不带前缀的 slug**（`acme`），
 * schema 名（`tenant_acme`）由内核侧的 `schema_for` 派生——两侧对「标识」的取值
 * 必须同一个直觉，见该 change 的 design D5。
 */
export function loadIdentityBindings(filePath) {
  if (!filePath) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    //: 保留一条绑定的判据是「tenant 或任一角色在场」。**不能只看角色**：
    //: 只绑租户不绑角色的条目（`{tenant:"acme"}`）此前会被整条丢弃，于是该会话
    //: 静默回落到部署缺省、拿到别人的租户（2026-11-17 实测发现）。
    const FIELDS = ["tenant", "customer", "staff", "supplier", "carrier"];
    for (const [email, roles] of Object.entries(raw)) {
      if (!roles || typeof roles !== "object" || Array.isArray(roles)) continue;
      const clean = {};
      for (const key of FIELDS) {
        const value = roles[key];
        if (typeof value === "string" && value.trim()) clean[key] = value.trim();
      }
      if (Object.keys(clean).length) out[String(email).trim().toLowerCase()] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 一次请求该解析出哪个租户：绑定表 → 部署缺省 → `null`（调用方必须拒绝）。
 *
 * 三级顺序各自的作用：
 *   1. 绑定表 —— 让一套部署服务 N 个租户（多租户成立的唯一前提）
 *   2. 部署缺省 —— 让现有单租户部署**零行为变化**（绑定表没 `tenant` 字段时，
 *      解析结果恒等于 `ERP_TENANT_ID`，与本次变更前逐字节相同）
 *   3. `null` —— 让「配错了」表现为响亮的拒绝，而不是静默串租户
 *
 * 纯函数，便于单测六臂（见 tasks 1.2）。
 */
export function resolveTenant(email, bindings, deploymentTenantId) {
  const key = typeof email === "string" ? email.trim().toLowerCase() : "";
  const bound = key ? bindings?.[key]?.tenant : undefined;
  if (typeof bound === "string" && bound.trim()) return bound.trim();
  const fallback = typeof deploymentTenantId === "string" ? deploymentTenantId.trim() : "";
  return fallback || null;
}

/**
 * 一次请求该注入哪些身份头。
 *
 * - 租户：**按会话解析**（绑定表 → 部署缺省 `ERP_TENANT_ID` → 拒绝）。
 *   部署缺省只是兜底，不是真源——多租户共用一套部署时它必须让位于绑定表。
 * - SE 的 staff：会话账号本身（业务员就是登录人）——可用绑定表覆盖
 * - UE/SP/CP：只认绑定表（客户/供应商/承运商是**组织**，不是登录人，猜不得）
 *
 * 解析不出租户时**不注入** `x-erp-tenant`（而不是注入空值）——由调用方据此拒绝
 * （见 createErpProxy 里的 `tenant-unbound`）。
 */
export function resolveIdentityHeaders(user, { deploymentTenantId, bindings, defaultCustomer }) {
  const headers = {};
  const tenant = resolveTenant(user?.email, bindings, deploymentTenantId);
  if (tenant) headers["x-erp-tenant"] = tenant;
  if (!user?.email) return headers;
  const roles = bindings[String(user.email).trim().toLowerCase()] || {};
  headers["x-erp-staff"] = roles.staff || user.email;
  if (roles.customer) headers["x-erp-customer"] = roles.customer;
  else if (defaultCustomer) headers["x-erp-customer"] = defaultCustomer;
  if (roles.supplier) headers["x-erp-supplier"] = roles.supplier;
  if (roles.carrier) headers["x-erp-carrier"] = roles.carrier;
  return headers;
}

/**
 * 构造代理中间件。挂在 app.use(ERP_PROXY_PREFIX, ...)，因此 req.url 只剩子路径。
 *
 * @param {object} opts
 * @param {string} opts.upstream    上游基址，如 http://fd-erp-vertical-api.fd-prod.svc.cluster.local
 * @param {string} opts.tenantId    ERP_TENANT_ID（部署级常量）
 * @param {object} opts.bindings    会话邮箱 → 角色标识（见 loadIdentityBindings）
 * @param {string} [opts.defaultCustomer] 单客户部署的默认客户（演示形态；不设则不注入）
 * @param {boolean|function} opts.authEnabled 平台是否开启了会话鉴权
 * @param {number} [opts.timeoutMs]
 * @param {function} [opts.fetchImpl]
 */
export function createErpProxy(opts) {
  const {
    upstream,
    tenantId = "",
    bindings = {},
    defaultCustomer = "",
    authEnabled = true,
    timeoutMs = 20_000,
    fetchImpl = globalThis.fetch,
  } = opts;

  const base = String(upstream || "").replace(/\/+$/, "");

  return async function erpProxy(req, res) {
    const isAuthOn = typeof authEnabled === "function" ? !!authEnabled() : !!authEnabled;
    // fail-closed：开启鉴权时没有会话一律 401（GET 也不会因为「非 /api 前缀算公开」
    // 而漏过——全局闸对 /erp 的 GET 是放行的，所以这一道必须在本文件里）。
    if (isAuthOn && !req.user?.email) {
      return unifiedError(res, 401, "AUTH_REQUIRED", "需要登录会话", "请先登录后再访问业务接口。");
    }
    if (!base) {
      return unifiedError(
        res,
        503,
        "UPSTREAM_NOT_CONFIGURED",
        "ERP 服务地址未配置",
        "部署侧需设置 ERP_API_UPSTREAM（集群内 Service 地址）。",
      );
    }

    // 1) 转发头：一律丢掉客户端自带的身份头与逐跳头
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const name = key.toLowerCase();
      if (CLIENT_IDENTITY_HEADERS.includes(name)) continue; // 剥离
      if (DROP_HEADERS.has(name)) continue;
      headers[name] = Array.isArray(value) ? value.join(", ") : value;
    }
    // 2) 服务端注入
    const injected = resolveIdentityHeaders(req.user, {
      deploymentTenantId: tenantId,
      bindings,
      defaultCustomer,
    });
    // 2a) 租户是**必需的**上下文：解析不出就拒绝，不放行到上游。
    //   403 而不是 401：调用方身份有效，缺的是租户**归属**——这是授权问题不是认证
    //   问题。`tenant-unbound` 让客户端与运维一眼分辨「配错了」与「没登录」。
    //   无会话时上面已 401，所以这里只覆盖「有会话但绑不出来」。
    if (!injected["x-erp-tenant"]) {
      return unifiedError(
        res,
        403,
        "tenant-unbound",
        "该会话没有租户归属",
        "请让管理员把此邮箱绑到一个租户（ERP_IDENTITY_BINDINGS_FILE 的 tenant 字段），"
          + "或给部署设置 ERP_TENANT_ID 作为缺省。",
      );
    }
    for (const [name, value] of Object.entries(injected)) headers[name] = value;
    // 3) 客户端 IP 透传（审计用；服务侧不据此授权）
    const remote = req.socket?.remoteAddress;
    if (remote) headers["x-forwarded-for"] = headers["x-forwarded-for"] || remote;

    // 请求体：本前缀在 server.js 的 body parser 之前被跳过，这里读原始字节
    const hasBody = !["GET", "HEAD"].includes(req.method);
    const body = hasBody ? await readRawBody(req) : undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const upstreamRes = await fetchImpl(`${base}${req.originalUrl || req.url}`, {
        method: req.method,
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
      });
      clearTimeout(timer);
      res.status(upstreamRes.status);
      // 上游的 content-encoding 已由 fetch 解压，不能照搬
      upstreamRes.headers.forEach((value, key) => {
        if (["content-encoding", "content-length", "transfer-encoding", "connection"].includes(key)) return;
        res.setHeader(key, value);
      });
      const buf = Buffer.from(await upstreamRes.arrayBuffer());
      return res.end(buf);
    } catch (err) {
      clearTimeout(timer);
      const aborted = err?.name === "AbortError";
      return unifiedError(
        res,
        aborted ? 504 : 502,
        aborted ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNREACHABLE",
        aborted ? "ERP 服务响应超时" : "ERP 服务不可达",
        aborted ? "稍后重试；持续超时请查 ERP 服务实例。" : "查 Pod 是否 Ready 与 Service 是否可达。",
      );
    }
  };
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * 挂载入口，两种进程形态共用同一份实现：
 *   - 单进程（自托管 `node server.js`）：会话由上层中间件写进 `req.user`，不传 resolveUser；
 *   - 多租户网关（产上 `node gateway/index.js` 持有 origin 端口 3100）：网关在路由里才解会话，
 *     传 `resolveUser` 让本函数先把它落成 `req.user`（代理只认 `req.user`，不认裸 cookie）。
 *
 * 产上 3100 的 SPA 兜底在 gateway/index.js:322 —— 代理必须在那之前挂，否则 `/erp/*`
 * 被前端 shell 抢走返回 index.html（首轮上产实测：GET 200 text/html 1298 字节）。
 */
export function registerErpProxyRoutes(ctx) {
  const { app, resolveUser } = ctx;
  const env = ctx.env ?? process.env;
  const enabled = String(env.ERP_API_PROXY_ENABLED ?? "").toLowerCase();
  if (enabled === "0" || enabled === "false") return; // 显式关掉（其它部署形态）

  const upstream = env.ERP_API_UPSTREAM || "http://fd-erp-vertical-api.fd-prod.svc.cluster.local";
  const bindingsPath =
    env.ERP_IDENTITY_BINDINGS_FILE || path.join(process.env.FD_DATA_DIR || "data", "erp-identities.json");

  if (typeof resolveUser === "function") {
    app.use(ERP_PROXY_PREFIX, (req, _res, next) => {
      const user = resolveUser(req);
      if (user) req.user = user;
      next();
    });
  }

  app.use(
    ERP_PROXY_PREFIX,
    createErpProxy({
      upstream,
      tenantId: env.ERP_TENANT_ID || "acme",
      bindings: loadIdentityBindings(bindingsPath),
      defaultCustomer: env.ERP_DEFAULT_CUSTOMER || "",
      // 鉴权开关按请求读：与 boards.js 同一约定，改 env 不必重启
      authEnabled: () => ctx.authEnabled !== false,
    }),
  );
}

export { IDENTITY_BY_PAGESET };
