// server/routes/securities-quant —— 确定性量化工具 REST 面
// （product-blueprints/securities-trading.yaml us-sec-quant-evidence）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerSecuritiesQuantRoutes } from "./securities-quant.js";

function compilePattern(pattern) {
  const names = [];
  const source = pattern.split("/").map((seg) => {
    if (seg.startsWith(":")) {
      names.push(seg.slice(1));
      return "([^/]+)";
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("/");
  return { regex: new RegExp(`^${source}$`), names };
}

function harness() {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ ...compilePattern(pattern), handler }); },
    post: (pattern, handler) => { routes.post.push({ ...compilePattern(pattern), handler }); },
  };
  registerSecuritiesQuantRoutes({ app, env: {} });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const m = r.regex.exec(pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.names.map((name, i) => [name, decodeURIComponent(m[i + 1])]));
      return { handler: r.handler, params };
    }
    return null;
  };
  const call = (method, pathname, { body = {}, headers = {}, user = null, query = {} } = {}) => {
    const hit = match(method, pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({ params: hit.params, query, body, headers, user }, res);
    return { statusCode, body: json };
  };
  return { routes, call, match };
}

const DATES = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"];
const VALUES = [10, 20, 30, 40, 50];
const REQUEST = { dates: DATES, values: VALUES, as_of: "2026-01-05", window: 3 };
const URL_PATH = "/api/securities-trading/quant/tools/compute_sma";

