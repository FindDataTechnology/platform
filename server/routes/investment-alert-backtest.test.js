// server/routes/investment-alert-backtest —— 投研告警规则历史回放 REST 面
// （product-blueprints/investment-research.yaml us-inv-alert-backtest）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AlertHistoryArchive, DAY_MS, INCOMPLETE_LABEL, SCHEMA } from "../../lib/investment-alert-backtest.js";
import { registerInvestmentAlertBacktestRoutes } from "./investment-alert-backtest.js";

const INDICATOR = "000001_close";
const SOURCE = "astock";
const START = Date.UTC(2026, 0, 1);
const VALUES = [10, 11, 12, 15, 13, 9, 12, 16, 18, 11];
const POINTS = VALUES.map((value, i) => ({
  date: new Date(START + i * DAY_MS).toISOString().slice(0, 10),
  value,
}));
const RULE = { id: "close-above-13", indicator: INDICATOR, source: SOURCE, operator: "gt", threshold: 13 };
const REPLAY_BODY = { rule: RULE, from: "2026-01-01", to: "2026-01-10" };

function harness(archive = new AlertHistoryArchive(), extraCtx = {}) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerInvestmentAlertBacktestRoutes({ app, alertHistoryArchive: archive, ...extraCtx });
  const call = (method, path, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    routes[method][path]({ query, body }, res);
    return { statusCode, body: json };
  };
  return { routes, call, archive };
}

test("REST：写入历史 → 回放返回触发次数/时点/摘要，且不触发任何通知", () => {
  const notifyCalls = [];
  const { call } = harness(new AlertHistoryArchive(), {
    notify: (...args) => notifyCalls.push(args),
    deliver: (...args) => notifyCalls.push(args),
  });

  const ingested = call("post", "/api/investment-research/alert-history", {
    body: { indicator: INDICATOR, source: SOURCE, points: POINTS },
  });
  assert.equal(ingested.statusCode, 200);
  assert.equal(ingested.body.ok, true);
  assert.equal(ingested.body.inserted, 10);

  const res = call("post", "/api/investment-research/alert-backtest", { body: REPLAY_BODY });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, SCHEMA);
  assert.equal(res.body.complete, true);
  assert.equal(res.body.trigger_count, 3);
  assert.deepEqual(res.body.triggers.map((t) => t.ts), [
    "2026-01-04T00:00:00.000Z",
    "2026-01-08T00:00:00.000Z",
    "2026-01-09T00:00:00.000Z",
  ]);
  for (const trigger of res.body.triggers) {
    assert.ok(trigger.summary.includes(INDICATOR));
    assert.ok(trigger.summary.includes(String(trigger.value)));
  }
  assert.equal(res.body.notifications_sent, 0);
  assert.deepEqual(res.body.notifications, []);
  assert.equal(notifyCalls.length, 0, "回放路由不得调用任何通知/投递");
  assert.ok(!JSON.stringify(res.body).includes(INCOMPLETE_LABEL), "完整回放不得标注基于不完整数据");

  const listed = call("get", "/api/investment-research/alert-history");
  assert.equal(listed.statusCode, 200);
  assert.deepEqual(listed.body.series, [{
    indicator: INDICATOR,
    source: SOURCE,
    points: 10,
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-01-10T00:00:00.000Z",
  }]);
});

test("REST：历史区间缺数据 → 200 报缺失区间 + 触发次数标注「基于不完整数据」", () => {
  const { call, archive } = harness();
  archive.ingest({ indicator: INDICATOR, source: SOURCE, points: POINTS });
  const removed = call("post", "/api/investment-research/alert-history/remove-range", {
    body: { indicator: INDICATOR, source: SOURCE, from: "2026-01-05", to: "2026-01-07" },
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.removed, 3);

  const coverage = call("post", "/api/investment-research/alert-backtest/coverage", { body: REPLAY_BODY });
  assert.equal(coverage.statusCode, 200);
  assert.equal(coverage.body.complete, false);
  assert.equal(coverage.body.missing_days, 3);

  const res = call("post", "/api/investment-research/alert-backtest", { body: REPLAY_BODY });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.complete, false);
  assert.equal(res.body.data_complete, false);
  assert.deepEqual(res.body.missing, [{
    indicator: INDICATOR,
    source: SOURCE,
    from: "2026-01-05T00:00:00.000Z",
    to: "2026-01-07T00:00:00.000Z",
    missing_days: 3,
  }]);
  assert.ok(res.body.missing_summary.includes("历史区间数据缺失"));
  assert.equal(res.body.trigger_count, 3);
  assert.equal(res.body.count_note, "基于不完整数据");
  assert.equal(res.body.trigger_count_label, "3（基于不完整数据）");
  assert.equal(res.body.summary.trigger_count_label, "3（基于不完整数据）");
  assert.equal(res.body.notifications_sent, 0);
});

