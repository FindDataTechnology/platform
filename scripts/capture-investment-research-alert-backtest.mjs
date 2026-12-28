#!/usr/bin/env node
// Capture a dated receipt for product-blueprints/investment-research.yaml story
// `us-inv-alert-backtest` (acc-inv-bt-1 / acc-inv-bt-2):
// 告警规则可先回放历史再启用.
//
// The story's carrier already lives in this repo:
//   lib/investment-alert-backtest.js           (pure read-only replay library)
//   server/routes/investment-alert-backtest.js (REST surface)
//
// This script exercises the REAL REST surface over loopback HTTP (real
// AlertHistoryArchive + real registerInvestmentAlertBacktestRoutes) and writes
// a dated receipt:
//   1. POST /api/investment-research/alert-history
//        seed 2026-01-01..2026-01-10 daily observations 10,11,12,15,13,9,12,16,18,11
//   2. POST /api/investment-research/alert-backtest
//        rule gt 13 → 3 triggers (01-04=15, 01-08=16, 01-09=18), each with ts +
//        content summary; notifications_sent=0 and injected notify/deliver
//        callbacks are never invoked (replay never sends real notifications)
//   3. POST /api/investment-research/alert-history/remove-range
//        remove 2026-01-05..2026-01-07 (3 days) to simulate a historical gap
//   4. POST /api/investment-research/alert-backtest
//        same rule/range → missing interval reported, complete=false,
//        trigger_count_label / count_note carry 「基于不完整数据」 (never
//        pretends a complete replay)
//
// Usage: node scripts/capture-investment-research-alert-backtest.mjs
// Exit: 0=captured | 2=capture failed

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AlertHistoryArchive,
  DAY_MS,
  INCOMPLETE_LABEL,
  SCHEMA,
} from "../lib/investment-alert-backtest.js";
import { registerInvestmentAlertBacktestRoutes } from "../server/routes/investment-alert-backtest.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_DATE = "2026-12-29";
const RECEIPT_PATH = path.join(
  ROOT,
  "openspec/changes/investment-research-alert-backtest-evidence/receipts/alert-backtest-2026-12-29.json",
);

const INDICATOR = "000001_close";
const SOURCE = "astock";
const START = Date.UTC(2026, 0, 1);
const VALUES = [10, 11, 12, 15, 13, 9, 12, 16, 18, 11];
const POINTS = VALUES.map((value, i) => ({
  date: new Date(START + i * DAY_MS).toISOString().slice(0, 10),
  value,
}));
const RULE = { id: "close-above-13", indicator: INDICATOR, source: SOURCE, operator: "gt", threshold: 13 };
const REPLAY_REQUEST = { rule: RULE, from: "2026-01-01", to: "2026-01-10" };
const GAP_REQUEST = { indicator: INDICATOR, source: SOURCE, from: "2026-01-05", to: "2026-01-07" };

function die(msg) {
  console.error(`capture-investment-research-alert-backtest: ${msg}`);
  process.exit(2);
}

