// server/routes/legal-text —— 法律文本按文书口径检索的 REST 面
// （product-blueprints/legal-text.yaml us-lt-caliber-retrieval）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { registerLegalTextRoutes } = await import("./legal-text.js");

function harness(ctx = {}) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerLegalTextRoutes({ app, ...ctx });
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
  return { routes, call };
}

test("真实 loopback HTTP：GET 按仅现行有效检索，逐条回口径维度（真盘语料 + 真网络）", async () => {
  const { routes } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    if (req.method === "GET" && url.pathname === "/api/legal-text/search") {
      routes.get["/api/legal-text/search"]({ query: Object.fromEntries(url.searchParams.entries()) }, send);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/legal-text/search") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => routes.post["/api/legal-text/search"]({ body: JSON.parse(raw || "{}") }, send));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/legal-text/search`;
    const a1 = await fetch(`${base}?q=${encodeURIComponent("合同")}&preset=effective-only`);
    assert.equal(a1.status, 200);
    const b1 = await a1.json();
    assert.equal(b1.ok, true);
    assert.ok(b1.hits.length >= 3);
    assert.ok(b1.hits.every((h) => h.caliber?.validity === "effective" && h.caliber?.doc_type_label && h.caliber?.level_label));

    const a2 = await fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "第一百零七条", validity: "effective" }),
    });
    assert.equal(a2.status, 200);
    const b2 = await a2.json();
    assert.equal(b2.total, 0);
    assert.equal(b2.empty_state?.code, "NO_RESULTS_UNDER_CALIBER");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("GET /api/legal-text/search：跨类型查询按仅现行有效过滤，命中带口径维度", () => {
  const { call } = harness();
  const r = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.caliber.validity, "effective");
  assert.ok(r.body.hits.length >= 3);
  for (const hit of r.body.hits) {
    assert.equal(hit.caliber.validity, "effective");
    assert.ok(hit.caliber.doc_type && hit.caliber.doc_type_label);
    assert.ok(hit.caliber.level && hit.caliber.level_label);
    assert.ok(hit.provenance.source && hit.provenance.stable_id && hit.provenance.as_of);
  }
});

test("POST /api/legal-text/search：口径过滤零命中返回空态，不混入放宽口径结果", () => {
  const { call } = harness();
  const r = call("post", "/api/legal-text/search", { body: { query: "第一百零七条", validity: "effective" } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.total, 0);
  assert.deepEqual(r.body.hits, []);
  assert.equal(r.body.empty_state.code, "NO_RESULTS_UNDER_CALIBER");
  assert.match(r.body.empty_state.message, /当前口径下无结果/);
  assert.ok(!JSON.stringify(r.body).includes("中华人民共和国合同法"));
});

test("GET /api/legal-text/search：非法口径取值返回 400 INVALID_FILTER", () => {
  const { call } = harness();
  const r = call("get", "/api/legal-text/search", { query: { q: "合同", doc_type: "bogus" } });
  assert.equal(r.statusCode, 400);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error.code, "INVALID_FILTER");
  assert.equal(r.body.error.field, "doc_type");
  assert.ok(Array.isArray(r.body.error.allowed));
});

test("POST /api/legal-text/search：嵌套 caliber 对象与顶层口径字段均可过滤", () => {
  const { call } = harness();
  const nested = call("post", "/api/legal-text/search", {
    body: { query: "合同", caliber: { validity: "现行有效", doc_type: "判例" } },
  });
  assert.equal(nested.statusCode, 200);
  assert.equal(nested.body.total, 1);
  assert.equal(nested.body.hits[0].stable_id, "case:sample:contract-breach");
  assert.equal(nested.body.hits[0].caliber.doc_type_label, "判例");
  assert.equal(nested.body.hits[0].caliber.validity_label, "现行有效");

  const bad = call("post", "/api/legal-text/search", {
    body: { query: "合同", caliber: { level: "galaxy" } },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error.code, "INVALID_FILTER");
  assert.equal(bad.body.error.field, "level");
});

test("GET /api/legal-text/calibers：返回三口径词表与预设", () => {
  const { call } = harness();
  const r = call("get", "/api/legal-text/calibers");
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(r.body.doc_types.map((x) => x.code), ["statute", "case", "govdoc"]);
  assert.ok(r.body.levels.length >= 3);
  assert.ok(r.body.validities.some((x) => x.code === "effective" && x.label === "现行有效"));
  assert.ok(r.body.presets.some((x) => x.id === "effective-only" && x.label === "仅现行有效"));
  assert.equal(r.body.corpus.name, "bundled-sample");
});

test("注入语料（ctx.legalTextCorpus）优先于内置样例语料", () => {
  const injected = {
    name: "injected",
    as_of: "2026-12-27",
    documents: [{
      stable_id: "case:1",
      title: "注入判例",
      text: "合同纠纷判决",
      doc_type: "case",
      level: "national",
      validity: "effective",
      source: "injected.cases",
      as_of: "2026-12-27",
    }],
  };
  const { call } = harness({ legalTextCorpus: injected });
  const r = call("get", "/api/legal-text/search", { query: { q: "合同", level: "national" } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.corpus.name, "injected");
  assert.equal(r.body.total, 1);
  assert.equal(r.body.hits[0].caliber.doc_type_label, "判例");
});