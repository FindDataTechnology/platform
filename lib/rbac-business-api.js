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
    async authorize({ principal, action, resource, channel = "business-api", defaultEffect = "deny" }) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const res = await fetchImpl(`${base}/api/rbac/authorize`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ principal, action, resource, channel, defaultEffect }),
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