test("REST：cleanup 清档后回放报缺失；非法规则/区间返回 400 且具名", () => {
  const { call, archive } = harness();
  archive.ingest({ indicator: INDICATOR, source: SOURCE, points: POINTS });

  const cleaned = call("post", "/api/investment-research/alert-history/cleanup", {
    body: { before: "2026-01-04", indicator: INDICATOR },
  });
  assert.equal(cleaned.statusCode, 200);
  assert.equal(cleaned.body.removed, 3);

  const res = call("post", "/api/investment-research/alert-backtest", { body: REPLAY_BODY });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.complete, false);
  assert.deepEqual(res.body.missing.map((m) => [m.from, m.to, m.missing_days]), [
    ["2026-01-01T00:00:00.000Z", "2026-01-03T00:00:00.000Z", 3],
  ]);
  assert.equal(res.body.trigger_count_label, "3（基于不完整数据）");

  const badRule = call("post", "/api/investment-research/alert-backtest", {
    body: { rule: { indicator: INDICATOR, operator: "between", threshold: 1 }, from: "2026-01-01", to: "2026-01-04" },
  });
  assert.equal(badRule.statusCode, 400);
  assert.equal(badRule.body.ok, false);
  assert.equal(badRule.body.error.code, "INVALID_RULE");

  const badRange = call("post", "/api/investment-research/alert-backtest", {
    body: { rule: RULE, from: "2026-01-10", to: "2026-01-01" },
  });
  assert.equal(badRange.statusCode, 400);
  assert.equal(badRange.body.error.code, "INVALID_RANGE");

  const badIngest = call("post", "/api/investment-research/alert-history", {
    body: { indicator: INDICATOR, source: SOURCE, points: [{ date: "2026-01-04", value: 999 }] },
  });
  assert.equal(badIngest.statusCode, 400);
  assert.equal(badIngest.body.error.code, "POINT_CONFLICT");
});

test("真实 loopback HTTP：POST 历史 → POST 回放 → 缺数据回放标注不完整", async () => {
  const { routes } = harness();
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
      const body = raw ? JSON.parse(raw) : {};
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
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/investment-research`;
    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };

    const ingested = await post("/alert-history", { indicator: INDICATOR, source: SOURCE, points: POINTS });
    assert.equal(ingested.status, 200);
    assert.equal(ingested.body.inserted, 10);

    const okRun = await post("/alert-backtest", REPLAY_BODY);
    assert.equal(okRun.status, 200);
    assert.equal(okRun.body.trigger_count, 3);
    assert.equal(okRun.body.notifications_sent, 0);

    const cut = await post("/alert-history/remove-range", {
      indicator: INDICATOR,
      source: SOURCE,
      from: "2026-01-08",
      to: "2026-01-09",
    });
    assert.equal(cut.status, 200);
    assert.equal(cut.body.removed, 2);

    const partial = await post("/alert-backtest", REPLAY_BODY);
    assert.equal(partial.status, 200);
    assert.equal(partial.body.complete, false);
    assert.equal(partial.body.count_note, "基于不完整数据");
    assert.ok(partial.body.trigger_count_label.includes("基于不完整数据"));
    assert.deepEqual(partial.body.missing, [{
      indicator: INDICATOR,
      source: SOURCE,
      from: "2026-01-08T00:00:00.000Z",
      to: "2026-01-09T00:00:00.000Z",
      missing_days: 2,
    }]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});