// agent-rbac 运行时收编：规范业务动作映射 / 默认档 / 人类与 Agent 分流 / 权限面硬报警。
import assert from "node:assert/strict";
import test from "node:test";
import { matchBusinessRoute, businessRouteCatalog } from "../lib/rbac-wire.js";
import { aggregateSurface, surfaceAlarm, SURFACE_ALARM_CODE } from "../lib/rbac-surface-alarm.js";
import { rbacMiddleware } from "../facet/rbac-routes.js";

function fakeRes() {
  return {
    code: 200,
    headers: {},
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    set(k, v) {
      this.headers[k] = v;
      return this;
    },
  };
}

function fakeReq({ method = "POST", path = "/api/packs", headers = {}, user = null } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    path,
    get: (h) => lower[String(h).toLowerCase()] ?? undefined,
    user,
  };
}

function fakeStore({ policies = [], defaultEffect = "deny" } = {}) {
  const store = {
    fallbackDefaultEffect: defaultEffect,
    decisions: [],
    livePolicies: async () => policies,
    getDefaultEffect: async () => defaultEffect,
    recordDecision: async (r) => {
      store.decisions.push(r);
    },
  };
  return store;
}

const agentHeaders = { "x-facet-agent-id": "impl-1" };
const resolveUser = (req) => req.user;

test("wire: 业务写路由映射到稳定的 api:<service>/<action>", () => {
  assert.equal(matchBusinessRoute("POST", "/api/packs").resource, "api:packs/publish");
  assert.equal(matchBusinessRoute("POST", "/api/packs/p1/versions/v2/deploy").resource, "api:packs/deploy");
  assert.equal(matchBusinessRoute("POST", "/api/acp-chat/sessions").resource, "api:acp-chat/session-create");
  assert.equal(matchBusinessRoute("POST", "/api/acp-chat/sessions/s1/turn").resource, "api:acp-chat/turn");
  assert.equal(matchBusinessRoute("POST", "/api/acp-chat/sessions/s1/turn").rbacAction, "update");
  assert.equal(matchBusinessRoute("POST", "/api/acp-chat/workspace/entry/delete").rbacAction, "delete");
  assert.equal(matchBusinessRoute("POST", "/api/acp-chat/workspace/exec").resource, "api:acp-chat/exec");
  assert.equal(matchBusinessRoute("DELETE", "/api/acp-chat/sessions/s1").resource, "api:acp-chat/session-delete");
  assert.equal(matchBusinessRoute("GET", "/api/packs"), null);
  assert.equal(matchBusinessRoute("POST", "/api/unknown/thing"), null);
  const catalog = businessRouteCatalog();
  assert.ok(catalog.length > 0);
  assert.ok(catalog.every((r) => r.resource.startsWith("api:")));
});

test("surface alarm: 跑过回合却无权限请求面才报警，未观察不算", () => {
  const unobserved = { harness: "claude-code", sawPermissionRequest: null, enforced: false };
  assert.equal(surfaceAlarm({ sessionId: "s0", status: unobserved }), null);
  const unenforced = { harness: "doubao", sawPermissionRequest: false, enforced: false, reason: "工具/目录限制未生效（无权限请求面）" };
  const alarm = surfaceAlarm({ sessionId: "s1", status: unenforced });
  assert.equal(alarm.code, SURFACE_ALARM_CODE);
  assert.equal(alarm.sessionId, "s1");
  const agg = aggregateSurface([
    { id: "s0", rbac: unobserved },
    { id: "s1", rbac: unenforced },
    { id: "s2", rbac: { harness: "x", sawPermissionRequest: true, enforced: true } },
  ]);
  assert.equal(agg.ok, false);
  assert.equal(agg.unenforced, 1);
  assert.equal(agg.enforced, 1);
  assert.equal(agg.unobserved, 1);
  assert.equal(agg.alarms[0].sessionId, "s1");
  assert.equal(aggregateSurface([{ id: "s2", rbac: { sawPermissionRequest: true, enforced: true } }]).ok, true);
});

