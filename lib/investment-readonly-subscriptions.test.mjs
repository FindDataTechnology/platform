// product-blueprints/investment-research.yaml us-inv-readonly-write-guard
// lib/investment-readonly-subscriptions —— 只读守卫用的最小告警订阅状态存储。
import test from "node:test";
import assert from "node:assert/strict";
import { SCHEMA, createReadonlySubscriptionService } from "./investment-readonly-subscriptions.js";
import { sameSubscriptionState, snapshotSubscriptionState } from "./investment-readonly-guard.js";

const T0 = Date.parse("2026-12-29T12:00:00.000Z");
const SERIES = { indicator: "000001_close", source: "astock" };

test("subscribe 返回订阅标识并进入状态列表；status 按系列读回告警状态", async () => {
  let n = 0;
  const service = createReadonlySubscriptionService({ now: () => T0, newId: (p) => `${p}_${++n}` });
  const created = await service.subscribe({ series: SERIES, rule: { type: "stale", max_age_days: 7 }, channels: ["inbox"], recipient: "a@example.com" });
  assert.equal(created.ok, true);
  assert.equal(created.schema, SCHEMA);
  assert.equal(created.subscription_id, "sub_1");
  assert.equal(created.series_key, "astock:000001_close");
  assert.equal(created.status, "normal");
  assert.equal(service.list().count, 1);

  const st = service.status({ indicator: "000001_close", source: "astock" });
  assert.equal(st.ok, true);
  assert.equal(st.subscription_count, 1);
  assert.equal(st.series.length, 1);
  assert.equal(st.series[0].series_key, "astock:000001_close");
  assert.equal(st.series[0].alert_status, "normal");
  assert.equal(st.series[0].trigger_count, 0);
  assert.deepEqual(st.series[0].subscription_ids, ["sub_1"]);

  assert.equal(service.status({ indicator: "000300_close" }).series.length, 0);
});

test("status/list/deliveryLog 是纯读：读前后状态快照一致", async () => {
  let n = 0;
  const service = createReadonlySubscriptionService({ now: () => T0, newId: (p) => `${p}_${++n}` });
  await service.subscribe({ series: SERIES });
  const before = snapshotSubscriptionState(service);
  service.status({ indicator: "000001_close" });
  service.list();
  service.deliveryLog();
  const after = snapshotSubscriptionState(service);
  assert.equal(sameSubscriptionState(before, after), true);
});

test("evaluate 对过期系列触发一次（写状态/账本/投递）；retryDelivery 追加补投记录", async () => {
  let n = 0;
  const ledger = [];
  const deliveries = [];
  const service = createReadonlySubscriptionService({
    now: () => T0,
    newId: (p) => `${p}_${++n}`,
    recordAlert: async (message) => {
      ledger.push(message);
      return { ok: true, messageId: `msg-${message.id}` };
    },
    deliver: async (message, channels) => {
      deliveries.push({ message, channels });
      return { overallSuccess: true, results: channels.map((channelId) => ({ success: true, channelId })) };
    },
  });
  const sub = await service.subscribe({ series: SERIES, rule: { type: "stale", max_age_days: 7 } });
  assert.equal(sub.ok, true);

  const evaluated = await service.evaluate({ series: SERIES, latest_date: "2026-11-18", as_of: "2026-12-29" });
  assert.equal(evaluated.ok, true);
  assert.equal(evaluated.evaluated, 1);
  assert.equal(evaluated.triggered, 1);
  assert.equal(ledger.length, 1);
  assert.equal(deliveries.length, 1);
  assert.equal(service.deliveryLog().count, 1);
  const st = service.status({ series_key: "astock:000001_close" });
  assert.equal(st.series[0].alert_status, "alerting");
  assert.equal(st.series[0].trigger_count, 1);
  assert.equal(st.series[0].last_triggered_at, evaluated.evaluated_at);

  const retried = await service.retryDelivery({ trigger_id: ledger[0].payload.trigger_id });
  assert.equal(retried.ok, true);
  assert.equal(retried.retried, true);
  assert.equal(service.deliveryLog().count, 2);
  const retryRow = service.deliveryLog().entries[1];
  assert.equal(retryRow.kind, "retry");
  assert.equal(retryRow.supplemental, true);
  assert.equal(retryRow.retry_of, service.deliveryLog().entries[0].id);
});

test("非法入参报具名 INVALID_SERIES / INVALID_RULE / INVALID_CHANNELS", async () => {
  const service = createReadonlySubscriptionService({ now: () => T0 });
  await assert.rejects(() => service.subscribe({ series: { indicator: "" } }), (err) => err?.code === "INVALID_SERIES" && err?.field === "series.indicator");
  await assert.rejects(() => service.subscribe({ series: SERIES, rule: { type: "bogus" } }), (err) => err?.code === "INVALID_RULE");
  await assert.rejects(() => service.subscribe({ series: SERIES, channels: [] }), (err) => err?.code === "INVALID_CHANNELS");
  await assert.rejects(() => service.evaluate({ series: SERIES, latest_date: "not-a-date" }), (err) => err?.code === "INVALID_OBSERVATION");
});