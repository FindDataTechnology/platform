// Subscription alert delivery receipt log (investment-research
// us-inv-alert-delivery-log).
//
// A1 (acc-inv-ad-1): a subscription with triggered alerts answers a delivery
//    log where every entry carries triggeredAt, deliveredAt and the channel
//    receipt status — through the real route handlers + real loopback webhook
//    transport (lib/notification-channels webhook POST), not hand-built rows.
// A2 (acc-inv-ad-2): a delivery failure (channel unreachable) is visible with
//    its reason; once the channel becomes reachable, a retry adds a redelivery
//    row for the SAME alert while the original failure stays in the log.
//
// Run: node --test test/investment-alert-delivery-log.test.mjs

import assert from "node:assert/strict";
import { test, after } from "node:test";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AlertDeliveryLogError,
  createAlertDeliveryLog,
  normalizeChannelReceipt,
} from "../lib/alert-delivery-log.js";
import { configureChannelRuntime } from "../lib/notification-channels/index.js";
import { registerInvestmentAlertDeliveryLogRoutes } from "../server/routes/investment-alert-delivery-log.js";

const T0 = Date.UTC(2026, 11, 28, 0, 30, 0);

after(() => {
  configureChannelRuntime({ env: () => ({}), fetchImpl: null });
});

async function startHttp(handler, port = 0) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actual = server.address().port;
  return {
    server,
    port: actual,
    url: `http://127.0.0.1:${actual}`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Express-less route harness: exercises the real register* handler bodies
// (matching, params, async await, status/json) without needing node_modules.
function routeHarness(log) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerInvestmentAlertDeliveryLogRoutes({ app, alertDeliveryLog: log });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const names = [];
      const source = r.pattern.split("/").map((seg) => {
        if (seg.startsWith(":")) { names.push(seg.slice(1)); return "([^/]+)"; }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }).join("/");
      const m = new RegExp(`^${source}$`).exec(pathname);
      if (m) {
        return {
          handler: r.handler,
          params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])),
        };
      }
    }
    return null;
  };
  return async (method, pathname, { body = {}, query = {} } = {}) => {
    const hit = match(method, pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    await hit.handler({ params: hit.params, query, body }, res);
    return { statusCode, body: json };
  };
}

async function postJson(call, pathname, body) {
  return call("post", pathname, { body });
}

async function getJson(call, pathname, query = {}) {
  const [pathOnly, search = ""] = pathname.split("?");
  const parsed = Object.fromEntries(new URLSearchParams(search));
  return call("get", pathOnly, { query: { ...parsed, ...query } });
}

function webhookSink() {
  const received = [];
  const handler = (req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      received.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  };
  return { received, handler };
}

// ── A1: delivery log carries trigger time, delivery time + channel receipt ──