test("middleware: Agent 未授权在默认拒绝档被拦，记录走规范资源", async () => {
  const store = fakeStore({ defaultEffect: "deny" });
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const req = fakeReq({ method: "POST", path: "/api/acp-chat/sessions/abc/turn", headers: agentHeaders });
  const res = fakeRes();
  let nextCalled = false;
  await mw(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(res.code, 403);
  assert.equal(res.body.code, "RBAC_DENIED");
  assert.equal(res.body.resource, "api:acp-chat/turn");
  assert.equal(res.body.verdict, "default-deny");
  assert.equal(store.decisions.length, 1);
  assert.equal(store.decisions[0].enforced, true);
  assert.equal(store.decisions[0].resource, "api:acp-chat/turn");
});

test("middleware: Agent 命中 allow 策略（规范动作）放行并回写 x-rbac-resource", async () => {
  const store = fakeStore({
    defaultEffect: "deny",
    policies: [
      {
        id: "allow-turn",
        principal: { kind: "agent", id: "impl-1" },
        resource: "api:acp-chat/turn",
        actions: ["create", "update"],
        effect: "allow",
        mode: "enforce",
      },
    ],
  });
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const req = fakeReq({ method: "POST", path: "/api/acp-chat/sessions/abc/turn", headers: agentHeaders });
  const res = fakeRes();
  let nextCalled = false;
  await mw(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(res.headers["x-rbac-verdict"], "allow");
  assert.equal(res.headers["x-rbac-resource"], "api:acp-chat/turn");
});

test("middleware: 全局档位切回 allow 时未授权 Agent 放行", async () => {
  const store = fakeStore({ defaultEffect: "allow" });
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const res = fakeRes();
  let nextCalled = false;
  await mw(fakeReq({ method: "POST", path: "/api/packs", headers: agentHeaders }), res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(res.headers["x-rbac-verdict"], "default-allow");
});

test("middleware: 人类账号沿用默认放行（即使全局档是拒绝），显式 deny 仍能拦", async () => {
  const store = fakeStore({ defaultEffect: "deny" });
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const userReq = fakeReq({ method: "POST", path: "/api/packs", user: { email: "alice@example.com" } });
  const res = fakeRes();
  let nextCalled = false;
  await mw(userReq, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(res.headers["x-rbac-verdict"], "default-allow");

  const denyStore = fakeStore({
    defaultEffect: "deny",
    policies: [
      {
        id: "deny-alice",
        principal: { kind: "user", id: "alice@example.com" },
        resource: "api:packs/publish",
        actions: ["create"],
        effect: "deny",
        mode: "enforce",
      },
    ],
  });
  const mw2 = rbacMiddleware({ resolveUser, store: denyStore, channel: "facet-api" });
  const res2 = fakeRes();
  let next2 = false;
  await mw2(fakeReq({ method: "POST", path: "/api/packs", user: { email: "alice@example.com" } }), res2, () => {
    next2 = true;
  });
  assert.equal(next2, false);
  assert.equal(res2.code, 403);
  assert.equal(res2.body.policyId, "deny-alice");
});

test("middleware: 匿名/无主体请求不在这里判死（交给各路由鉴权 401）", async () => {
  const store = fakeStore({ defaultEffect: "deny" });
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const res = fakeRes();
  let nextCalled = false;
  await mw(fakeReq({ method: "POST", path: "/api/packs" }), res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(store.decisions.length, 0);
});

test("middleware: 策略读面失败时按 fallback 档并在 reason 里写明降级", async () => {
  const store = fakeStore({ defaultEffect: "deny" });
  store.livePolicies = async () => {
    throw new Error("pg down");
  };
  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api", onError: () => {} });
  const res = fakeRes();
  let nextCalled = false;
  await mw(fakeReq({ method: "POST", path: "/api/packs", headers: agentHeaders }), res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(res.code, 403);
  assert.match(store.decisions[0].reason, /策略读面降级/);
  assert.equal(store.decisions[0].verdict, "default-deny");
});