import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ROLE_TEMPLATES,
  dashboardGroupsAllow,
  dashboardResourceKey,
  personalDashboardResource,
  teamDashboardResource,
  templatesForPrincipal,
} from "../lib/dashboard-rbac.js";
import { createDashboardAuthorizer } from "./dashboard-rbac.js";
import { registerWorkbenchRoutes } from "./workbench-routes.js";

function fakeApp() {
  const routes = [];
  const add = (method, path, handler) => routes.push({ method, path, handler });
  return { routes, get: (p, h) => add("get", p, h), put: (p, h) => add("put", p, h), post: (p, h) => add("post", p, h), delete: (p, h) => add("delete", p, h) };
}
function fakeRes() {
  return { statusCode: 200, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, setHeader(k, v) { this.headers[k] = v; return this; }, json(b) { this.body = b; return this; } };
}
function findRoute(app, method, pathSuffix) {
  return app.routes.find((r) => r.method === method && r.path.endsWith(pathSuffix));
}

test("dashboard resource keys and group gates are pure and stable", () => {
  assert.equal(dashboardResourceKey({ key: "pack:alpha" }), "dashboard:pack:alpha");
  assert.equal(dashboardResourceKey("builtin:observability"), "dashboard:builtin:observability");
  assert.equal(personalDashboardResource({ kind: "user", id: "u@example.com" }), "dashboard:self:user:u@example.com");
  assert.equal(teamDashboardResource("team-a"), "dashboard:team:team-a");
  assert.equal(dashboardGroupsAllow({ requiredGroups: ["analysts"] }, { groups: ["analysts"] }), true);
  assert.equal(dashboardGroupsAllow({ requiredGroups: ["analysts"] }, { groups: ["viewers"] }), false);
  assert.equal(dashboardGroupsAllow({}, { groups: [] }), true);
  assert.equal(templatesForPrincipal({
    principal: { kind: "user", id: "u@example.com" }, user: { groups: ["approvers"] }, templates: DEFAULT_ROLE_TEMPLATES, assignments: [],
  }).map((t) => t.id).join(","), "approver");
});

function fakeRbacStore() {
  return {
    recorded: [],
    async listPolicies() { return []; },
    async getDefaultEffect() { return "allow"; },
    async recordDecision(d) { this.recorded.push(d); },
    async listRoleTemplates() { return DEFAULT_ROLE_TEMPLATES.map((t) => ({ ...t })); },
    async listRoleAssignments() { return []; },
  };
}

function fakeWorkbenchStore() {
  const map = new Map();
  const templates = [];
  return {
    async listWorkbenches({ principalId, deskId }) { return [...map.values()].filter((w) => w.principalId === principalId && w.deskId === deskId); },
    async getWorkbench({ principalId, deskId, dashboardId }) { return map.get(`${principalId}:${deskId}:${dashboardId}`) ?? null; },
    async saveWorkbench(w) {
      const old = map.get(`${w.principalId}:${w.deskId}:${w.dashboardId}`);
      const saved = { ...w, version: (old?.version ?? 0) + 1, principalKind: "user" };
      map.set(`${w.principalId}:${w.deskId}:${w.dashboardId}`, saved);
      return saved;
    },
    async listVersions() { return []; },
    async listEvents() { return []; },
    async listTemplates() { return templates; },
    async publishTemplate(t) { const out = { ...t, version: 1 }; templates.push(out); return out; },
  };
}

function fakeDb() { return { isDbReady: () => true, listInstalledPacks: () => [] }; }

test("dashboard authorizer enforces requiredGroups and separates publish from personal edit", async () => {
  const store = fakeRbacStore();
  const auth = createDashboardAuthorizer({ store });
  const resolveUser = () => ({ email: "u@example.com", groups: ["viewers"] });
  const req = { headers: {} };
  const readOpen = await auth.authorize({ req, resolveUser, action: "read", resource: "dashboard:builtin:observability" });
  assert.equal(readOpen.allowed, true);
  const deniedGroup = await auth.authorize({
    req, resolveUser, action: "read", resource: "dashboard:pack:secret",
    dashboard: { key: "pack:secret", requiredGroups: ["analysts"] },
  });
  assert.equal(deniedGroup.allowed, false);
  assert.equal(deniedGroup.reason, "required_groups_not_met");
  const publishDenied = await auth.authorize({
    req, resolveUser: () => ({ email: "u@example.com", groups: ["viewers"] }),
    action: "create", resource: "dashboard:team:t1", defaultEffect: "deny", useRoleTemplates: true,
  });
  assert.equal(publishDenied.allowed, false);
  const publishOk = await auth.authorize({
    req, resolveUser: () => ({ email: "a@example.com", groups: ["approvers"] }),
    action: "create", resource: "dashboard:team:t1", defaultEffect: "deny", useRoleTemplates: true,
  });
  assert.equal(publishOk.allowed, true);
  assert.equal(publishOk.templateId, "approver");
});

test("personal workbench routes list scoped catalog, reject unknown refs, and gate publish", async () => {
  const rbacStore = fakeRbacStore();
  const wbStore = fakeWorkbenchStore();
  const app = fakeApp();
  const user = { email: "u@example.com", groups: ["viewers"] };
  const resolveUser = () => user;
  registerWorkbenchRoutes(app, {
    resolveUser, rbacStore, workbenchStore: wbStore, dbImpl: fakeDb(), webDist: "/nonexistent",
    builtins: [{ id: "observability", title: "Observability", href: "/observability.html", kind: "static" }],
    adminGroups: ["owners"],
  });
  const req = (extra = {}) => ({ headers: {}, query: {}, params: {}, body: {}, get() {}, ...extra });

  const listRes = fakeRes();
  await findRoute(app, "get", "/api/workbench").handler(req(), listRes);
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.body.ok, true);
  assert.ok(listRes.body.catalog.dashboards.some((d) => d.id === "observability"));

  const putRes = fakeRes();
  await findRoute(app, "put", "/api/workbench/:dashboardId").handler(req({
    params: { dashboardId: "my-board" },
    body: { title: "My board", selectedAbilities: ["not-visible"], dashboardRefs: [] },
  }), putRes);
  assert.equal(putRes.statusCode, 403);
  assert.equal(putRes.body.error, "ability_reference_denied_or_unknown");

  const saveRes = fakeRes();
  await findRoute(app, "put", "/api/workbench/:dashboardId").handler(req({
    params: { dashboardId: "my-board" },
    body: { title: "My board", selectedAbilities: [], dashboardRefs: ["builtin:observability"] },
  }), saveRes);
  assert.equal(saveRes.statusCode, 200);
  assert.equal(saveRes.body.workbench.version, 1);

  const publishDenied = fakeRes();
  await findRoute(app, "post", "/api/workbench/:dashboardId/publish").handler(req({
    params: { dashboardId: "my-board" }, body: { templateId: "team-board" },
  }), publishDenied);
  assert.equal(publishDenied.statusCode, 403);
  assert.equal(publishDenied.body.error, "dashboard_publish_forbidden");

  user.groups = ["approvers"];
  const publishOk = fakeRes();
  await findRoute(app, "post", "/api/workbench/:dashboardId/publish").handler(req({
    params: { dashboardId: "my-board" }, body: { templateId: "team-board" },
  }), publishOk);
  assert.equal(publishOk.statusCode, 200);
  assert.equal(publishOk.body.template.id, "team-board");
});
