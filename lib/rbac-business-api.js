// ── 业务 API 动作级接入（agent-rbac us-rbac-business-api）───────────────────
//
// 传统业务接口（租户 ERP 账簿之类）不自己判权限：每个动作先问统一裁决点
// （facet 的 POST /api/rbac/authorize，同一颗 evaluate + 落一条 rbac_decisions），
// 放行才进 handler。403 由统一决策日志可按 principal 查到，不再只活在进程内。
//
// 两种用法：
//   · 同进程：authorize = (input) => decisionFromPolicies({...input, policies, store})
//   · 跨进程：authorize = createFacetAuthzClient({ baseUrl: 'http://facet:3155' }).authorize
// 两种都产出同一 schema 的 {decision, verdict, resource, action, policyId, reason}。

import { evaluate } from "./rbac-decision.js";
import { matchManifestRoute, normalizeServiceManifest } from "./rbac-service-manifest.js";
import { identityConfigFromEnv, verifyIdentityHeaders } from "./rbac-identity.js";

const KIND_TO_ACTION = Object.freeze({
  read: "read",
  write: "update",
  update: "update",
  create: "create",
  delete: "delete",
  call: "call",
});

export function mapBusinessKind(kind) {
  return KIND_TO_ACTION[String(kind ?? "").toLowerCase()] ?? "call";
}

/** 业务动作的资源标识：`api:<service>/<action>`。 */
export function businessResource(service, action) {
  return `api:${service}/${action}`;
}

/**
 * 进程内裁决（有策略集合时用）。
 * @returns {{decision, verdict, action, resource, policyId, reason, kind}}
 */
export function decideBusinessAction({ principal, service, action, kind = "read", policies = [], defaultEffect = "deny" }) {
  const mapped = mapBusinessKind(kind);
  const resource = businessResource(service, action);
  const r = evaluate({ principal, action: mapped, resource, policies, defaultEffect });
  return {
    decision: r.decision === true,
    verdict: r.verdict,
    action: mapped,
    resource,
    policyId: r.policyId ?? null,
    reason: r.reason ?? null,
    kind,
    principal,
  };
}

/**
 * 跨进程客户端：让业务服务把裁决与留痕都交给 facet 的单一裁决点。
 * POST {baseUrl}/api/rbac/authorize  body: {principal, action, resource, channel}
 */
