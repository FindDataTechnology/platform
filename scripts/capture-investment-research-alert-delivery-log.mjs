#!/usr/bin/env node
// Capture a dated receipt for product-blueprints/investment-research.yaml story
// `us-inv-alert-delivery-log` (acc-inv-ad-1 / acc-inv-ad-2):
// 订阅告警的投递有回执日志.
//
// The story's carrier already lives in this repo:
//   lib/alert-delivery-log.js                      (delivery receipt log library)
//   server/routes/investment-alert-delivery-log.js (REST surface)
//   lib/notification-channels/index.js             (real webhook transport)
//
// This script exercises the REAL REST surface over loopback HTTP (real route
// registration + real createAlertDeliveryLog with a JSON file on disk + real
// notification channel runtime delivering to a real loopback webhook sink) and
// writes a dated receipt:
//   acc-inv-ad-1: trigger two alerts for one subscription → the real webhook
//     sink receives both POSTs → GET delivery-log?subscriptionId=... lists 2
//     entries, each with triggeredAt, deliveredAt and receipt.status=delivered.
//   acc-inv-ad-2: point the webhook channel at a closed port (unreachable) →
//     trigger → failed entry kept with failureReason + deliveredAt=null; open a
//     real sink on that port and POST retry → the SAME alert appends a
//     kind="redelivery" entry (redeliveryOf=the failed deliveryId) while the
//     original failure stays in the log; retrying again answers 409
//     NO_FAILED_DELIVERY.
//
// Usage: node scripts/capture-investment-research-alert-delivery-log.mjs
// Exit: 0=captured | 2=capture failed

import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAlertDeliveryLog } from "../lib/alert-delivery-log.js";
import { configureChannelRuntime } from "../lib/notification-channels/index.js";
import { registerInvestmentAlertDeliveryLogRoutes } from "../server/routes/investment-alert-delivery-log.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_DATE = "2026-12-29";
const RECEIPT_PATH = path.join(
  ROOT,
  "openspec/changes/investment-research-alert-delivery-log-evidence/receipts/alert-delivery-log-2026-12-29.json",
);
const ROUTES_PREFIX = "/api/investment-research";

const SUBSCRIPTION_ID = "sub-delivery-story";
const ALERTS = [
  {
    alertId: "alt:delivery-story-1",
    subscriptionId: SUBSCRIPTION_ID,
    series: "000001_close",
    source: "astock",
    title: "000001_close 跌破 10 日线",
    triggeredAt: "2026-12-28T22:00:00.000Z",
    channels: ["webhook"],
  },
  {
    alertId: "alt:delivery-story-2",
    subscriptionId: SUBSCRIPTION_ID,
    series: "000300_close",
    source: "astock",
    title: "000300_close 突破 20 日线",
    triggeredAt: "2026-12-28T22:05:00.000Z",
    channels: ["webhook"],
  },
];
const RETRY_ALERT = {
  alertId: "alt:delivery-story-retry",
  subscriptionId: SUBSCRIPTION_ID,
  series: "000300_close",
  source: "astock",
  title: "000300_close 回撤超 3%",
  triggeredAt: "2026-12-28T22:10:00.000Z",
  channels: ["webhook"],
};
const UNREACHABLE_PATTERN = /network_error|fetch failed|ECONNREFUSED/i;

function die(msg) {
  throw new Error(msg);
}

/** Real loopback HTTP server hosting the real delivery-log routes. */
async function startRouteServer(log) {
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
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (code, payload) => {
      if (res.writableEnded) return;
      res.statusCode = code;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify(payload));
    };
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", async () => {
      let body = {};
      if (raw.trim()) {
        try { body = JSON.parse(raw); } catch { return send(400, { ok: false, error: { code: "INVALID_JSON" } }); }
      }
      const hit = match(req.method.toLowerCase(), url.pathname);
      if (!hit) return send(404, { ok: false, error: { code: "ROUTE_NOT_FOUND" } });
      let statusCode = 200;
      let answered = false;
      const resShim = {
        status(code) { statusCode = code; return this; },
        json(payload) { answered = true; send(statusCode, payload); return this; },
      };
      try {
        await hit.handler(
          { params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body },
          resShim,
        );
        if (!answered) send(500, { ok: false, error: { code: "NO_RESPONSE" } });
      } catch (err) {
        if (!answered) send(500, { ok: false, error: { code: "INTERNAL", message: String(err?.message ?? err) } });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}${ROUTES_PREFIX}`;
  const call = async (method, routePath, body) => {
    const res = await fetch(`${base}${routePath}`, {
      method: method.toUpperCase(),
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { statusCode: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Real loopback webhook sink (the channel's HTTP target); records POSTs. */
async function startWebhookSink(port = 0) {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      received.push({ method: req.method, url: req.url, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actual = server.address().port;
  return {
    received,
    port: actual,
    url: `http://127.0.0.1:${actual}/alerts`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Pick a port with nobody listening (channel unreachable). */
async function closedPort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inv-alert-delivery-log-capture-"));
const logFile = path.join(tmpDir, "investment-alert-delivery-log.json");
const log = createAlertDeliveryLog({ file: logFile });
const routes = await startRouteServer(log);
let deliveredSink = null;
let retrySink = null;
let exitCode = 0;