test("acc-sec-5 REST：compute_sma 返回带步骤与参数的 evidence；调用者身份逐请求注入", () => {
  const { call } = harness();
  const res = call("post", URL_PATH, {
    body: { ...REQUEST, caller: "spoof@evil.io" },
    user: { email: "quant@example.com" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "securities-quant-evidence/1");
  assert.equal(res.body.tool, "compute_sma");
  assert.equal(res.body.caller, "quant@example.com");
  assert.equal(res.body.caller_source, "session");
  assert.equal(res.body.params.window, 3);
  assert.equal(res.body.warmup.value, 2);
  assert.deepEqual(res.body.value, [null, null, 20, 30, 40]);
  assert.ok(Array.isArray(res.body.evidence) && res.body.evidence.length === 3);
  for (const ev of res.body.evidence) {
    assert.equal(Object.keys(ev).join(","), "evidence_id,label,value,unit,as_of,source");
    assert.equal(ev.as_of, "2026-01-05");
    assert.equal(ev.source, "fd-quant:compute_sma(window=3)");
  }
  assert.deepEqual(
    res.body.evidence.map((e) => [e.label, e.value]),
    [["value length", 5], ["value first", 20], ["value last", 40]],
  );

  // 转发头身份（无 session 时）与 fd-quant 线身份头。
  const viaForwarded = call("post", URL_PATH, {
    body: REQUEST,
    headers: { "x-forwarded-email": "Quant@Example.com" },
  });
  assert.equal(viaForwarded.statusCode, 200);
  assert.equal(viaForwarded.body.caller, "quant@example.com");
  assert.equal(viaForwarded.body.caller_source, "x-forwarded-email");
  const viaLine = call("post", URL_PATH, {
    body: REQUEST,
    headers: { "x-fd-caller": "quant@example.com.1767000000.deadbeef" },
  });
  assert.equal(viaLine.body.caller, "quant@example.com");
  assert.equal(viaLine.body.caller_source, "x-fd-caller");
});

test("acc-sec-6 REST：工具清单可读；52 与「58 commercial tools」两读并存不裁决", () => {
  const { call } = harness();
  const res = call("get", "/api/securities-trading/quant/tools", {
    headers: { "x-forwarded-email": "reader@example.com" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "securities-quant-evidence/1");
  assert.equal(res.body.source, "fd-quant");
  assert.equal(res.body.caller, "reader@example.com");
  assert.ok(Array.isArray(res.body.tools) && res.body.tools.length >= 1);
  const names = res.body.tools.map((t) => t.name);
  assert.ok(names.includes("compute_sma"));
  assert.deepEqual(res.body.tool_names, names);
  const sma = res.body.tools.find((t) => t.name === "compute_sma");
  assert.deepEqual(sma.evidence_semantics.fields, [
    "evidence_id", "label", "value", "unit", "as_of", "source",
  ]);
  assert.equal(sma.params.window.default, 20);
  assert.equal(res.body.catalog_readings.domains_json_tools, 52);
  assert.equal(res.body.catalog_readings.market_catalog_description, "58 commercial tools");
  assert.equal(res.body.catalog_readings.conflict, true);
  assert.equal(res.body.catalog_readings.adjudicated, false);
});

test("REST 错误具名：缺 as_of / 越界数据 / 非法窗口 400，未知工具 404，不伪造结果", () => {
  const { call } = harness();
  const missing = call("post", URL_PATH, { body: { dates: DATES, values: VALUES, window: 3 } });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error.code, "MISSING_AS_OF");
  assert.equal("value" in missing.body, false);
  assert.equal("evidence" in missing.body, false);

  const future = call("post", URL_PATH, { body: { ...REQUEST, as_of: "2026-01-03" } });
  assert.equal(future.statusCode, 400);
  assert.equal(future.body.error.code, "FUTURE_DATA");
  assert.match(future.body.error.message, /2026-01-04/);
  assert.equal("value" in future.body, false);

  const badWindow = call("post", URL_PATH, { body: { ...REQUEST, window: 0 } });
  assert.equal(badWindow.statusCode, 400);
  assert.equal(badWindow.body.error.code, "INVALID_WINDOW");

  const unknown = call("post", "/api/securities-trading/quant/tools/compute_nope", { body: REQUEST });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.body.error.code, "UNKNOWN_TOOL");
});

test("真实 loopback HTTP：GET 工具清单 → POST compute_sma 拿到证据与注入身份", async () => {
  const { match } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const hit = match(req.method.toLowerCase(), url.pathname);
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
      if (!hit) {
        res.statusCode = 404;
        res.end();
        return;
      }
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        res.statusCode = 400;
        res.end();
        return;
      }
      hit.handler({
        params: hit.params,
        query: Object.fromEntries(url.searchParams.entries()),
        body,
        headers: req.headers,
      }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const toolsRes = await fetch(`${base}/api/securities-trading/quant/tools`, {
      headers: { "x-forwarded-email": "quant@example.com" },
    });
    assert.equal(toolsRes.status, 200);
    const tools = await toolsRes.json();
    assert.equal(tools.ok, true);
    assert.equal(tools.caller, "quant@example.com");
    assert.ok(tools.tools.some((t) => t.name === "compute_sma"));
    assert.equal(tools.catalog_readings.adjudicated, false);

    const callRes = await fetch(`${base}${URL_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-email": "quant@example.com" },
      body: JSON.stringify({ ...REQUEST, caller: "spoof@evil.io" }),
    });
    assert.equal(callRes.status, 200);
    const out = await callRes.json();
    assert.equal(out.ok, true);
    assert.equal(out.caller, "quant@example.com");
    assert.equal(out.caller_source, "x-forwarded-email");
    assert.deepEqual(out.value, [null, null, 20, 30, 40]);
    assert.deepEqual(out.params, { window: 3 });
    assert.deepEqual(out.warmup, { value: 2 });
    assert.equal(out.evidence.length, 3);
    assert.equal(out.evidence[0].source, "fd-quant:compute_sma(window=3)");
    assert.ok(out.evidence.every((ev) => ev.as_of === "2026-01-05"));

    const badRes = await fetch(`${base}${URL_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dates: DATES, values: VALUES }),
    });
    assert.equal(badRes.status, 400);
    const bad = await badRes.json();
    assert.equal(bad.error.code, "MISSING_AS_OF");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});