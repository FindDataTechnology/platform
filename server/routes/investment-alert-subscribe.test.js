// server/routes/investment-alert-subscribe —— 投研数据系列告警订阅 REST 面
// （product-blueprints/investment-research.yaml us-inv-alert-subscribe）。
import test from "node:test";
import assert from "node:assert/strict";
import { createAlertSubscriptionService } from "../../lib/investment-alert-subscribe.js";
import { registerInvestmentAlertSubscribeRoutes } from "./investment-alert-subscribe.js";

const SERIES = { indicator: "000001_close", source: "astock" };

function harness(service = createAlertSubscriptionService({
  now: () => Date.parse("2026-12-28T02:00:00.000Z"),
  newId: (() => {
    let n = 0;
    return (prefix) => `${prefix}_${++n}`;
  })(),
  recordAlert: async (message) => ({ ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 }),
  deliver: async (message, channels) => ({
    overallSuccess: true,
    results: channels.map((channelId) => ({ success: true, channelId, messageId: message.id, persisted: true })),
  }),
})) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerInvestmentAlertSubscribeRoutes({ app, alertSubscriptionService: service });
  const call = async (method, p, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    await routes[method][p]({ query, body }, res);
    return { statusCode, body: json };
  };
  return { routes, call, service };
}

test("REST：建订阅返回订阅标识 → 异常评估触发推送（带系列标识）→ 状态读回 alerting", async () => {
  const deliveries = [];
  const ledgers = [];
  const { call } = harness(createAlertSubscriptionService({
    now: () => Date.parse("2026-12-28T02:00:00.000Z"),
    newId: (() => { let n = 0; return (prefix) => `${prefix}_${++n}`; })(),
    recordAlert: async (message) => { ledgers.push(message); return { ok: true, messageId: "msg-1", created: true, occurrences: 1 }; },
    deliver: async (message, channels) => {
      deliveries.push({ message, channels });
      return { overallSuccess: true, results: channels.map((channelId) => ({ success: true, channelId, persisted: true })) };
    },
  }));

  const created = await call("post", "/api/investment-research/alert-subscriptions", {
    body: { series: SERIES, rule: { operator: "gt", threshold: 13 }, channels: ["inbox"] },
  });
  assert.equal(created.statusCode, 200);
  assert.equal(created.body.ok, true);
  assert.equal(created.body.subscription_id, "sub_1");
  assert.equal(created.body.subscription.id, "sub_1");

  const evaluated = await call("post", "/api/investment-research/alert-subscriptions/evaluate", {
    body: { series: SERIES, point: { date: "2026-12-27", value: 15 } },
  });
  assert.equal(evaluated.statusCode, 200);
  assert.equal(evaluated.body.ok, true);
  assert.equal(evaluated.body.triggered, 1);
  const result = evaluated.body.results[0];
  assert.equal(result.subscription_id, "sub_1");
  assert.equal(result.trigger.series.indicator, "000001_close");
  assert.equal(result.trigger.series.source, "astock");
  assert.equal(result.notification.delivery.overall_success, true);
  assert.equal(result.notification.delivery.results[0].channel_id, "inbox");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].message.payload.series_key, "astock:000001_close");
  assert.equal(ledgers.length, 1);
  assert.equal(ledgers[0].payload.subscription_id, "sub_1");

  const status = await call("get", "/api/investment-research/alert-subscriptions/status", {
    query: { indicator: "000001_close", source: "astock" },
  });
  assert.equal(status.statusCode, 200);
  assert.equal(status.body.ok, true);
  assert.equal(status.body.subscribed_series_count, 1);
  assert.equal(status.body.series[0].series_key, "astock:000001_close");
  assert.equal(status.body.series[0].alert_status, "alerting");
  assert.deepEqual(status.body.series[0].subscription_ids, ["sub_1"]);
  assert.equal(status.body.series[0].trigger_count, 1);
  assert.equal(status.body.series[0].subscriptions[0].status, "alerting");
  assert.equal(status.body.series[0].subscriptions[0].last_trigger_id, "trg_2");

  const listed = await call("get", "/api/investment-research/alert-subscriptions");
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.count, 1);
});

test("REST：非法入参回 400 具名错误码，不落订阅", async () => {
  const { call, service } = harness();
  const badSeries = await call("post", "/api/investment-research/alert-subscriptions", {
    body: { series: { indicator: "" } },
  });
  assert.equal(badSeries.statusCode, 400);
  assert.equal(badSeries.body.ok, false);
  assert.equal(badSeries.body.error.code, "INVALID_SERIES");

  const badRule = await call("post", "/api/investment-research/alert-subscriptions", {
    body: { series: SERIES, rule: { operator: "gt", threshold: "not-a-number" } },
  });
  assert.equal(badRule.statusCode, 400);
  assert.equal(badRule.body.error.code, "INVALID_RULE");

  const badEval = await call("post", "/api/investment-research/alert-subscriptions/evaluate", {
    body: { series: SERIES, value: "NaN" },
  });
  assert.equal(badEval.statusCode, 400);
  assert.equal(badEval.body.error.code, "INVALID_OBSERVATION");

  assert.equal(service.list().count, 0);
});