try {
  // ── acc-inv-ad-1：订阅已触发过的告警 → 查投递日志，逐条含触发时间、投递时间与渠道回执状态
  deliveredSink = await startWebhookSink();
  configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: deliveredSink.url }), fetchImpl: globalThis.fetch });

  const triggers = [];
  for (const alert of ALERTS) {
    const res = await routes.call("post", "/alerts/trigger", alert);
    if (res.statusCode !== 201 || res.body?.ok !== true || res.body?.created !== true) {
      die(`trigger ${alert.alertId} unexpected: status=${res.statusCode} body=${JSON.stringify(res.body)}`);
    }
    const entry = res.body.entries?.[0];
    if (entry?.status !== "delivered" || entry?.receipt?.status !== "delivered" ||
        typeof entry?.deliveredAt !== "string" || !Number.isFinite(Date.parse(entry.deliveredAt))) {
      die(`trigger ${alert.alertId} entry not delivered: ${JSON.stringify(entry)}`);
    }
    triggers.push({ request: alert, http_status: res.statusCode, body: res.body });
  }
  if (deliveredSink.received.length !== 2) {
    die(`webhook sink received ${deliveredSink.received.length} POSTs (expected 2)`);
  }
  const webhookIds = deliveredSink.received.map((r) => r.body?.id);
  if (JSON.stringify(webhookIds) !== JSON.stringify(ALERTS.map((a) => a.alertId))) {
    die(`webhook sink ids=${JSON.stringify(webhookIds)} (expected ${JSON.stringify(ALERTS.map((a) => a.alertId))})`);
  }
  const deliveredLog = await routes.call("get", `/alerts/delivery-log?subscriptionId=${encodeURIComponent(SUBSCRIPTION_ID)}`);
  if (deliveredLog.statusCode !== 200 || deliveredLog.body?.ok !== true) {
    die(`delivery-log query failed: status=${deliveredLog.statusCode} body=${JSON.stringify(deliveredLog.body)}`);
  }
  const deliveredEntries = deliveredLog.body.entries ?? [];
  if (deliveredEntries.length !== 2) die(`delivered log has ${deliveredEntries.length} entries (expected 2)`);
  for (const [i, e] of deliveredEntries.entries()) {
    if (typeof e?.triggeredAt !== "string" || !Number.isFinite(Date.parse(e.triggeredAt))) {
      die(`delivered entries[${i}].triggeredAt invalid: ${JSON.stringify(e?.triggeredAt)}`);
    }
    if (typeof e?.deliveredAt !== "string" || !Number.isFinite(Date.parse(e.deliveredAt))) {
      die(`delivered entries[${i}].deliveredAt invalid: ${JSON.stringify(e?.deliveredAt)}`);
    }
    if (e?.receipt?.status !== "delivered" || e?.status !== "delivered" || e?.channel !== "webhook") {
      die(`delivered entries[${i}] unexpected: ${JSON.stringify(e)}`);
    }
    if (e.triggeredAt !== ALERTS[i].triggeredAt) {
      die(`delivered entries[${i}].triggeredAt=${e.triggeredAt} (expected ${ALERTS[i].triggeredAt})`);
    }
  }

  // ── acc-inv-ad-2：一次投递失败（渠道不可达）→ 失败可见且含原因；重试成功后同一告警出现补投记录
  const deadPort = await closedPort();
  configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${deadPort}/alerts` }), fetchImpl: globalThis.fetch });

  const failedTrigger = await routes.call("post", "/alerts/trigger", RETRY_ALERT);
  if (failedTrigger.statusCode !== 201 || failedTrigger.body?.ok !== true) {
    die(`retry-alert trigger failed: status=${failedTrigger.statusCode} body=${JSON.stringify(failedTrigger.body)}`);
  }
  const failEntry = failedTrigger.body.entries?.[0];
  if (failEntry?.status !== "failed" || failEntry?.receipt?.status !== "failed" || failEntry?.deliveredAt !== null ||
      typeof failEntry?.failureReason !== "string" || !UNREACHABLE_PATTERN.test(failEntry.failureReason)) {
    die(`unreachable channel not recorded honestly: ${JSON.stringify(failEntry)}`);
  }

  const failedLog = await routes.call("get", `/alerts/delivery-log?alertId=${encodeURIComponent(RETRY_ALERT.alertId)}`);
  if (failedLog.statusCode !== 200 || failedLog.body?.entries?.length !== 1 ||
      failedLog.body.entries[0].status !== "failed" ||
      !UNREACHABLE_PATTERN.test(failedLog.body.entries[0].failureReason ?? "")) {
    die(`failed log query unexpected: status=${failedLog.statusCode} body=${JSON.stringify(failedLog.body)}`);
  }

  // 渠道恢复：同一端口起真实 webhook sink → 重试成功 → 同一告警追加补投记录
  retrySink = await startWebhookSink(deadPort);
  configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: retrySink.url }), fetchImpl: globalThis.fetch });
  const retried = await routes.call("post", `/alerts/${encodeURIComponent(RETRY_ALERT.alertId)}/retry`, { channel: "webhook" });
  if (retried.statusCode !== 200 || retried.body?.ok !== true) {
    die(`retry failed: status=${retried.statusCode} body=${JSON.stringify(retried.body)}`);
  }
  const redelivery = retried.body.entries?.[0];
  if (redelivery?.kind !== "redelivery" || redelivery?.status !== "delivered" ||
      redelivery?.receipt?.status !== "delivered" ||
      redelivery?.redeliveryOf !== failEntry.deliveryId ||
      redelivery?.triggeredAt !== RETRY_ALERT.triggeredAt ||
      typeof redelivery?.deliveredAt !== "string" || !Number.isFinite(Date.parse(redelivery.deliveredAt))) {
    die(`redelivery entry unexpected: ${JSON.stringify(redelivery)}`);
  }
  if (retrySink.received.length !== 1) {
    die(`webhook sink received ${retrySink.received.length} redelivery POSTs (expected 1)`);
  }

  const finalLog = await routes.call("get", `/alerts/delivery-log?alertId=${encodeURIComponent(RETRY_ALERT.alertId)}`);
  const finalEntries = finalLog.body?.entries ?? [];
  if (finalLog.statusCode !== 200 || finalEntries.length !== 2) {
    die(`final log unexpected: status=${finalLog.statusCode} entries=${finalEntries.length}`);
  }
  if (finalEntries[0].status !== "failed" || finalEntries[0].deliveryId !== failEntry.deliveryId ||
      finalEntries[1].kind !== "redelivery" || finalEntries[1].alertId !== finalEntries[0].alertId ||
      finalEntries[0].triggeredAt !== finalEntries[1].triggeredAt) {
    die(`final log entries unexpected: ${JSON.stringify(finalEntries)}`);
  }

  const retryAgain = await routes.call("post", `/alerts/${encodeURIComponent(RETRY_ALERT.alertId)}/retry`, {});
  if (retryAgain.statusCode !== 409 || retryAgain.body?.error?.code !== "NO_FAILED_DELIVERY") {
    die(`retry-again unexpected: status=${retryAgain.statusCode} body=${JSON.stringify(retryAgain.body)}`);
  }

  const stored = JSON.parse(fs.readFileSync(logFile, "utf8"));
  if (stored?.schema !== "alert-delivery-log/1" || stored?.alerts?.length !== 3 || stored?.entries?.length !== 4) {
    die(`persisted log unexpected: alerts=${stored?.alerts?.length} entries=${stored?.entries?.length}`);
  }

  const receipt = {
    schema: "investment-alert-delivery-log-receipt/1",
    receipt_date: RECEIPT_DATE,
    story: "us-inv-alert-delivery-log",
    transport: "loopback-http",
    routes_prefix: ROUTES_PREFIX,
    storage: { kind: "json-file", schema: stored.schema, alerts: stored.alerts.length, entries: stored.entries.length },
    fixture: {
      subscription_id: SUBSCRIPTION_ID,
      alerts: ALERTS,
      retry_alert: RETRY_ALERT,
    },
    acc_1: {
      triggers,
      webhook_received: deliveredSink.received.length,
      webhook_ids: webhookIds,
      delivery_log: {
        request: { subscriptionId: SUBSCRIPTION_ID },
        http_status: deliveredLog.statusCode,
        body: deliveredLog.body,
      },
    },
    acc_2: {
      unreachable: { target_port: deadPort, note: "127.0.0.1 该端口无监听（渠道不可达）" },
      failed_trigger: { request: RETRY_ALERT, http_status: failedTrigger.statusCode, body: failedTrigger.body },
      failed_log: {
        request: { alertId: RETRY_ALERT.alertId },
        http_status: failedLog.statusCode,
        body: failedLog.body,
      },
      recovery: { sink_started_on_port: deadPort },
      retry: {
        request: { alertId: RETRY_ALERT.alertId, channel: "webhook" },
        http_status: retried.statusCode,
        body: retried.body,
      },
      redelivery_webhook_received: retrySink.received.length,
      final_log: {
        request: { alertId: RETRY_ALERT.alertId },
        http_status: finalLog.statusCode,
        body: finalLog.body,
      },
      retry_again: { http_status: retryAgain.statusCode, body: retryAgain.body },
    },
  };

  fs.mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
  fs.writeFileSync(RECEIPT_PATH, `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(
    `captured ${path.relative(ROOT, RECEIPT_PATH)} (date=${RECEIPT_DATE}, ` +
      `delivered_entries=${deliveredEntries.length}, failed_reason=${failEntry.failureReason}, ` +
      `redelivery_of=${redelivery.redeliveryOf})`,
  );
} catch (err) {
  exitCode = 2;
  console.error(`capture-investment-research-alert-delivery-log: ${err?.message ?? err}`);
} finally {
  configureChannelRuntime({ env: () => ({}), fetchImpl: null });
  if (deliveredSink) await deliveredSink.close();
  if (retrySink) await retrySink.close();
  await routes.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
process.exitCode = exitCode;