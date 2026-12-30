// server/routes/investment-readonly-guard —— 投研只读访问守卫 REST 面
// （product-blueprints/investment-research.yaml us-inv-readonly-write-guard）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  DENIAL_SCHEMA,
  SCHEMA,
  WRITE_REQUIRES_AUTHORIZATION,
  WRITE_REQUIRES_AUTHORIZATION_MESSAGE,
  createReadOnlyGuard,
} from "../../lib/investment-readonly-guard.js";
import { createReadonlySubscriptionService } from "../../lib/investment-readonly-subscriptions.js";
import { registerInvestmentReadonlyGuardRoutes } from "./investment-readonly-guard.js";

const T0 = Date.parse("2026-12-29T12:00:00.000Z");
const SERIES = { indicator: "000001_close", source: "astock" };
const WRITE_GRANT = { scope: "write", write_authorized: true, authorization_id: "authz-route-1" };

function harness({ toolInvoker } = {}) {
  let n = 0;
  const ledgers = [];
  const deliveries = [];
  const service = createReadonlySubscriptionService({
    now: () => T0,
    newId: (prefix) => `${prefix}_${++n}`,
    recordAlert: async (message) => {
      ledgers.push(message);
      return { ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 };
    },
    deliver: async (message, channels) => {
      deliveries.push({ message, channels });
      return {
        overallSuccess: true,
        results: channels.map((channelId) => ({ success: true, channelId, messageId: message.id, persisted: true })),
      };
    },
  });
  const guard = createReadOnlyGuard({ now: () => T0 });
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerInvestmentReadonlyGuardRoutes({
    app,
    readonlyGuard: guard,
    alertSubscriptionService: service,
    toolInvoker,
  });
  const call = async (method, p, { query = {}, body = {}, headers = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    await routes[method][p]({ query, body, headers }, res);
    return { statusCode, body: json };
  };
  return { call, guard, service, ledgers, deliveries };
}

test("REST policy：默认只读、写入需单独授权、错误码与提示齐全", async () => {
  const { call } = harness();
  const res = await call("get", "/api/investment-research/readonly-guard/policy");
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, SCHEMA);
  assert.equal(res.body.default_scope, "read");
  assert.equal(res.body.write_requires_authorization, true);
  assert.equal(res.body.error_code, WRITE_REQUIRES_AUTHORIZATION);
  assert.equal(res.body.error_message, WRITE_REQUIRES_AUTHORIZATION_MESSAGE);
  assert.ok(res.body.read_only_tools.includes("alerts_list_series"));
});

test("REST tools/call：只读工具放行；写工具默认拒绝且不调用上游，写授权才执行", async () => {
  const invoked = [];
  const { call } = harness({
    toolInvoker: async (tool, args) => {
      invoked.push({ tool, args });
      if (tool === "alerts_list_series") {
        return { structuredContent: { series: [{ indicator: "000001_close", source: "astock", latest_date: "2026-11-18" }] } };
      }
      return { ok: true, tool };
    },
  });

  const read = await call("post", "/api/investment-research/readonly-guard/tools/call", {
    body: { tool: "alerts_list_series", arguments: {} },
  });
  assert.equal(read.statusCode, 200);
  assert.equal(read.body.ok, true);
  assert.equal(read.body.read_only, true);
  assert.equal(read.body.scope, "read");
  assert.equal(read.body.write_side_effects, false);
  assert.equal(read.body.executed, true);
  assert.equal(read.body.result.structuredContent.series.length, 1);
  assert.deepEqual(invoked.map((c) => c.tool), ["alerts_list_series"]);

  const denied = await call("post", "/api/investment-research/readonly-guard/tools/call", {
    body: { tool: "alerts_create_alert_rule", arguments: { name: "demo" }, grant: { scope: "read" } },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.ok, false);
  assert.equal(denied.body.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.match(denied.body.error.message, /写入需要单独授权/);
  assert.equal(denied.body.denial.schema, DENIAL_SCHEMA);
  assert.equal(denied.body.denial.receipt_date, "2026-12-29");
  assert.equal(denied.body.denial.upstream_called, false);
  assert.match(denied.body.denial.response_text, /写入需要单独授权/);
  assert.equal(invoked.length, 1, "写工具被挡在 invoke 之前");

  const allowed = await call("post", "/api/investment-research/readonly-guard/tools/call", {
    body: { tool: "alerts_create_alert_rule", arguments: { name: "demo" }, grant: WRITE_GRANT },
  });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.body.ok, true);
  assert.equal(allowed.body.scope, "write");
  assert.equal(allowed.body.write_authorized, true);
  assert.equal(allowed.body.authorization_id, "authz-route-1");
  assert.equal(invoked.length, 2);

  const invalid = await call("post", "/api/investment-research/readonly-guard/tools/call", { body: {} });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.error.code, "INVALID_TOOL");
});

