// ── Runtime dashboard authorizer (composite resource gate) ──────────────────
//
// Wraps lib/rbac-decision.evaluate with dashboard-specific semantics:
//   · declarative requiredGroups gate runs first (fail-closed);
//   · resource gate: dashboard:<key> read/update/call;
//   · widget gate: ability:<id> call — evaluated separately, never inherited;
//   · publish gate: default effect = deny + role templates (approver/admin);
//   · every explicit decision / denial lands in rbac_decisions.

import { decisionRecord, evaluate } from "../lib/rbac-decision.js";
import {
  dashboardGroupsAllow,
  dashboardResourceKey,
  personalDashboardResource,
  roleTemplateAllows,
  teamDashboardResource,
  templatesForPrincipal,
} from "../lib/dashboard-rbac.js";
import { principalFromRequest } from "./rbac-routes.js";

function principalContext(principal) {
  return principal ? { kind: principal.kind, id: principal.id, ...(principal.teamId ? { teamId: principal.teamId } : {}) } : null;
}

export function createDashboardAuthorizer({ store = null, channel = "facet-dashboard" } = {}) {
  async function record(result, { requestId = null } = {}) {
    if (!store || typeof store.recordDecision !== "function") return null;
    try {
      const id = await Promise.resolve(
        store.recordDecision(decisionRecord(result, { channel, requestId })),
      ).catch(() => null);
      return id ?? null;
    } catch {
      // audit writes must never take down the request path
      return null;
    }
  }

  async function loadPolicies() {
    if (!store || typeof store.listPolicies !== "function") return [];
    return await store.listPolicies();
  }

  async function defaultEffectFor(principal, override) {
    if (override === "allow" || override === "deny") return override;
    if (principal?.kind === "user") return "allow";
    if (store && typeof store.getDefaultEffect === "function") {
      try {
        const v = await store.getDefaultEffect();
        if (v === "allow" || v === "deny") return v;
      } catch {
        return "deny";
      }
    }
    return "deny";
  }

  function evaluateOne({ principal, user, policies, action, resource, defaultEffect, context, dashboard }) {
    if (dashboard && !dashboardGroupsAllow(dashboard, user)) {
      return {
        principal,
        action,
        resource,
        verdict: "deny",
        decision: false,
        enforced: true,
        matched: true,
        policyId: null,
        mode: "enforce",
        reason: "required_groups_not_met",
      };
    }
    return evaluate({
      principal,
      action,
      resource,
      policies,
      defaultEffect,
      context: {
        args: context?.args && typeof context.args === "object" ? context.args : {},
        resource: { id: resource, ...(context?.resource || {}) },
        principal,
        env: {},
        meta: { channel, ...(context?.meta || {}) },
      },
    });
  }

  async function applyTemplates({ principal, user, action, resource, templateAction, templateResource }) {
    if (!store || typeof store.listRoleTemplates !== "function") return null;
    let templates = [];
    let assignments = [];
    try {
      templates = await store.listRoleTemplates();
      assignments = typeof store.listRoleAssignments === "function" ? await store.listRoleAssignments() : [];
    } catch {
      return null;
    }
    const effective = templatesForPrincipal({ principal, user, templates, assignments });
    const hit = effective.find((t) => roleTemplateAllows(t, templateAction ?? action, templateResource ?? resource));
    return hit ? { template: hit, effectiveIds: effective.map((t) => t.id) } : { template: null, effectiveIds: effective.map((t) => t.id) };
  }

  /**
   * Authorize one action for the request principal.
   * Returns { allowed, principal, user, resource, action, verdict, reason, templateId }.
   */
  async function authorize({
    req,
    resolveUser,
    action = "read",
    resource,
    dashboard = null,
    defaultEffect = null,
    context = null,
    useRoleTemplates = false,
    templateAction = null,
    templateResource = null,
    audit = true,
    requestId = req?.headers?.["x-request-id"] ?? null,
  } = {}) {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const principal = principalFromRequest(req, resolveUser);
    if (req?.rbacIdentityError) {
      return { allowed: false, principal: principalContext(principal), user: null, resource, action, verdict: "deny", reason: "invalid_identity", status: 401 };
    }
    if (!principal || !user) {
      return { allowed: false, principal: principalContext(principal), user: null, resource, action, verdict: "deny", reason: "unauthenticated", status: 401 };
    }
    let policies;
    try {
      policies = await loadPolicies();
    } catch {
      const denied = { principal, action, resource, verdict: "deny", decision: false, enforced: true, matched: false, policyId: null, mode: "enforce", reason: "rbac_store_unavailable" };
      if (audit) await record(denied, { requestId });
      return { allowed: false, principal: principalContext(principal), user, resource, action, verdict: "deny", reason: "rbac_store_unavailable", status: 503 };
    }
    const effDefault = await defaultEffectFor(principal, defaultEffect);
    const result = evaluateOne({ principal, user, policies, action, resource, defaultEffect: effDefault, context, dashboard });
    let allowed = result.decision === true;
    let templateId = null;
    let verdict = result.verdict;
    let reason = result.reason;
    let decisionId = null;

    if (!allowed && result.verdict === "default-deny" && useRoleTemplates && principal.kind === "user") {
      const tr = await applyTemplates({ principal, user, action, resource, templateAction, templateResource });
      if (tr?.template) {
        allowed = true;
        templateId = tr.template.id;
        verdict = "role-template-allow";
        reason = `role template ${tr.template.id} allow`;
      }
    }
    const finalResult = {
      ...result,
      decision: allowed,
      verdict,
      reason,
      enforced: true,
      ...(templateId ? { policyId: `role-template:${templateId}` } : {}),
    };
    if (audit && (result.matched || !allowed || result.verdict !== "default-allow")) {
      decisionId = await record(finalResult, { requestId });
    }
    return {
      allowed,
      principal: principalContext(principal),
      user,
      resource,
      action,
      verdict,
      reason,
      enforced: true,
      policyId: finalResult.policyId ?? null,
      templateId,
      matched: result.matched === true,
      // rbac_decisions 里那一行的 id：拒绝响应据此给出 decisionId。
      decisionId,
    };
  }

  /** Filter a dashboard catalog for the request principal (mount gate). */
  async function filterDashboards({ req, resolveUser, dashboards = [], requestId = req?.headers?.["x-request-id"] ?? null } = {}) {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const principal = principalFromRequest(req, resolveUser);
    const list = Array.isArray(dashboards) ? dashboards : [];
    if (!principal || !user) {
      return { dashboards: [], omitted: list.length, reason: "unauthenticated" };
    }
    let policies;
    try {
      policies = await loadPolicies();
    } catch {
      return { dashboards: [], omitted: list.length, reason: "rbac_store_unavailable" };
    }
    const effDefault = await defaultEffectFor(principal);
    const allowed = [];
    const denied = [];
    for (const dashboard of list) {
      const resource = dashboardResourceKey(dashboard);
      const result = evaluateOne({ principal, user, policies, action: "read", resource, defaultEffect: effDefault, dashboard });
      if (result.decision === true) {
        allowed.push(dashboard);
        if (result.matched) await record(result, { requestId });
      } else {
        denied.push({ key: dashboard?.key ?? null, reason: result.reason, resource });
        await record(result, { requestId });
      }
    }
    return { dashboards: allowed, omitted: denied.length, denied };
  }

  /** Filter arbitrary resource items (e.g. ability catalog refs) for a principal. */
  async function filterItems({ req, resolveUser, items = [], resourceOf, action = "read" } = {}) {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const principal = principalFromRequest(req, resolveUser);
    const list = Array.isArray(items) ? items : [];
    if (!principal || !user) return { items: [], omitted: list.length, reason: "unauthenticated" };
    let policies;
    try {
      policies = await loadPolicies();
    } catch {
      return { items: [], omitted: list.length, reason: "rbac_store_unavailable" };
    }
    const effDefault = await defaultEffectFor(principal);
    const allowed = [];
    let omitted = 0;
    for (const item of list) {
      const resource = typeof resourceOf === "function" ? resourceOf(item) : `ability:${String(item?.id ?? item ?? "").trim()}`;
      const result = evaluateOne({ principal, user, policies, action, resource, defaultEffect: effDefault });
      if (result.decision === true) allowed.push(item);
      else omitted += 1;
    }
    return { items: allowed, omitted };
  }

  return {
    authorize,
    filterDashboards,
    filterItems,
    personalDashboardResource,
    teamDashboardResource,
    dashboardResourceKey,
  };
}

/** Build per-widget authorization results for a dashboard run request. */
export async function authorizeWidgets({ authorizer, req, resolveUser, widgets = [], requestId = null }) {
  const out = [];
  for (const w of Array.isArray(widgets) ? widgets : []) {
    const abilityId = String(w?.abilityId ?? w?.ability_id ?? w ?? "").trim();
    if (!abilityId) continue;
    const resource = `ability:${abilityId}`;
    const auth = await authorizer.authorize({
      req,
      resolveUser,
      action: "call",
      resource,
      context: { args: { dashboard: true }, resource: { kind: "dashboard_widget", abilityId } },
      audit: true,
      requestId,
    });
    out.push({ abilityId, resource, allowed: auth.allowed === true, verdict: auth.verdict, reason: auth.reason, policyId: auth.policyId ?? null });
  }
  return out;
}
