// 看板动作闸（bind-ability-to-dashboard · us-dashboard-action-rbac）
//
// dashboard.read / dashboard.run / dashboard.update_self / dashboard.publish /
// dashboard.evaluate 走 lib/rbac-decision.js 同一颗裁决点：deny 优先、未知
// fail-closed。拒绝 403 带 decisionId，且 rbac_decisions 留下一行。

import test from "node:test";
import assert from "node:assert/strict";
import { registerDashboardRoutes } from "../facet/dashboard-routes.js";
import {
  ACTIONS,
  CLOUD_ACCESS_ACTIONS,
  DASHBOARD_ACTIONS,
  KNOWN_ACTIONS,
  evaluate,
  validatePolicy,
} from "../lib/rbac-decision.js";

function fakeApp() {
  const routes = [];
  return {
    routes,
    get(path, handler) {
      routes.push({ method: "get", path, handler });
    },
    post(path, handler) {
      routes.push({ method: "post", path, handler });
    },
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

function fakeRbacStore(policies = []) {
  return {
    recorded: [],
    decisions: [],
    async listPolicies() {
      return policies;
    },
    async getDefaultEffect() {
      return "allow";
    },
    async recordDecision(record) {
      this.recorded.push(record);
      const id = 7000 + this.recorded.length;
      this.decisions.push({ id, ...record });
      return id;
    },
    async listRoleTemplates() {
      return [];
    },
    async listRoleAssignments() {
      return [];
    },
  };
}

function fakeDb() {
  return { isDbReady: () => false, listInstalledPacks: () => [] };
}

async function callAction({ policies = [], body, user = { email: "owner@local" } }) {
  const app = fakeApp();
  const rbacStore = fakeRbacStore(policies);
  registerDashboardRoutes(app, {
    resolveUser: () => user,
    db: fakeDb(),
    rbacStore,
  });
  const route = app.routes.find((r) => r.method === "post" && r.path === "/api/dashboards/actions");
  assert.ok(route, "POST /api/dashboards/actions must be registered");
  const res = fakeRes();
  await route.handler({ headers: {}, body }, res);
  return { res, rbacStore };
}

const userPolicy = (over = {}) => ({
  id: "p-1",
  principal: { kind: "user", id: "owner@local" },
  resource: "dashboard:*",
  actions: ["dashboard.read"],
  effect: "deny",
  mode: "enforce",
  ...over,
});

test("dashboard.read denied → 403 带 decisionId 且 rbac_decisions 留一行", async () => {
  const { res, rbacStore } = await callAction({
    policies: [userPolicy()],
    body: { dashboardKey: "builtin:tide-sprint", action: "read" },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, "dashboard_action_forbidden");
  assert.equal(res.body.action, "dashboard.read");
  assert.ok(res.body.decisionId, "403 必须带 decisionId");
  const row = rbacStore.recorded.at(-1);
  assert.equal(row.action, "dashboard.read");
  assert.equal(row.resource, "dashboard:builtin:tide-sprint");
  assert.equal(row.principalId, "owner@local");
  assert.equal(row.verdict, "deny");
  assert.equal(row.decision, false);
  // decisionId 与落库行 id 对得上
  assert.equal(res.body.decisionId, rbacStore.decisions.at(-1).id);
});

test("dashboard.run 有读无跑：允许读、拒绝跑并留 denial", async () => {
  const policies = [
    userPolicy({ id: "p-allow-read", effect: "allow", actions: ["dashboard.read"] }),
    userPolicy({ id: "p-deny-run", effect: "deny", actions: ["dashboard.run"] }),
  ];
  const read = await callAction({ policies, body: { dashboardKey: "builtin:tide-sprint", action: "read" } });
  assert.equal(read.res.statusCode, 200);
  assert.equal(read.res.body.allowed, true);
  assert.equal(read.res.body.action, "dashboard.read");

  const run = await callAction({ policies, body: { dashboardKey: "builtin:tide-sprint", action: "run" } });
  assert.equal(run.res.statusCode, 403);
  assert.equal(run.res.body.error, "dashboard_action_forbidden");
  assert.equal(run.res.body.action, "dashboard.run");
  assert.ok(run.res.body.decisionId);
  assert.equal(run.rbacStore.recorded.at(-1).action, "dashboard.run");
  assert.equal(run.rbacStore.recorded.at(-1).verdict, "deny");
});

test("unknown action 未知动词 fail-closed 并记录 unknown_action 原因", async () => {
  const { res, rbacStore } = await callAction({
    policies: [],
    body: { dashboardKey: "builtin:tide-sprint", action: "publish_v2" },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, "unknown_action");
  assert.equal(res.body.action, "dashboard.publish_v2");
  assert.match(res.body.reason, /unknown_action/);
  assert.ok(res.body.decisionId);
  assert.match(rbacStore.recorded.at(-1).reason, /unknown_action/);
  assert.equal(rbacStore.recorded.at(-1).verdict, "deny");
});

test("evaluate：五个看板动作都在已知动作集里，未知动作仍 fail-closed", () => {
  assert.deepEqual([...DASHBOARD_ACTIONS], [
    "dashboard.read",
    "dashboard.run",
    "dashboard.update_self",
    "dashboard.publish",
    "dashboard.evaluate",
  ]);
  // 通用五动词保持原样（前端下拉据此渲染），看板动作是追加的一层
  assert.deepEqual([...ACTIONS], ["read", "create", "update", "delete", "call"]);
  // 看板五动作 + 云端访问十二动作都进同一颗裁决点，未知动作仍然 fail-closed。
  // 动作集只会因为新面（如 2027-01-02 cred 密文库）追加而变大，所以这里不钉死总数——
  // 钉死的后果是别处加动作时这条测试先红，逼人改数字（改数字不产生任何保护）。
  // 真正的棘轮是下面三条：不重复、每组动作都认得、未知动作 fail-closed。
  assert.equal(new Set(KNOWN_ACTIONS).size, KNOWN_ACTIONS.length, "已知动作集不能有重复项");
  assert.ok(KNOWN_ACTIONS.length >= 22, `已知动作集只增不减，实际 ${KNOWN_ACTIONS.length}`);
  for (const action of [...DASHBOARD_ACTIONS, ...CLOUD_ACCESS_ACTIONS]) {
    const verdict = evaluate({ principal: { kind: "user", id: "u" }, action, resource: "dashboard:x", policies: [] });
    assert.equal(verdict.verdict, "default-allow", `${action} 应是已知动作`);
  }
  const unknown = evaluate({ principal: { kind: "user", id: "u" }, action: "dashboard.publish_v2", resource: "dashboard:x", policies: [] });
  assert.equal(unknown.verdict, "deny");
  assert.equal(unknown.decision, false);
  assert.equal(unknown.enforced, true);
  assert.match(unknown.reason, /unknown_action/);
});

test("validatePolicy 接受看板动作、拒绝未知动作", () => {
  const ok = validatePolicy({
    id: "p-ok",
    principal: { kind: "user", id: "owner@local" },
    resource: "dashboard:*",
    actions: ["dashboard.read", "dashboard.run"],
    effect: "allow",
  });
  assert.equal(ok.ok, true, ok.errors.join("; "));
  const bad = validatePolicy({
    id: "p-bad",
    principal: { kind: "user", id: "owner@local" },
    resource: "dashboard:*",
    actions: ["dashboard.publish_v2"],
    effect: "allow",
  });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(), /未知 action：dashboard\.publish_v2/);
});

test("未认证 POST /api/dashboards/actions → 401", async () => {
  const { res, rbacStore } = await callAction({
    user: null,
    body: { dashboardKey: "builtin:tide-sprint", action: "read" },
  });
  assert.equal(res.statusCode, 401);
  assert.equal(rbacStore.recorded.length, 0, "未认证请求不该写 rbac_decisions");
});
