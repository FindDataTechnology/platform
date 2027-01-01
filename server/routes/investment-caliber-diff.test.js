// server/routes/investment-caliber-diff —— 投研同一指标两口径并排对比 REST 面
// （product-blueprints/investment-research.yaml us-inv-caliber-diff）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createCaliberDiffService } from "../../lib/investment-caliber-diff.js";
import { registerInvestmentCaliberDiffRoutes } from "./investment-caliber-diff.js";

const INDICATOR = "000001_close";
const RECONCILE = {
  indicator: INDICATOR,
  caliber: "对账",
  value: 12.5,
  source: "fd-daas-mcp · alerts_get_series_latest",
  as_of: "2026-12-27",
};
const FLASH = {
  indicator: INDICATOR,
  caliber: "快报",
  value: 12.1,
  source: "投研快报 · 每日盘后",
  as_of: "2026-12-28T08:30:00+08:00",
};

function harness() {
  const service = createCaliberDiffService({ now: () => Date.parse("2026-12-28T03:00:00.000Z") });
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => {
      routes.get[p] = h;
    },
    post: (p, h) => {
      routes.post[p] = h;
    },
  };
  registerInvestmentCaliberDiffRoutes({ app, caliberDiffService: service });
  const call = async (method, p, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        json = payload;
        return this;
      },
    };
    await routes[method][p]({ query, body }, res);
    return { statusCode, body: json };
  };
  return { routes, call, service };
}

test("REST：登记两口径读数 → 并排对比返回数值/差值与各自出处/时点；缺口径明示缺报", async () => {
  const { call } = harness();

  const recorded = await call("post", "/api/investment-research/caliber-readings", {
    body: { readings: [RECONCILE, FLASH] },
  });
  assert.equal(recorded.statusCode, 200);
  assert.equal(recorded.body.ok, true);
  assert.equal(recorded.body.recorded, 2);

  const diff = await call("post", "/api/investment-research/caliber-diff", {
    body: { indicator: INDICATOR },
  });
  assert.equal(diff.statusCode, 200);
  assert.equal(diff.body.ok, true);
  assert.equal(diff.body.comparable, true);
  assert.equal(diff.body.delta, 0.4);
  assert.equal(diff.body.delta_definition, "对账 − 快报");
  assert.equal(diff.body.calibers[0].caliber, "reconcile");
  assert.equal(diff.body.calibers[0].label, "对账");
  assert.equal(diff.body.calibers[0].value, 12.5);
  assert.equal(diff.body.calibers[0].source, RECONCILE.source);
  assert.equal(diff.body.calibers[0].as_of, "2026-12-27");
  assert.equal(diff.body.calibers[1].caliber, "flash");
  assert.equal(diff.body.calibers[1].value, 12.1);
  assert.equal(diff.body.calibers[1].source, FLASH.source);
  assert.equal(diff.body.calibers[1].as_of, FLASH.as_of);

  const viaGet = await call("get", "/api/investment-research/caliber-diff", {
    query: { indicator: INDICATOR, calibers: "快报,对账" },
  });
  assert.equal(viaGet.statusCode, 200);
  assert.equal(viaGet.body.delta, -0.4);
  assert.equal(viaGet.body.delta_definition, "快报 − 对账");

  const listed = await call("get", "/api/investment-research/caliber-readings", {
    query: { indicator: INDICATOR },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.count, 2);

  // 仅登记了对账口径的指标：对比返回 200，但快报口径明示缺报、差值为 null。
  await call("post", "/api/investment-research/caliber-readings", {
    body: { indicator: "000001_ma10", caliber: "reconcile", value: 8.8, source: "对账底稿", as_of: "2026-12-27" },
  });
  const missing = await call("post", "/api/investment-research/caliber-diff", {
    body: { indicator: "000001_ma10" },
  });
  assert.equal(missing.statusCode, 200);
  assert.equal(missing.body.comparable, false);
  assert.equal(missing.body.delta, null);
  assert.deepEqual(missing.body.missing_calibers, ["flash"]);
  assert.equal(missing.body.calibers[1].status, "missing");
  assert.equal(missing.body.calibers[1].value, null);
  assert.equal(missing.body.calibers[1].message, "该口径缺报");
  assert.match(missing.body.missing_message, /该口径缺报/);
});

test("REST：非法入参回 400 具名错误码，不落读数", async () => {
  const { call, service } = harness();

  const badValue = await call("post", "/api/investment-research/caliber-readings", {
    body: { ...RECONCILE, value: "NaN" },
  });
  assert.equal(badValue.statusCode, 400);
  assert.equal(badValue.body.ok, false);
  assert.equal(badValue.body.error.code, "INVALID_VALUE");

  const badSource = await call("post", "/api/investment-research/caliber-readings", {
    body: { ...RECONCILE, source: "" },
  });
  assert.equal(badSource.statusCode, 400);
  assert.equal(badSource.body.error.code, "INVALID_SOURCE");

  const badCaliper = await call("post", "/api/investment-research/caliber-diff", {
    body: { indicator: INDICATOR, calibers: ["reconcile", "wind"] },
  });
  assert.equal(badCaliper.statusCode, 400);
  assert.equal(badCaliper.body.error.code, "INVALID_CALIBER");

  const badIndicator = await call("get", "/api/investment-research/caliber-diff", {
    query: {},
  });
  assert.equal(badIndicator.statusCode, 400);
  assert.equal(badIndicator.body.error.code, "INVALID_INDICATOR");

  assert.equal(service.readings().count, 0);
});

test("真实 loopback HTTP：登记读数 → GET 并排对比 → 缺报口径明示「该口径缺报」", async () => {
  const { routes } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) {
        res.statusCode = code;
        return this;
      },
      json(payload) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return this;
      },
    };
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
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

    const recorded = await post("/caliber-readings", { readings: [RECONCILE, FLASH] });
    assert.equal(recorded.status, 200);
    assert.equal(recorded.body.recorded, 2);

    const diffRes = await fetch(`${base}/caliber-diff?indicator=${encodeURIComponent(INDICATOR)}`);
    assert.equal(diffRes.status, 200);
    const diff = await diffRes.json();
    assert.equal(diff.comparable, true);
    assert.equal(diff.delta, 0.4);
    assert.equal(diff.calibers[0].source, RECONCILE.source);
    assert.equal(diff.calibers[0].as_of, RECONCILE.as_of);
    assert.equal(diff.calibers[1].source, FLASH.source);
    assert.equal(diff.calibers[1].as_of, FLASH.as_of);

    await post("/caliber-readings", {
      indicator: "000300_close",
      caliber: "flash",
      value: 5,
      source: "投研快报",
      as_of: "2026-12-28",
    });
    const missingRes = await post("/caliber-diff", { indicator: "000300_close" });
    assert.equal(missingRes.status, 200);
    assert.equal(missingRes.body.comparable, false);
    assert.equal(missingRes.body.delta, null);
    assert.equal(missingRes.body.calibers[0].status, "missing");
    assert.equal(missingRes.body.calibers[0].value, null);
    assert.equal(missingRes.body.calibers[0].message, "该口径缺报");
    assert.equal(missingRes.body.calibers[1].value, 5);
    assert.equal(missingRes.body.calibers[1].source, "投研快报");
    assert.equal(missingRes.body.calibers[1].as_of, "2026-12-28");

    const badRes = await post("/caliber-diff", { indicator: "000300_close", calibers: ["对账", "对账"] });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.body.error.code, "INVALID_CALIBER");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});