test("acc-inv-ad-1: 每条投递日志含触发时间、投递时间与渠道回执状态", async () => {
  const sink = webhookSink();
  const hook = await startHttp(sink.handler);
  let clock = T0;
  configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: `${hook.url}/alerts` }), fetchImpl: globalThis.fetch });
  const log = createAlertDeliveryLog({ now: () => clock, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "alert-log-a1-")), "log.json") });
  const call = routeHarness(log);
  try {
    const triggeredAt1 = "2026-12-28T00:30:00.000Z";
    const triggeredAt2 = "2026-12-28T00:35:00.000Z";
    const first = await postJson(call, "/api/investment-research/alerts/trigger", {
      alertId: "alt:sub-001-close",
      subscriptionId: "sub-001",
      series: "000001_close",
      source: "astock",
      title: "000001_close 跌破 10 日线",
      summary: "收盘 9.82 < MA10 10.05",
      triggeredAt: triggeredAt1,
      channels: ["webhook"],
      recipient: "analyst@example.com",
    });
    assert.equal(first.statusCode, 201, JSON.stringify(first.body));
    assert.equal(first.body.ok, true);
    assert.equal(first.body.alert.alertId, "alt:sub-001-close");
    assert.equal(first.body.alert.triggeredAt, triggeredAt1);
    assert.equal(first.body.entries.length, 1);
    assert.equal(first.body.entries[0].status, "delivered");
    assert.equal(first.body.entries[0].receipt.status, "delivered");

    // 同一订阅的第二条告警（时刻不同）
    clock = T0 + 5 * 60_000;
    const second = await postJson(call, "/api/investment-research/alerts/trigger", {
      alertId: "alt:sub-001-ma10",
      subscriptionId: "sub-001",
      series: "000001_ma10",
      triggeredAt: triggeredAt2,
      channels: ["webhook"],
      deliver: true,
    });
    assert.equal(second.statusCode, 201, JSON.stringify(second.body));
    assert.equal(second.body.entries[0].status, "delivered");

    // 真实 loopback 渠道收到两次 POST（不是编造的回执）
    assert.equal(sink.received.length, 2);
    assert.equal(sink.received[0].method, "POST");
    assert.equal(sink.received[0].url, "/alerts");
    assert.equal(sink.received[0].body.id, "alt:sub-001-close");
    assert.equal(sink.received[0].body.event, "investment_research.alert");
    assert.equal(sink.received[0].body.payload.series, "000001_close");
    assert.equal(sink.received[0].body.payload.subscriptionId, "sub-001");
    assert.equal(sink.received[0].body.payload.triggeredAt, triggeredAt1);

    // 查投递日志：按订阅过滤，每条含触发时间 / 投递时间 / 渠道回执状态
    const queried = await getJson(call, "/api/investment-research/alerts/delivery-log?subscriptionId=sub-001");
    assert.equal(queried.statusCode, 200);
    assert.equal(queried.body.ok, true);
    assert.equal(queried.body.schema, "alert-delivery-log/1");
    const entries = queried.body.entries;
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map((e) => e.alertId), ["alt:sub-001-close", "alt:sub-001-ma10"]);
    for (const e of entries) {
      assert.ok(typeof e.triggeredAt === "string" && Number.isFinite(Date.parse(e.triggeredAt)), `triggeredAt 缺失/非法：${JSON.stringify(e.triggeredAt)}`);
      assert.ok(typeof e.deliveredAt === "string" && Number.isFinite(Date.parse(e.deliveredAt)), `deliveredAt 缺失/非法：${JSON.stringify(e.deliveredAt)}`);
      assert.equal(e.channel, "webhook");
      assert.equal(e.kind, "initial");
      assert.equal(e.attempt, 1);
      assert.equal(e.status, "delivered");
      assert.equal(e.receipt.status, "delivered");
      assert.equal(e.failureReason, null);
      assert.equal(e.redeliveryOf, null);
    }
    assert.equal(entries[0].triggeredAt, triggeredAt1);
    assert.equal(entries[1].triggeredAt, triggeredAt2);

    // 按告警过滤 + 未知订阅空态（不造记录）
    const byAlert = await getJson(call, "/api/investment-research/alerts/delivery-log?alertId=alt:sub-001-ma10");
    assert.equal(byAlert.body.entries.length, 1);
    assert.equal(byAlert.body.entries[0].alertId, "alt:sub-001-ma10");
    const unknown = await getJson(call, "/api/investment-research/alerts/delivery-log?subscriptionId=sub-nope");
    assert.deepEqual(unknown.body.entries, []);

    // 非法输入 400；未知告警重试 404
    const bad = await postJson(call, "/api/investment-research/alerts/trigger", { subscriptionId: "sub-001", series: "" });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.error.code, "ALERT_SERIES_REQUIRED");
    const missing = await postJson(call, "/api/investment-research/alerts/alt:nope/retry", {});
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.body.error.code, "ALERT_NOT_FOUND");
  } finally {
    await hook.close();
  }
});

// ── A2: failure with reason, then successful retry adds a redelivery row ───