/** Start a real loopback HTTP server backed by the real REST routes. */
async function startLoopbackRoutes(archive, extraCtx = {}) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerInvestmentAlertBacktestRoutes({ app, alertHistoryArchive: archive, ...extraCtx });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return this;
      },
    };
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const handler = routes[req.method.toLowerCase()]?.[url.pathname];
      if (!handler) {
        res.statusCode = 404;
        res.end();
        return;
      }
      handler({ query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/investment-research`;
  const call = async (method, routePath, body) => {
    const res = await fetch(`${base}${routePath}`, {
      method: method.toUpperCase(),
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

const archive = new AlertHistoryArchive();
const notifyCalls = [];
const harness = await startLoopbackRoutes(archive, {
  notify: (...args) => notifyCalls.push({ kind: "notify", args }),
  deliver: (...args) => notifyCalls.push({ kind: "deliver", args }),
});

try {
  const ingest = await harness.call("post", "/alert-history", {
    indicator: INDICATOR,
    source: SOURCE,
    points: POINTS,
  });
  if (ingest.status !== 200 || ingest.body?.inserted !== POINTS.length) {
    die(`ingest failed: status=${ingest.status} body=${JSON.stringify(ingest.body)}`);
  }

  const completeReplay = await harness.call("post", "/alert-backtest", REPLAY_REQUEST);
  const completeBody = completeReplay.body;
  if (completeReplay.status !== 200 || completeBody?.ok !== true ||
      completeBody?.trigger_count !== 3 || completeBody?.complete !== true ||
      completeBody?.notifications_sent !== 0) {
    die(`complete replay unexpected: status=${completeReplay.status} body=${JSON.stringify(completeBody)}`);
  }
  if (notifyCalls.length !== 0) die(`notify/deliver callback invoked ${notifyCalls.length} times during replay`);

  const remove = await harness.call("post", "/alert-history/remove-range", GAP_REQUEST);
  if (remove.status !== 200 || remove.body?.removed !== 3) {
    die(`remove-range failed: status=${remove.status} body=${JSON.stringify(remove.body)}`);
  }

  const coverage = await harness.call("post", "/alert-backtest/coverage", REPLAY_REQUEST);
  if (coverage.status !== 200 || coverage.body?.complete !== false || coverage.body?.missing_days !== 3) {
    die(`coverage after gap unexpected: status=${coverage.status} body=${JSON.stringify(coverage.body)}`);
  }

  const incompleteReplay = await harness.call("post", "/alert-backtest", REPLAY_REQUEST);
  const incompleteBody = incompleteReplay.body;
  if (incompleteReplay.status !== 200 || incompleteBody?.ok !== true ||
      incompleteBody?.complete !== false || incompleteBody?.data_complete !== false ||
      incompleteBody?.count_note !== INCOMPLETE_LABEL ||
      !String(incompleteBody?.trigger_count_label ?? "").includes(INCOMPLETE_LABEL)) {
    die(`incomplete replay unexpected: status=${incompleteReplay.status} body=${JSON.stringify(incompleteBody)}`);
  }
  if (notifyCalls.length !== 0) die(`notify/deliver callback invoked ${notifyCalls.length} times during incomplete replay`);

  const libSource = fs.readFileSync(path.join(ROOT, "lib/investment-alert-backtest.js"), "utf8");
  const libImportCount = (libSource.match(/^\s*import\s/gm) ?? []).length;
  const libReferencesNotificationModules = /notification-channels|notify-ledger|monitoring-adapter/.test(libSource);
  if (libImportCount !== 0 || libReferencesNotificationModules) {
    die(`replay lib must stay import-free of notification paths: imports=${libImportCount} refs=${libReferencesNotificationModules}`);
  }

  const receipt = {
    schema: "investment-alert-backtest-receipt/1",
    receipt_date: RECEIPT_DATE,
    story: "us-inv-alert-backtest",
    transport: "loopback-http",
    routes_prefix: "/api/investment-research",
    fixture: {
      indicator: INDICATOR,
      source: SOURCE,
      points: POINTS,
      rule: RULE,
      range: { from: REPLAY_REQUEST.from, to: REPLAY_REQUEST.to },
      gap: GAP_REQUEST,
    },
    ingest: { http_status: ingest.status, body: ingest.body },
    complete_replay: {
      request: REPLAY_REQUEST,
      http_status: completeReplay.status,
      body: completeBody,
    },
    missing_data_setup: {
      request: GAP_REQUEST,
      http_status: remove.status,
      body: remove.body,
    },
    coverage_after_gap: {
      request: REPLAY_REQUEST,
      http_status: coverage.status,
      body: coverage.body,
    },
    incomplete_replay: {
      request: REPLAY_REQUEST,
      http_status: incompleteReplay.status,
      body: incompleteBody,
    },
    no_notification: {
      notify_callbacks_invoked: notifyCalls.length,
      lib_import_count: libImportCount,
      lib_references_notification_modules: libReferencesNotificationModules,
      complete_replay_notifications_sent: completeBody.notifications_sent,
      incomplete_replay_notifications_sent: incompleteBody.notifications_sent,
    },
    schema_version: SCHEMA,
  };

  fs.mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
  fs.writeFileSync(RECEIPT_PATH, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  console.log(
    `captured ${path.relative(ROOT, RECEIPT_PATH)} date=${RECEIPT_DATE} ` +
    `complete_triggers=${completeBody.trigger_count} incomplete_triggers=${incompleteBody.trigger_count_label} ` +
    `missing_days=${incompleteBody.missing_days} notifications_sent=0`,
  );
} finally {
  await harness.close();
}