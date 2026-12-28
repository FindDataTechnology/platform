// agent-rbac 运行时收编：规范业务动作映射 / 默认档 / 人类与 Agent 分流 / 权限面硬报警。
import assert from "node:assert/strict";
import test from "node:test";
import { matchBusinessRoute, businessRouteCatalog } from "../lib/rbac-wire.js";
import { aggregateSurface, surfaceAlarm, SURFACE_ALARM_CODE } from "../lib/rbac-surface-alarm.js";
import { rbacMiddleware, registerRbacRoutes, createRbacStore } from "../facet/rbac-routes.js";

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

// ── /api/rbac/decisions 过滤参数（us-rbac-live-revocation-audit A2）────────────
function captureRbacRoutes(store) {
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
    delete: (p, h) => routes.set(`DELETE ${p}`, h),
  };
  registerRbacRoutes(app, { resolveUser: (req) => req.user ?? null, store });
  return routes;
}

function routeReq({ method = "GET", path = "/", query = {}, params = {}, body, headers = {}, user = null } = {}) {
  const req = fakeReq({ method, path, headers, user });
  req.query = query;
  req.params = params;
  req.body = body;
  return req;
}

const ownerUser = { email: "owner@local" };

test("decisions: 主体过滤支持 agent:/user: 前缀消歧，裸 id 不限 kind，时间窗透传", async () => {
  let seen = null;
  const store = {
    listDecisions: async (args) => {
      seen = args;
      return [];
    },
  };
  const handler = captureRbacRoutes(store).get("GET /api/rbac/decisions");

  const res1 = fakeRes();
  await handler(routeReq({ path: "/api/rbac/decisions", query: { principal: "agent:legal-1" }, user: ownerUser }), res1);
  assert.deepEqual(seen, { principalId: "legal-1", principalKind: "agent", since: null, until: null, limit: undefined });
  assert.deepEqual(res1.body, { ok: true, decisions: [], count: 0 });

  // 裸 email 只按 principal_id 匹配（用户过滤框传的就是 email），不能收窄成 agent
  const res2 = fakeRes();
  await handler(routeReq({ path: "/api/rbac/decisions", query: { principal: "owner@local" }, user: ownerUser }), res2);
  assert.equal(seen.principalId, "owner@local");
  assert.equal(seen.principalKind, null);

  const res3 = fakeRes();
  await handler(
    routeReq({
      path: "/api/rbac/decisions",
      query: { principal: "user:owner@local", since: "2026-12-27T00:00:00Z", until: "2026-12-28T00:00:00Z", limit: "50" },
      user: ownerUser,
    }),
    res3,
  );
  assert.equal(seen.principalKind, "user");
  assert.equal(seen.principalId, "owner@local");
  assert.equal(seen.since, "2026-12-27T00:00:00.000Z");
  assert.equal(seen.until, "2026-12-28T00:00:00.000Z");
  assert.equal(seen.limit, "50");

  // 冒号前不是合法 kind 时不能把整串拆坏（按裸 id 原样匹配）
  const res4 = fakeRes();
  await handler(routeReq({ path: "/api/rbac/decisions", query: { principal: "weird:thing" }, user: ownerUser }), res4);
  assert.equal(seen.principalKind, null);
  assert.equal(seen.principalId, "weird:thing");
});

test("decisions: 非法时间串 400 且不落查询；空查询返回空数组", async () => {
  let calls = 0;
  const store = {
    listDecisions: async () => {
      calls++;
      return [];
    },
  };
  const handler = captureRbacRoutes(store).get("GET /api/rbac/decisions");

  const bad = fakeRes();
  await handler(routeReq({ path: "/api/rbac/decisions", query: { since: "not-a-time" }, user: ownerUser }), bad);
  assert.equal(bad.code, 400);
  assert.equal(bad.body.ok, false);
  assert.equal(calls, 0);

  const ok = fakeRes();
  await handler(routeReq({ path: "/api/rbac/decisions", query: {}, user: ownerUser }), ok);
  assert.equal(calls, 1);
  assert.deepEqual(ok.body, { ok: true, decisions: [], count: 0 });
});

