// ── 外部系统 RBAC 接入网关（不改外部系统代码，也能受统一裁决保护）────────────
//
// 适用：ERP 垂直 API、投研 API 等「已有/外部」业务服务，短期无法改造内部鉴权，
// 或需要统一收口入口时，在前面放一层本代理：
//   client → rbac-proxy ──(POST /api/rbac/authorize)──→ Facet 单一裁决点
//                    └──(放行才转发)──→ 上游业务服务
//
// 规则：
//   · 路由匹配完全来自 `rbac/services/<service>.json` 清单（同一份契约）；
//   · 身份凭证优先验签；非法/过期 fail-closed 401，不回退；
//   · 裁决点不可达/返回非法 → fail-closed 503，不转发上游；
//   · shadow 档调用照常落决策日志但不拦截（滚动切换），enforce 档拒绝返回 403；
//   · 清单外的写请求默认 403 RBAC_ROUTE_UNMAPPED（不静默裸奔）；
//   · 转发时剥离入口 RBAC 凭证头，避免把入口 token 泄露给上游。

import { buildBusinessAuthorizePayload, resolveIdentityPrincipal } from "./rbac-business-api.js";
import { matchManifestRoute, normalizeServiceManifest } from "./rbac-service-manifest.js";

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length"]);
const HEALTH_PATHS = new Set(["/health", "/healthz"]);

function plainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name) return Array.isArray(v) ? v[0] : String(v ?? "");
  }
  return "";
}

function identityHeadersFrom(headers) {
  const out = {};
  for (const name of ["x-rbac-identity", "authorization", "x-facet-agent-id", "x-facet-team-id", "x-facet-role-id", "x-facet-agent-owner", "x-request-id"]) {
    const v = headerValue(headers, name);
    if (v) out[name] = v;
  }
  return out;
}

const ENTRY_IDENTITY_HEADERS = new Set([
  "x-rbac-identity",
  "x-facet-agent-id",
  "x-facet-team-id",
  "x-facet-role-id",
  "x-facet-agent-owner",
]);

function stripIdentityHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers ?? {})) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    // 入口 RBAC / 裸身份头一律不透明转发给上游；代理裁决头由下面按本次裁决重新注入。
    if (ENTRY_IDENTITY_HEADERS.has(lower) || lower.startsWith("x-rbac-")) continue;
    if (lower === "authorization") {
      // 入口 token 是 rbac1.… 时不往上游带；上游自己的凭据头保持原样。
      const s = Array.isArray(v) ? String(v[0] ?? "") : String(v ?? "");
      if (/^Bearer\s+rbac1\./i.test(s)) continue;
    }
    out[lower] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
  }
  return out;
}

function respond(status, body, extraHeaders = {}) {
  return { action: "respond", status, headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders }, body: JSON.stringify(body) };
}

/**
 * 预处理一次请求：路由匹配 → 身份 → 裁决 → 决定放行转发或直接响应。
 * 不直接做网络转发，方便单测与在不同 server 里复用。
 */