export function createFacetAuthzClient({ baseUrl, headers = {}, fetchImpl = globalThis.fetch, timeoutMs = 1500 }) {
  const base = String(baseUrl ?? "").replace(/\/$/, "");
  if (!base) throw new Error("createFacetAuthzClient 需要 baseUrl");
  return {
    async authorize({ principal, action, resource, channel = "business-api", defaultEffect = "deny", args, context }) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const res = await fetchImpl(`${base}/api/rbac/authorize`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({
            principal,
            action,
            resource,
            channel,
            defaultEffect,
            ...(args !== undefined ? { args } : {}),
            ...(context !== undefined ? { context } : {}),
          }),
          signal: controller?.signal,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok && typeof body.decision !== "boolean") {
          throw new Error(`facet authorize 失败：HTTP ${res.status} ${body.error ?? ""}`.trim());
        }
        return body;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

/**
 * express 中间件：按 (method, path) 匹配到动作定义后先裁决。
 * routes: [{ method:'POST', path:'/query_balance', action:'query_balance', kind:'read' }]
 */
export function businessApiGate({ service, routes = [], resolvePrincipal, authorize, onError } = {}) {
  if (typeof authorize !== "function") throw new Error("businessApiGate 需要 authorize(input)");
  return async function rbacBusinessGate(req, res, next) {
    const route = routes.find((r) => r.method === req.method && r.path === req.path);
    if (!route) return next();
    try {
      const principal = await resolvePrincipal(req);
      if (!principal) {
        return res.status(401).json({ error: "principal required", code: "RBAC_PRINCIPAL_REQUIRED" });
      }
      const action = mapBusinessKind(route.kind);
      const resource = businessResource(service, route.action);
      const out = await authorize({
        principal,
        action,
        resource,
        channel: `business-api:${service}`,
        service,
        routeAction: route.action,
        kind: route.kind,
      });
      req.rbac = out;
      if (!out || out.decision !== true) {
        return res.status(403).json({
          error: "permission denied",
          code: "RBAC_DENIED",
          verdict: out?.verdict ?? "deny",
          policyId: out?.policyId ?? null,
          reason: out?.reason ?? "裁决点拒绝",
          principal,
          action,
          resource,
        });
      }
      res.setHeader?.("x-rbac-verdict", out.verdict ?? "allow");
      return next();
    } catch (err) {
      if (typeof onError === "function") return onError(err, req, res, next);
      return next(err);
    }
  };
}

// ── 清单驱动的业务闸与外部接入（规则层：按清单构建/维护，无需各系统自造鉴权）────────

function plainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function headerFrom(req, name) {
  if (req?.headers && typeof req.headers === "object" && req.headers[name] !== undefined) return req.headers[name];
  return req?.get?.(name);
}

/**
 * 从请求里解析主体：签名凭证优先；无凭证时按开关决定是否回退裸 `x-facet-agent-id`。
 * 任一非法凭证都 fail-closed（返回 {error}），不回退。
 * @returns {{principal?:object|null, error?:{status:number, code:string, reasonCode?:string, error:string}}}
 */
export function resolveIdentityPrincipal(req, { secret = null, require = null, expectedAudience = null, now = Date.now() } = {}) {
  const envCfg = identityConfigFromEnv();
  const strict = require === null ? envCfg.require : require === true;
  const headers = req?.headers && typeof req.headers === "object" ? req.headers : {};
  const verified = verifyIdentityHeaders(headers, {
    secret: secret ?? envCfg.secret,
    require: strict,
    expectedAudience: expectedAudience ?? envCfg.expectedAudience,
    now,
  });
  if (!verified.ok) {
    return {
      principal: null,
      error: { status: 401, code: "RBAC_IDENTITY_INVALID", reasonCode: verified.code, error: verified.error },
    };
  }
  if (verified.principal) return { principal: verified.principal };
  const agentId = headerFrom(req, "x-facet-agent-id");
  if (agentId) {
    return {
      principal: {
        kind: "agent",
        id: String(agentId),
        teamId: headerFrom(req, "x-facet-team-id") || null,
        roleId: headerFrom(req, "x-facet-role-id") || null,
        ownerId: headerFrom(req, "x-facet-agent-owner") || null,
      },
    };
  }
  return { principal: null };
}

/** 组装统一裁决点的请求体：args 同时平铺与包在 context.args，条件可写 args.amount / resource.path / env.* / meta.*。 */
export function buildBusinessAuthorizePayload({
  principal,
  match,
  args = {},
  requestMeta = {},
  env = {},
  channel = "business-api",
  defaultEffect = "deny",
}) {
  const meta = {
    channel,
    service: match.service,
    routeAction: match.name,
    phase: "call",
    ...requestMeta,
  };
  const resource = {
    id: match.resource,
    service: match.service,
    action: match.name,
    path: requestMeta.path ?? null,
    method: requestMeta.method ?? null,
  };
  return {
    principal,
    action: match.rbacAction,
    resource: match.resource,
    channel,
    defaultEffect,
    args,
    context: { args, resource, principal, env, meta },
    service: match.service,
    routeAction: match.name,
    kind: match.kind,
  };
}

/**
 * 清单驱动的 express 业务闸：
 *   app.use(createManifestBusinessGate({ manifest, resolvePrincipal, authorize }))
 *
 * - 路由匹配、资源名、动作映射全部来自清单，不在各服务里手写；
 * - enforce：拒绝返回 403 RBAC_DENIED，handler 不会执行；
 * - shadow：裁决照常记录，deny 只打 `x-rbac-shadow: deny` 不拦截（滚动切换用）；
 * - guard.unmatched=deny 时，清单外的写请求直接 403 RBAC_ROUTE_UNMAPPED；
 * - 没有可识别主体 → 401 RBAC_PRINCIPAL_REQUIRED；非法凭证 → 401 RBAC_IDENTITY_INVALID。
 */
export function createManifestBusinessGate({
  manifest,
  resolvePrincipal = null,
  authorize,
  modeOverride = null,
  channel = null,
  defaultEffect = "deny",
  unmatched = null,
  envFromRequest = null,
  onDecision = null,
  onError = null,
} = {}) {
  if (typeof authorize !== "function") throw new Error("createManifestBusinessGate 需要 authorize(input)");
  const normalized = manifest?.actions?.every((a) => a.compiled) ? manifest : normalizeServiceManifest(manifest);
  const service = normalized.service;
  const mode = modeOverride ?? normalized.mode ?? "enforce";
  const unmatchedPolicy = unmatched ?? normalized.guard?.unmatched ?? "next";
  const resolvedChannel = channel ?? `business-api:${service}`;
  const identityCfg = normalized.identity ?? null;

  return async function rbacManifestBusinessGate(req, res, next) {
    const isWrite = !["GET", "HEAD", "OPTIONS"].includes(String(req.method ?? "").toUpperCase());
    const match = matchManifestRoute(normalized, req.method, req.path);
    if (!match) {
      if (unmatchedPolicy === "deny" && isWrite) {
        return res.status(403).json({
          error: "route not declared in rbac service manifest",
          code: "RBAC_ROUTE_UNMAPPED",
          service,
          method: req.method,
          path: req.path,
        });
      }
      return next();
    }
    try {
      let principal = null;
      if (typeof resolvePrincipal === "function") {
        principal = await resolvePrincipal(req);
      } else {
        const resolved = resolveIdentityPrincipal(req, {
          secret: identityCfg?.secret ?? null,
          require: identityCfg?.require === true ? true : null,
          expectedAudience: identityCfg?.audience ?? null,
        });
        if (resolved.error) {
          const { status, ...body } = resolved.error;
          return res.status(status).json({ error: body.error, ...body });
        }
        principal = resolved.principal;
      }
      if (!principal) {
        return res.status(401).json({ error: "principal required", code: "RBAC_PRINCIPAL_REQUIRED" });
      }
      const bodyArgs = plainObject(req.body) ? req.body : {};
      const queryArgs = plainObject(req.query) ? req.query : {};
      const args = { ...queryArgs, ...match.params, ...bodyArgs };
      const env = typeof envFromRequest === "function" ? plainObject(envFromRequest(req)) ? envFromRequest(req) : {} : {};
      const payload = buildBusinessAuthorizePayload({
        principal,
        match,
        args,
        env,
        channel: resolvedChannel,
        defaultEffect,
        requestMeta: {
          requestId: headerFrom(req, "x-request-id") ?? null,
          path: req.path,
          method: req.method,
        },
      });
      const out = await authorize(payload);
      req.rbac = out;
      if (typeof onDecision === "function") onDecision({ payload, out, mode, req });
      if (out && out.decision === true) {
        res.setHeader?.("x-rbac-verdict", out.verdict ?? "allow");
        return next();
      }
      if (mode === "shadow") {
        res.setHeader?.("x-rbac-verdict", out?.verdict ?? "deny");
        res.setHeader?.("x-rbac-mode", "shadow");
        return next();
      }
      return res.status(403).json({
        error: "permission denied",
        code: "RBAC_DENIED",
        mode,
        verdict: out?.verdict ?? "deny",
        policyId: out?.policyId ?? null,
        reason: out?.reason ?? "裁决点拒绝",
        principal,
        action: match.rbacAction,
        resource: match.resource,
      });
    } catch (err) {
      if (typeof onError === "function") return onError(err, req, res, next);
      return next(err);
    }
  };
}
