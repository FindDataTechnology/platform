// ── Dashboard × RBAC bridge (pure) ──────────────────────────────────────────
//
// Dashboard is a composite resource, not an Ability:
//   · resource gate:  dashboard:<dashboard key>            read/update/call
//   · publish gate:   dashboard:team:<id>  (create/update)  shared template only
//   · self gate:      dashboard:self:<principal id>        own personal overlay
//   · widget gate:    ability:<abilityId>                    call (authorization
//                                                            does NOT inherit
//                                                            from the dashboard)
//
// This module only computes names / group checks / template matches. Policy
// evaluation stays in lib/rbac-decision.js; route code decides how to record.

import { matchResource } from "./rbac-decision.js";

export const DASHBOARD_RESOURCE_PREFIX = "dashboard:";

/** Stable RBAC resource for one catalog dashboard entry. */
export function dashboardResourceKey(dashboard) {
  if (typeof dashboard === "string") {
    const s = dashboard.trim();
    if (!s) return "";
    return s.startsWith(DASHBOARD_RESOURCE_PREFIX) ? s : `${DASHBOARD_RESOURCE_PREFIX}${s}`;
  }
  const key = String(dashboard?.key ?? dashboard?.dashboardKey ?? "").trim();
  if (key) return key.startsWith(DASHBOARD_RESOURCE_PREFIX) ? key : `${DASHBOARD_RESOURCE_PREFIX}${key}`;
  const source = String(dashboard?.source ?? "custom").trim() || "custom";
  const id = String(dashboard?.id ?? dashboard?.dashboardId ?? "").trim();
  return id ? `${DASHBOARD_RESOURCE_PREFIX}${source}:${id}` : "";
}

/** Personal overlay resource: scoped to one principal, never shared. */
export function personalDashboardResource(principal) {
  const kind = String(principal?.kind ?? "user").trim() || "user";
  const id = String(principal?.id ?? "").trim();
  return `dashboard:self:${kind}:${id}`;
}

/** Shared/team template resource used by the publish gate. */
export function teamDashboardResource(templateId) {
  const id = String(templateId ?? "").trim();
  return id ? `dashboard:team:${id}` : "dashboard:team:*";
}

export function requiredGroupsOf(dashboard) {
  const raw = dashboard?.requiredGroups ?? dashboard?.required_groups ?? dashboard?.visibility?.requiredGroups;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((g) => String(g ?? "").trim()).filter(Boolean))];
}

/** Declarative group gate. No requiredGroups => open (delegates to RBAC policy). */
export function dashboardGroupsAllow(dashboard, user) {
  const required = requiredGroupsOf(dashboard);
  if (required.length === 0) return true;
  const groups = Array.isArray(user?.groups) ? user.groups.map((g) => String(g)) : [];
  return groups.some((g) => required.includes(g));
}

/** Extract + de-duplicate widget ability ids from a dashboard run request. */
export function normalizeWidgetAbilityIds(widgets) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(widgets) ? widgets : []) {
    const raw = typeof item === "string" ? item : item?.abilityId ?? item?.ability_id ?? item?.id;
    const id = String(raw ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Does a role template allow action on resource (by its declared resource patterns)? */
export function roleTemplateAllows(template, action, resource) {
  if (!template || template.revokedAt) return false;
  const actions = Array.isArray(template.actions) ? template.actions : [];
  if (!actions.includes("*") && !actions.includes(action)) return false;
  const resources = Array.isArray(template.resources) ? template.resources : [];
  return resources.some((pattern) => matchResource(pattern, resource));
}

/**
 * Effective templates for a user/agent principal:
 *   · group binding: template.groups ∩ user.groups
 *   · explicit assignment: assignments[{principalKind, principalId, roleId}]
 * Wildcard assignment principalId '*' applies to that kind.
 */
export function templatesForPrincipal({ principal, user, templates = [], assignments = [] } = {}) {
  const kind = String(principal?.kind ?? "").trim();
  const id = String(principal?.id ?? "").trim();
  const groups = Array.isArray(user?.groups) ? user.groups.map((g) => String(g)) : [];
  const assignedRoleIds = new Set();
  for (const a of Array.isArray(assignments) ? assignments : []) {
    if (!a || a.revokedAt) continue;
    if (String(a.principalKind ?? a.principal_kind ?? "") !== kind) continue;
    const pid = String(a.principalId ?? a.principal_id ?? "");
    if (pid === "*" || pid === id) assignedRoleIds.add(String(a.roleId ?? a.role_id ?? ""));
  }
  return (Array.isArray(templates) ? templates : []).filter((t) => {
    if (!t || t.revokedAt) return false;
    if (assignedRoleIds.has(String(t.id))) return true;
    const tg = Array.isArray(t.groups) ? t.groups.map((g) => String(g)) : [];
    return tg.length > 0 && groups.some((g) => tg.includes(g));
  });
}

/** Human-readable role labels for API responses. */
export function templateIds(templates) {
  return (Array.isArray(templates) ? templates : []).map((t) => String(t.id));
}

export const DEFAULT_ROLE_TEMPLATES = Object.freeze([
  {
    id: "viewer",
    name: "Viewer",
    description: "只读看板投影；不可编辑、发布或批量执行",
    actions: ["read", "call"],
    resources: ["dashboard:*", "ability:*"],
    groups: ["viewers", "viewer"],
  },
  {
    id: "reviewer",
    name: "Reviewer",
    description: "查看 + 提交提案/评测；不能发布共享模板",
    actions: ["read", "call", "update"],
    resources: ["dashboard:*", "ability:*"],
    groups: ["reviewers", "reviewer"],
  },
  {
    id: "approver",
    name: "Approver",
    description: "查看/编辑 + 发布或分享团队看板模板",
    actions: ["read", "call", "update", "create"],
    resources: ["dashboard:*", "ability:*"],
    groups: ["approvers", "approver"],
  },
  {
    id: "admin",
    name: "Admin",
    description: "看板与权限的全部动作（仍受显式 deny 与平台基线约束）",
    actions: ["read", "create", "update", "delete", "call"],
    resources: ["*"],
    groups: ["admins", "admin"],
  },
]);