export async function decideProxyRequest(
  { method = "GET", path = "/", query = {}, headers = {}, body = null } = {},
  {
    manifests,
    facetUrl,
    fetchImpl = globalThis.fetch,
    identity = {},
    modeOverride = null,
    unmatched = null,
    upstreams = {},
    timeoutMs = 1500,
  } = {},
) {
  if (!facetUrl) throw new TypeError("decideProxyRequest 需要 facetUrl");
  const normManifests = (Array.isArray(manifests) ? manifests : []).map((m) => (m.actions?.every((a) => a.compiled) ? m : normalizeServiceManifest(m)));
  const upper = String(method).toUpperCase();
  const cleanPath = String(path).split("?")[0] || "/";

  if (upper === "OPTIONS") return { action: "respond", status: 204, headers: {}, body: "" };
  if (upper === "GET" && HEALTH_PATHS.has(cleanPath)) return { action: "passthrough-health", path: cleanPath };

  let matched = null;
  for (const manifest of normManifests) {
    const route = matchManifestRoute(manifest, upper, cleanPath);
    if (route) {
      matched = { manifest, route };
      break;
    }
  }

  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(upper);
  if (!matched) {
    const defaultPolicy = unmatched ?? (normManifests[0]?.guard?.unmatched ?? "deny");
    if (defaultPolicy === "deny" && isWrite) {
      return respond(403, { error: "route not declared in rbac service manifest", code: "RBAC_ROUTE_UNMAPPED", method: upper, path: cleanPath });
    }
    return {
      action: "forward",
      service: null,
      upstreamUrl: null,
      method: upper,
      path: cleanPath,
      query,
      headers: stripIdentityHeaders(headers),
      body,
      decision: null,
    };
  }

  const { manifest, route } = matched;
  const mode = modeOverride ?? manifest.mode ?? "enforce";
  const authCfg = manifest.identity ?? {};
  const resolved = resolveIdentityPrincipal({ headers, get: (n) => headerValue(headers, n) }, {
    secret: identity.secret ?? null,
    require: identity.require === true ? true : authCfg.require === true ? true : null,
    expectedAudience: authCfg.audience ?? identity.expectedAudience ?? null,
    now: identity.now,
  });
  if (resolved.error) {
    const { status, ...bodyOut } = resolved.error;
    return respond(status, { error: bodyOut.error, ...bodyOut });
  }
  if (!resolved.principal) {
    return respond(401, { error: "principal required", code: "RBAC_PRINCIPAL_REQUIRED" });
  }
  const principal = resolved.principal;

  const args = { ...(plainObject(query) ? query : {}), ...route.params, ...(plainObject(body) ? body : {}) };
  const channel = `business-api:${manifest.service}`;
  const payload = buildBusinessAuthorizePayload({
    principal,
    match: route,
    args,
    channel,
    defaultEffect: "deny",
    requestMeta: { requestId: headerValue(headers, "x-request-id") || null, path: cleanPath, method: upper },
  });

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let facetBody;
  try {
    const res = await fetchImpl(`${String(facetUrl).replace(/\/$/, "")}/api/rbac/authorize`, {
      method: "POST",
      headers: { "content-type": "application/json", ...identityHeadersFrom(headers) },
      body: JSON.stringify(payload),
      signal: controller?.signal,
    });
    facetBody = await res.json().catch(() => null);
    if (!res.ok || !facetBody || typeof facetBody.decision !== "boolean") {
      return respond(503, {
        error: "rbac decision point unavailable or invalid response",
        code: "RBAC_UNAVAILABLE",
        service: manifest.service,
        resource: route.resource,
      });
    }
  } catch (err) {
    return respond(503, {
      error: `rbac decision point unavailable: ${err?.message ?? err}`,
      code: "RBAC_UNAVAILABLE",
      service: manifest.service,
      resource: route.resource,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  const decision = facetBody.decision === true;
  if (!decision && mode !== "shadow") {
    return respond(403, {
      error: "permission denied",
      code: "RBAC_DENIED",
      mode,
      service: manifest.service,
      verdict: facetBody.verdict ?? "deny",
      policyId: facetBody.policyId ?? null,
      reason: facetBody.reason ?? "裁决点拒绝",
      principal,
      action: route.rbacAction,
      resource: route.resource,
    });
  }

  const base = upstreams[manifest.service] ?? (manifest.upstream?.baseUrlEnv ? process.env[manifest.upstream.baseUrlEnv] : null) ?? manifest.upstream?.baseUrl ?? null;
  if (!base) {
    return respond(503, { error: `upstream base url missing for service ${manifest.service}`, code: "RBAC_UPSTREAM_MISSING" });
  }
  return {
    action: "forward",
    service: manifest.service,
    upstreamUrl: `${String(base).replace(/\/$/, "")}${cleanPath}`,
    method: upper,
    path: cleanPath,
    query,
    headers: {
      ...stripIdentityHeaders(headers),
      "x-rbac-verdict": decision ? "allow" : "deny",
      "x-rbac-mode": mode,
      "x-rbac-principal": `${principal.kind}:${principal.id}`,
      "x-rbac-resource": route.resource,
    },
    body,
    decision: facetBody,
    shadowDenied: !decision && mode === "shadow",
  };
}

/** 执行预处理结果并转发上游，返回 {status, headers, body:Buffer|string}。 */
export async function executeProxyRequest(decision, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  if (decision.action === "respond") return decision;
  if (decision.action === "passthrough-health") {
    const path = decision.path || "/health";
    return {
      action: "forwarded",
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ ok: true, service: "rbac-proxy", path }),
    };
  }
  if (!decision.upstreamUrl) {
    return respond(404, { error: "not found", code: "RBAC_NOT_MAPPED", path: decision.path });
  }
  const url = new URL(decision.upstreamUrl);
  for (const [k, v] of Object.entries(decision.query ?? {})) {
    if (Array.isArray(v)) {
      for (const x of v) url.searchParams.append(k, String(x));
    } else if (v !== undefined && v !== null) {
      url.searchParams.set(k, String(v));
    }
  }
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const hasBody = !["GET", "HEAD"].includes(decision.method) && decision.body !== null && decision.body !== undefined;
    const res = await fetchImpl(url.toString(), {
      method: decision.method,
      headers: decision.headers,
      body: hasBody ? (Buffer.isBuffer(decision.body) ? decision.body : typeof decision.body === "string" ? decision.body : JSON.stringify(decision.body)) : undefined,
      redirect: "manual",
      signal: controller?.signal,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const headers = {};
    for (const [k, v] of res.headers.entries()) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP.has(lower) || lower === "content-encoding" || lower === "content-length") continue;
      // 上游不得伪造代理裁决头；入口侧只能看到代理本次裁决结果。
      if (lower.startsWith("x-rbac-")) continue;
      headers[lower] = v;
    }
    // 把代理注入给上游的裁决头同步回入口响应：shadow 时调用方能看到
    // verdict=deny/mode=shadow，enforce 放行时能看到实际命中的裁决。
    for (const name of ["x-rbac-verdict", "x-rbac-mode", "x-rbac-principal", "x-rbac-resource"]) {
      const v = decision.headers?.[name];
      if (v !== undefined && v !== null && v !== "") headers[name] = String(v);
    }
    return { action: "forwarded", status: res.status, headers, body: buf };
  } catch (err) {
    return respond(502, { error: `upstream request failed: ${err?.message ?? err}`, code: "RBAC_UPSTREAM_ERROR" });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export { identityHeadersFrom, stripIdentityHeaders };