test("store.listDecisions: 参数化拼过滤条件、按 at DESC,id DESC 稳定排序并回传 requestId", async () => {
  const calls = [];
  const at = new Date("2026-12-28T10:00:00Z");
  const store = createRbacStore({
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT * FROM rbac_decisions")) {
        return {
          rows: [
            {
              at,
              principal_kind: "agent",
              principal_id: "legal-1",
              team_id: null,
              action: "create",
              resource: "api:packs/publish",
              verdict: "default-deny",
              decision: false,
              enforced: true,
              policy_id: null,
              mode: "enforce",
              reason: "没有命中任何策略，走默认档",
              channel: "facet-api",
              request_id: "req-1",
            },
          ],
        };
      }
      return { rows: [] };
    },
  });

  const rows = await store.listDecisions({
    principalId: "legal-1",
    principalKind: "agent",
    since: "2026-12-27T00:00:00.000Z",
    until: "2026-12-28T00:00:00.000Z",
    limit: "999",
  });
  const filtered = calls.find((c) => c.sql.startsWith("SELECT * FROM rbac_decisions"));
  assert.match(
    filtered.sql,
    /WHERE principal_id = \$1 AND principal_kind = \$2 AND at >= \$3 AND at <= \$4 ORDER BY at DESC, id DESC LIMIT \$5$/,
  );
  assert.deepEqual(filtered.params, [
    "legal-1",
    "agent",
    "2026-12-27T00:00:00.000Z",
    "2026-12-28T00:00:00.000Z",
    500,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requestId, "req-1");
  assert.equal(rows[0].verdict, "default-deny");
  assert.equal(rows[0].at, "2026-12-28T10:00:00.000Z");

  calls.length = 0;
  await store.listDecisions();
  const all = calls.find((c) => c.sql.startsWith("SELECT * FROM rbac_decisions"));
  assert.equal(all.sql, "SELECT * FROM rbac_decisions ORDER BY at DESC, id DESC LIMIT $1");
  assert.deepEqual(all.params, [100]);
});

test("A1: 授权放行 → 撤销 → 同一标识下一请求即被拒，决策记录出现相反两条", async () => {
  const policies = new Map();
  const decisions = [];
  const store = {
    fallbackDefaultEffect: "deny",
    livePolicies: async () => [...policies.values()].filter((p) => !p.revokedAt),
    getDefaultEffect: async () => "deny",
    upsertPolicy: async (policy) => {
      const saved = { ...policy, revokedAt: null };
      policies.set(policy.id, saved);
      return saved;
    },
    revokePolicy: async (id) => {
      const p = policies.get(id);
      if (!p || p.revokedAt) return null;
      p.revokedAt = new Date().toISOString();
      return { ...p };
    },
    recordDecision: async (r) => {
      decisions.push(r);
    },
    listDecisions: async ({ principalId = null, principalKind = null, limit = 100 } = {}) => {
      const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
      return decisions
        .filter((d) => (!principalId || d.principalId === principalId) && (!principalKind || d.principalKind === principalKind))
        .slice()
        .reverse()
        .slice(0, capped);
    },
  };
  const routes = captureRbacRoutes(store);
  const resolveUser = (req) => req.user;

  const created = fakeRes();
  await routes.get("POST /api/rbac/policies")(
    routeReq({
      method: "POST",
      path: "/api/rbac/policies",
      body: {
        id: "pol-a1",
        principal: { kind: "agent", id: "audit-bot" },
        resource: "api:packs/publish",
        actions: ["create"],
        effect: "allow",
        mode: "enforce",
      },
      user: ownerUser,
    }),
    created,
  );
  assert.equal(created.code, 201);

  const mw = rbacMiddleware({ resolveUser, store, channel: "facet-api" });
  const agentHeaders = { "x-facet-agent-id": "audit-bot" };
  let reachedBefore = false;
  const before = fakeRes();
  await mw(routeReq({ method: "POST", path: "/api/packs", headers: agentHeaders }), before, () => {
    reachedBefore = true;
  });
  assert.equal(reachedBefore, true);
  assert.equal(before.headers["x-rbac-verdict"], "allow");

  const revoked = fakeRes();
  await routes.get("DELETE /api/rbac/policies/:id")(
    routeReq({ method: "DELETE", path: "/api/rbac/policies/pol-a1", params: { id: "pol-a1" }, user: ownerUser }),
    revoked,
  );
  assert.equal(revoked.code, 200);
  assert.ok(revoked.body.policy.revokedAt);

  let reachedAfter = false;
  const after = fakeRes();
  await mw(routeReq({ method: "POST", path: "/api/packs", headers: agentHeaders }), after, () => {
    reachedAfter = true;
  });
  assert.equal(reachedAfter, false);
  assert.equal(after.code, 403);
  assert.equal(after.body.code, "RBAC_DENIED");
  assert.equal(after.body.verdict, "default-deny");
  assert.equal(after.body.policyId, null);

  const listed = fakeRes();
  await routes.get("GET /api/rbac/decisions")(
    routeReq({ path: "/api/rbac/decisions", query: { principal: "agent:audit-bot" }, user: ownerUser }),
    listed,
  );
  assert.equal(listed.code, 200);
  assert.equal(listed.body.count, 2);
  const [latest, prev] = listed.body.decisions;
  assert.equal(latest.decision, false);
  assert.equal(latest.verdict, "default-deny");
  assert.equal(prev.decision, true);
  assert.equal(prev.verdict, "allow");
  assert.equal(prev.policyId, "pol-a1");
  assert.equal(prev.resource, "api:packs/publish");
  assert.equal(prev.action, "create");
  assert.ok(prev.at && typeof prev.reason === "string" && prev.reason.length > 0);
});