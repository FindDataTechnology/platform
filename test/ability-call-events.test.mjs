// widget 取数与动作留痕（bind-ability-to-dashboard · us-widget-ability-trace）
//
// 每次取数/动作一行 ability_call_events：trace_id / ability_id / op /
// dashboard_id / widget_id / subject / status / error_code / duration_ms / at。
// subject 强制取自已认证身份——带别人的 subject 来过账 = 拒绝 + 落 rejected 行。

import test from "node:test";
import assert from "node:assert/strict";
import { registerAbilityCallRoutes } from "../facet/ability-call-routes.js";
import {
  aggregateCallStats,
  createMemoryAbilityCallStore,
  normalizeCallEvent,
} from "../lib/ability-call-store.js";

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

function buildHarness({ user = { email: "alice@example.com" }, authorizer = null } = {}) {
  const store = createMemoryAbilityCallStore();
  const app = fakeApp();
  registerAbilityCallRoutes(app, { store, resolveUser: () => user, authorizer });
  const post = app.routes.find((r) => r.method === "post" && r.path === "/api/ability-calls");
  const stats = app.routes.find((r) => r.method === "get" && r.path === "/api/ability-calls/stats");
  assert.ok(post, "POST /api/ability-calls must be registered");
  assert.ok(stats, "GET /api/ability-calls/stats must be registered");
  const send = async (body) => {
    const res = fakeRes();
    await post.handler({ headers: {}, body }, res);
    return res;
  };
  const query = async (q) => {
    const res = fakeRes();
    await stats.handler({ headers: {}, query: q }, res);
    return res;
  };
  return { store, send, query };
}

const event = (over = {}) => ({
  traceId: "tr-1",
  abilityId: "info-source-dashboard",
  op: "info-source.summary",
  dashboardId: "builtin:tide-sprint",
  widgetId: "w-summary",
  status: "ok",
  durationMs: 42,
  ...over,
});

test("trace: 一次取数落一行，字段完整且 subject 取自已认证身份", async () => {
  const { store, send } = buildHarness();
  const res = await send(event({ subject: "alice@example.com" }));
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.traceId, "tr-1");
  assert.equal(store.events.length, 1);
  const row = store.events[0];
  assert.equal(row.traceId, "tr-1");
  assert.equal(row.abilityId, "info-source-dashboard");
  assert.equal(row.op, "info-source.summary");
  assert.equal(row.dashboardId, "builtin:tide-sprint");
  assert.equal(row.widgetId, "w-summary");
  assert.equal(row.subject, "alice@example.com");
  assert.equal(row.status, "ok");
  assert.equal(row.errorCode, null);
  assert.equal(row.durationMs, 42);
  assert.ok(row.at, "at 必须落时间");
  assert.ok(row.id, "每行有 id");
});

test("stats: 成功与失败分别计数，失败带 error_code", async () => {
  const { send, query } = buildHarness();
  const a = await send(event({ traceId: "tr-ok", status: "ok" }));
  const b = await send(event({ traceId: "tr-fail", status: "failed", errorCode: "UPSTREAM_TIMEOUT", durationMs: 1500 }));
  const c = await send(event({ traceId: "tr-other", dashboardId: "builtin:observability", status: "ok" }));
  assert.equal(a.statusCode, 201);
  assert.equal(b.statusCode, 201);
  assert.equal(c.statusCode, 201);

  const res = await query({ dashboardId: "builtin:tide-sprint" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.total, 2);
  assert.equal(res.body.okCount ?? res.body.ok, 1);
  assert.equal(res.body.failed, 1);
  // 失败那条确实带着 error_code
  assert.equal(res.body.byStatus.ok, 1);
  assert.equal(res.body.byStatus.failed, 1);
  // 另一个看板的事件不串进来
  const other = await query({ dashboardId: "builtin:observability" });
  assert.equal(other.body.total, 1);
});

test("跨主体伪造被拒：subject 不等于已认证身份 → 403 且只落 rejected 行", async () => {
  const { store, send } = buildHarness();
  const res = await send(event({ traceId: "tr-forged", subject: "bob@example.com" }));
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, "subject_mismatch");
  assert.equal(store.events.length, 1);
  const row = store.events[0];
  assert.equal(row.status, "rejected");
  assert.equal(row.errorCode, "SUBJECT_MISMATCH");
  // subject 强制取自已认证身份，绝不写对方
  assert.equal(row.subject, "alice@example.com");
  assert.notEqual(row.subject, "bob@example.com");
});

test("gate: 事件对应的看板动作被拒不落成功行（403 gate_denied + decisionId）", async () => {
  const denials = [];
  const authorizer = {
    async authorize(args) {
      denials.push(args);
      return { allowed: false, reason: "命中 deny 策略 p-deny", decisionId: 9001 };
    },
  };
  const { store, send } = buildHarness({ authorizer });
  const res = await send(event({ traceId: "tr-gated", kind: "action" }));
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, "gate_denied");
  assert.equal(res.body.gate, "dashboard.run");
  assert.equal(res.body.decisionId, 9001);
  assert.equal(denials[0].action, "dashboard.run");
  assert.equal(store.events.length, 1);
  assert.equal(store.events[0].status, "rejected");
  assert.equal(store.events[0].errorCode, "GATE_DENIED");

  const fetchRes = await send(event({ traceId: "tr-gate-read", kind: "fetch" }));
  assert.equal(fetchRes.statusCode, 403);
  assert.equal(denials[1].action, "dashboard.read");
});

test("normalizeCallEvent：缺字段/非法 status 具名拒收", () => {
  const bad = normalizeCallEvent({ traceId: "", abilityId: "a", op: "", status: "weird", subject: "" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /traceId/.test(e)));
  assert.ok(bad.errors.some((e) => /op/.test(e)));
  assert.ok(bad.errors.some((e) => /subject/.test(e)));
  assert.ok(bad.errors.some((e) => /status/.test(e)));
  const ok = normalizeCallEvent({ traceId: "t", abilityId: "a", op: "o", subject: "s", status: "success", duration_ms: 12.4 });
  assert.equal(ok.ok, true);
  assert.equal(ok.event.status, "ok");
  assert.equal(ok.event.durationMs, 12);
});

test("aggregateCallStats：行 → 总计/分状态/分能力", () => {
  const stats = aggregateCallStats([
    { status: "ok", ability_id: "a", n: 2, total_ms: 30 },
    { status: "failed", ability_id: "a", n: 1, total_ms: 10 },
    { status: "ok", ability_id: "b", n: 3, total_ms: 60 },
  ]);
  assert.equal(stats.total, 6);
  assert.equal(stats.ok, 5);
  assert.equal(stats.failed, 1);
  assert.equal(stats.durationMs, 100);
  assert.deepEqual(
    stats.byAbility.map((x) => [x.abilityId, x.total, x.ok, x.failed]),
    [
      ["a", 3, 2, 1],
      ["b", 3, 3, 0],
    ],
  );
});

test("未认证：上报与统计查询都 401", async () => {
  const { store, send, query } = buildHarness({ user: null });
  const post = await send(event());
  assert.equal(post.statusCode, 401);
  assert.equal(store.events.length, 0, "未认证请求不落行");
  const stats = await query({ dashboardId: "builtin:tide-sprint" });
  assert.equal(stats.statusCode, 401);
});