test("acc-inv-ad-2: 渠道不可达失败含原因；重试成功后同一告警出现补投记录", async () => {
  const deadPort = await closedPort();
  const unreachableUrl = `http://127.0.0.1:${deadPort}/alerts`;
  let clock = T0;
  const log = createAlertDeliveryLog({ now: () => clock });
  const call = routeHarness(log);
  let hook = null;
  try {
    // 渠道不可达（端口无人监听）
    configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: unreachableUrl }), fetchImpl: globalThis.fetch });
    const triggeredAt = "2026-12-28T01:00:00.000Z";
    const failed = await postJson(call, "/api/investment-research/alerts/trigger", {
      alertId: "alt:sub-fail-1",
      subscriptionId: "sub-fail",
      series: "000300_close",
      title: "000300_close 异常波动",
      triggeredAt,
      channels: ["webhook"],
    });
    assert.equal(failed.statusCode, 201, JSON.stringify(failed.body));
    const failEntry = failed.body.entries[0];
    assert.equal(failEntry.alertId, "alt:sub-fail-1");
    assert.equal(failEntry.status, "failed");
    assert.equal(failEntry.deliveredAt, null);
    assert.equal(failEntry.receipt.status, "failed");
    assert.equal(failEntry.receipt.code, "network_error");
    assert.match(String(failEntry.failureReason), /network_error/);
    assert.match(String(failEntry.failureReason), /fetch failed|ECONNREFUSED/i);
    assert.equal(failEntry.triggeredAt, triggeredAt);

    // 查日志：失败可见且含原因
    const afterFail = await getJson(call, "/api/investment-research/alerts/delivery-log?alertId=alt:sub-fail-1");
    assert.equal(afterFail.statusCode, 200);
    assert.equal(afterFail.body.entries.length, 1);
    assert.equal(afterFail.body.entries[0].status, "failed");
    assert.equal(afterFail.body.entries[0].receipt.code, "network_error");
    assert.ok(afterFail.body.entries[0].failureReason, "失败日志必须含原因");

    // 渠道恢复可达（同一端口起来一个真实 HTTP sink），重试成功 → 同一告警出现补投记录
    clock = T0 + 2 * 60_000;
    const sink = webhookSink();
    hook = await startHttp(sink.handler, deadPort);
    configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${deadPort}/alerts` }), fetchImpl: globalThis.fetch });

    const retried = await postJson(call, "/api/investment-research/alerts/alt:sub-fail-1/retry", { channel: "webhook" });
    assert.equal(retried.statusCode, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.entries.length, 1);
    const redelivery = retried.body.entries[0];
    assert.equal(redelivery.alertId, "alt:sub-fail-1");
    assert.equal(redelivery.kind, "redelivery");
    assert.equal(redelivery.attempt, 2);
    assert.equal(redelivery.redeliveryOf, failEntry.deliveryId);
    assert.equal(redelivery.status, "delivered");
    assert.equal(redelivery.receipt.status, "delivered");
    assert.ok(redelivery.deliveredAt && Number.isFinite(Date.parse(redelivery.deliveredAt)), `补投缺投递时间：${redelivery.deliveredAt}`);
    assert.equal(redelivery.triggeredAt, triggeredAt);
    assert.equal(redelivery.failureReason, null);

    // 真实渠道确实收到了补投的那次 POST
    assert.equal(sink.received.length, 1);
    assert.equal(sink.received[0].body.id, "alt:sub-fail-1");
    assert.equal(sink.received[0].body.payload.series, "000300_close");

    // 查日志：同一告警现在有两条记录——原失败保留 + 补投成功
    const finalLog = await getJson(call, "/api/investment-research/alerts/delivery-log?alertId=alt:sub-fail-1");
    assert.equal(finalLog.body.entries.length, 2);
    const [original, redelivered] = finalLog.body.entries;
    assert.equal(original.status, "failed");
    assert.equal(original.receipt.code, "network_error");
    assert.ok(original.failureReason);
    assert.equal(original.deliveredAt, null);
    assert.equal(redelivered.kind, "redelivery");
    assert.equal(redelivered.status, "delivered");
    assert.equal(redelivered.redeliveryOf, original.deliveryId);
    assert.equal(redelivered.alertId, original.alertId);
    assert.equal(redelivered.triggeredAt, original.triggeredAt);
    assert.ok(Date.parse(redelivered.deliveredAt) > 0);
    assert.ok(redelivered.attempt > original.attempt);

    // 已成功的告警再次重试：409 NO_FAILED_DELIVERY，不造伪补投
    const noop = await postJson(call, "/api/investment-research/alerts/alt:sub-fail-1/retry", {});
    assert.equal(noop.statusCode, 409);
    assert.equal(noop.body.error.code, "NO_FAILED_DELIVERY");
    const stillTwo = await getJson(call, "/api/investment-research/alerts/delivery-log?alertId=alt:sub-fail-1");
    assert.equal(stillTwo.body.entries.length, 2);
  } finally {
    if (hook) await hook.close();
    configureChannelRuntime({ env: () => ({}), fetchImpl: null });
  }
});

// ── core honesty + persistence ──────────────────────────────────────────────

test("core: 无回执/传输抛错按失败记录（不伪报送达），JSON 文件重载保留日志", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alert-log-core-"));
  const file = path.join(dir, "log.json");
  let thrown = false;
  const log = createAlertDeliveryLog({
    file,
    now: () => T0,
    deliver: async (_message, channels) => {
      if (!thrown) {
        thrown = true;
        throw new Error("socket hang up");
      }
      return { results: channels.map((ch) => ({ success: false, channelId: ch, error: { code: "not_configured", message: "no transport", retryable: false } })) };
    },
  });
  log.recordAlert({ alertId: "alt:c1", subscriptionId: "sub-c", series: "s1", channels: ["webhook"], triggeredAt: T0 });
  const thrownOut = await log.deliverAlert({ alertId: "alt:c1" });
  assert.equal(thrownOut.entries[0].status, "failed");
  assert.equal(thrownOut.entries[0].receipt.code, "transport_threw");
  assert.match(thrownOut.entries[0].failureReason, /socket hang up/);
  assert.equal(thrownOut.entries[0].deliveredAt, null);

  // 重新加载同一文件：告警与失败记录仍在
  const reloaded = createAlertDeliveryLog({ file, now: () => T0, deliver: async () => ({ results: [] }) });
  const out = reloaded.getLog({ alertId: "alt:c1" });
  assert.equal(out.entries.length, 1);
  assert.equal(out.entries[0].status, "failed");
  assert.equal(out.entries[0].receipt.code, "transport_threw");

  // 重试时渠道未返回该渠道的回执 → NO_RECEIPT（不默认送达）
  const retried = await reloaded.retryAlert({ alertId: "alt:c1" });
  assert.equal(retried.entries[0].status, "failed");
  assert.equal(retried.entries[0].receipt.code, "NO_RECEIPT");
  assert.equal(retried.entries[0].redeliveryOf, out.entries[0].deliveryId);
  const after = reloaded.getLog({ alertId: "alt:c1" });
  assert.equal(after.entries.length, 2);

  // 纯归一化：success=true 才算送达；缺成功标记一律失败
  assert.equal(normalizeChannelReceipt({ success: true, channelId: "webhook", deliveredAt: "2026-12-28T00:00:00.000Z" }).status, "delivered");
  assert.equal(normalizeChannelReceipt({ channelId: "webhook" }).status, "failed");
  assert.equal(normalizeChannelReceipt({ channelId: "webhook", ok: false, error: { code: "http_error", message: "status 503" } }).failureReason, "http_error: status 503");

  // 参数错误具名
  assert.throws(() => log.recordAlert({ subscriptionId: "", series: "s" }), (err) => err instanceof AlertDeliveryLogError && err.code === "ALERT_SUBSCRIPTION_REQUIRED");
  await assert.rejects(() => log.retryAlert({ alertId: "alt:missing" }), (err) => err.code === "ALERT_NOT_FOUND");
});