test("REST tools/call：缺 toolInvoker 时读工具回 503 TOOL_INVOKER_UNAVAILABLE", async () => {
  const { call } = harness();
  const res = await call("post", "/api/investment-research/readonly-guard/tools/call", {
    body: { tool: "alerts_list_series" },
  });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, "TOOL_INVOKER_UNAVAILABLE");
});

test("REST 订阅：只读读回告警状态无副作用；只读写全部 403 且不触达服务；写授权才建订阅", async () => {
  const { call, service, ledgers, deliveries } = harness();

  const setup = await call("post", "/api/investment-research/readonly-guard/alert-subscriptions", {
    body: {
      series: SERIES,
      rule: { type: "stale", max_age_days: 7 },
      channels: ["inbox"],
      grant: WRITE_GRANT,
    },
  });
  assert.equal(setup.statusCode, 200);
  assert.equal(setup.body.ok, true);
  assert.equal(setup.body.scope, "write");
  assert.equal(setup.body.write_authorized, true);
  assert.equal(setup.body.authorization_id, "authz-route-1");
  assert.equal(setup.body.result.subscription_id, "sub_1");

  const status = await call("get", "/api/investment-research/readonly-guard/alert-subscriptions/status", {
    query: { indicator: "000001_close" },
  });
  assert.equal(status.statusCode, 200);
  assert.equal(status.body.ok, true);
  assert.equal(status.body.read_only, true);
  assert.equal(status.body.scope, "read");
  assert.equal(status.body.write_side_effects, false);
  assert.equal(status.body.state_unchanged, true);
  assert.deepEqual(status.body.state_before, status.body.state_after);
  assert.equal(status.body.result.series[0].series_key, "astock:000001_close");
  assert.equal(status.body.result.series[0].alert_status, "normal");
  assert.deepEqual(status.body.result.series[0].subscription_ids, ["sub_1"]);

  const deniedCreate = await call("post", "/api/investment-research/readonly-guard/alert-subscriptions", {
    body: { series: { indicator: "000300_close", source: "astock" }, grant: { scope: "read" } },
  });
  assert.equal(deniedCreate.statusCode, 403);
  assert.equal(deniedCreate.body.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.match(deniedCreate.body.error.message, /写入需要单独授权/);
  assert.equal(deniedCreate.body.denial.action, "alert_subscription.create");
  assert.equal(service.list().count, 1, "被拒的新建订阅未落库");

  const deniedEval = await call("post", "/api/investment-research/readonly-guard/alert-subscriptions/evaluate", {
    body: { series: SERIES, latest_date: "2026-11-18", as_of: "2026-12-29" },
  });
  assert.equal(deniedEval.statusCode, 403);
  assert.equal(deniedEval.body.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.equal(deniedEval.body.denial.action, "alert_subscription.evaluate");
  assert.equal(ledgers.length, 0);
  assert.equal(deliveries.length, 0);
  assert.equal(service.deliveryLog().count, 0);

  const deniedRetry = await call("post", "/api/investment-research/readonly-guard/alert-subscriptions/retry", {
    body: { trigger_id: "trg_missing" },
  });
  assert.equal(deniedRetry.statusCode, 403);
  assert.equal(deniedRetry.body.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.equal(deniedRetry.body.denial.action, "alert_subscription.retry");

  const after = await call("get", "/api/investment-research/readonly-guard/alert-subscriptions/status");
  assert.equal(after.body.state_unchanged, true);
  assert.equal(after.body.write_side_effects, false);
  assert.equal(after.body.result.subscription_count, 1);

  const denials = await call("get", "/api/investment-research/readonly-guard/denials");
  assert.equal(denials.statusCode, 200);
  assert.equal(denials.body.count, 3);
  assert.equal(denials.body.denials.every((d) => d.receipt_date === "2026-12-29"), true);
  assert.equal(denials.body.denials.every((d) => d.error.code === WRITE_REQUIRES_AUTHORIZATION), true);
  assert.equal(denials.body.denials.every((d) => d.response_text.includes("写入需要单独授权")), true);
});

test("REST 订阅：写授权下非法入参保持 400 具名错误", async () => {
  const { call, service } = harness();
  const bad = await call("post", "/api/investment-research/readonly-guard/alert-subscriptions", {
    body: { series: { indicator: "" }, grant: WRITE_GRANT },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.ok, false);
  assert.equal(bad.body.error.code, "INVALID_SERIES");
  assert.equal(service.list().count, 0);
});