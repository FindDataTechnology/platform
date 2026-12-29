// ── 业务路由 → 规范动作（agent-rbac us-rbac-business-api 运行时接线）──────────
//
// 中间件不能拿裸 `req.path` 当资源：同一动作的不同实例（/api/packs/a/deploy、
// /api/packs/b/deploy）会变成两个资源，策略根本写不出来。这里把 facet 里
// 真正会改状态的核心业务路由钉成稳定的 `api:<service>/<action>`，和
// lib/rbac-business-api.js 的 businessResource() 同一口径；没收录的路径
// 仍回退 raw path，不会因为漏配一条就绕过闸。
//
// 纯函数，无 DB / 无 env。

import { mapBusinessKind } from "./rbac-business-api.js";
import { HOST_WRITE_ROUTE_TABLE } from "./rbac-host-routes.js";

// 手写显式映射（packs / acp-chat，动作名按语义命名）。
export const EXPLICIT_WRITE_ROUTE_TABLE = [
  // packs：发布、部署、可见性、策展
  { method: "POST", pattern: "/api/packs", service: "packs", action: "publish", kind: "write" },
  { method: "POST", pattern: "/api/packs/:id/versions/:version/deploy", service: "packs", action: "deploy", kind: "write" },
  { method: "PUT", pattern: "/api/packs/:id/visibility", service: "packs", action: "visibility", kind: "write" },
  { method: "PUT", pattern: "/api/packs/:id/curation", service: "packs", action: "curation", kind: "write" },
  // ability：版本化 Ability 注册表写路由，与 lib/ability-auth.js / rbac/services/ability.json 同口径
  { method: "POST", pattern: "/api/abilities", service: "ability", action: "publish", kind: "write", rbacAction: "create" },
  { method: "PUT", pattern: "/api/abilities/:id/channels/:channel", service: "ability", action: "channel-move", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/abilities/:id/channels/:channel/rollback", service: "ability", action: "channel-rollback", kind: "update", rbacAction: "update" },
  { method: "PUT", pattern: "/api/abilities/:id/channels/:channel/rollout", service: "ability", action: "rollout-set", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/abilities/:id/versions/:version/lifecycle", service: "ability", action: "lifecycle-set", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/abilities/relations", service: "ability", action: "relation-record", kind: "write", rbacAction: "create" },
  { method: "POST", pattern: "/api/abilities/mounts/:id/refresh", service: "ability", action: "mount-refresh", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/abilities/mounts/refresh", service: "ability", action: "mounts-refresh", kind: "update", rbacAction: "update" },
  { method: "PUT", pattern: "/api/abilities/grants", service: "ability", action: "grants-set", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/abilities/executions/:id/outcome", service: "ability", action: "execution-outcome", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/abilities/validate", service: "ability", action: "validate", kind: "call", rbacAction: "call" },
  { method: "POST", pattern: "/api/abilities/resolve", service: "ability", action: "resolve", kind: "call", rbacAction: "call" },
  // acp-chat：Coding 工作区全量 28 条写路由，与 rbac/services/acp-chat.json 逐条同口径；
  // rbacAction 显式声明，避免「POST 一律 create」与清单 kind（如 turn=update）分叉。
  { method: "POST", pattern: "/api/acp-chat/harnesses/:id/install", service: "acp-chat", action: "harness-install", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/registry/refresh", service: "acp-chat", action: "registry-refresh", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions", service: "acp-chat", action: "session-create", kind: "create", rbacAction: "create" },
  { method: "PATCH", pattern: "/api/acp-chat/sessions/:id", service: "acp-chat", action: "session-update", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/turn", service: "acp-chat", action: "turn", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/cancel", service: "acp-chat", action: "cancel", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/warm", service: "acp-chat", action: "session-warm", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/uploads", service: "acp-chat", action: "upload-create", kind: "create", rbacAction: "create" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/permissions/:permissionId", service: "acp-chat", action: "permission-respond", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/outcomes/rule-review", service: "acp-chat", action: "rule-review", kind: "create", rbacAction: "create" },
  { method: "POST", pattern: "/api/acp-chat/outcomes/rule-publish", service: "acp-chat", action: "rule-publish", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/outcomes/rule-revoke", service: "acp-chat", action: "rule-revoke", kind: "update", rbacAction: "update" },
  { method: "PUT", pattern: "/api/acp-chat/workspace/file", service: "acp-chat", action: "file-write", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/entry", service: "acp-chat", action: "workspace-entry-create", kind: "create", rbacAction: "create" },
  { method: "POST", pattern: "/api/acp-chat/workspace/entry/rename", service: "acp-chat", action: "workspace-entry-rename", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/entry/delete", service: "acp-chat", action: "workspace-entry-delete", kind: "delete", rbacAction: "delete" },
  { method: "POST", pattern: "/api/acp-chat/workspace/git/checkout", service: "acp-chat", action: "git-checkout", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/git/stage", service: "acp-chat", action: "git-stage", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/git/commit", service: "acp-chat", action: "git-commit", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/exec", service: "acp-chat", action: "exec", kind: "call", rbacAction: "call" },
  { method: "POST", pattern: "/api/acp-chat/workspace/exec/:runId/cancel", service: "acp-chat", action: "exec-cancel", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/pty", service: "acp-chat", action: "pty-open", kind: "call", rbacAction: "call" },
  { method: "POST", pattern: "/api/acp-chat/workspace/pty/:runId/input", service: "acp-chat", action: "pty-input", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/pty/:runId/resize", service: "acp-chat", action: "pty-resize", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/workspace/pty/:runId/cancel", service: "acp-chat", action: "pty-cancel", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/config", service: "acp-chat", action: "session-config", kind: "update", rbacAction: "update" },
  { method: "POST", pattern: "/api/acp-chat/sessions/:id/context", service: "acp-chat", action: "session-context", kind: "update", rbacAction: "update" },
  { method: "DELETE", pattern: "/api/acp-chat/sessions/:id", service: "acp-chat", action: "session-delete", kind: "delete", rbacAction: "delete" },
];

// 显式表优先，其后是宿主 /api/* 自动收编表（生成器保证不重复）。
export const WRITE_ROUTE_TABLE = [...EXPLICIT_WRITE_ROUTE_TABLE, ...HOST_WRITE_ROUTE_TABLE];

function compile(pattern) {
  const parts = pattern.split("/").filter(Boolean);
  const source = parts
    .map((seg) => (seg.startsWith(":") ? `(?<${seg.slice(1)}>[^/]+)` : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^/${source}/?$`);
}

const METHOD_TO_ACTION = { POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };

const COMPILED = WRITE_ROUTE_TABLE.map((route) => ({
  ...route,
  regex: compile(route.pattern),
  segments: route.pattern.split("/").filter(Boolean).length,
}));

/**
 * 把一次请求映射到规范业务动作。未收录返回 null（调用方回退 raw path）。
 * @returns {{service:string, name:string, kind:string, resource:string, rbacAction:string}|null}
 */
export function matchBusinessRoute(method, pathname) {
  const m = String(method ?? "").toUpperCase();
  const p = String(pathname ?? "");
  for (const route of COMPILED) {
    if (route.method !== m) continue;
    const clean = p.split("?")[0];
    const segs = clean.split("/").filter(Boolean);
    if (segs.length !== route.segments) continue;
    if (route.regex.test(clean)) {
      return {
        service: route.service,
        name: route.action,
        kind: route.kind,
        resource: `api:${route.service}/${route.action}`,
        // 动作按 HTTP 方法定（POST→create / PUT,PATCH→update / DELETE→delete），
        // 显式 kind=call 的（如 exec）保持 call；不拿 "write" 这种业务分类当动作名。
        rbacAction: route.rbacAction ?? (route.kind === "call" ? "call" : (METHOD_TO_ACTION[m] ?? mapBusinessKind(route.kind))),
      };
    }
  }
  return null;
}

/** 路由表只读投影，供读面（catalog / 文档）列出可写策略的规范动作。 */
export function businessRouteCatalog() {
  return WRITE_ROUTE_TABLE.map(({ method, pattern, service, action, kind }) => ({
    method,
    pattern,
    service,
    action,
    kind,
    resource: `api:${service}/${action}`,
  }));
}