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
  // 异步路由（引证导出）用：等待 handler 返回的 Promise 落定后再读响应。
  const callAsync = async (method, path, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    await routes[method][path]({ query, body }, res);
    return { statusCode, body: json };
  };
  return { routes, call, callAsync };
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

test("POST /api/legal-text/citations/export：对结果集整批导出引证清单，条数与命中数一致", async () => {
  const { call, callAsync } = harness();
  const searchRes = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
  assert.equal(searchRes.statusCode, 200);
  const hitCount = searchRes.body.hits.length;
  assert.ok(hitCount >= 3);

  // 把 /search 的返回体原样交给导出路由
  const r = await callAsync("post", "/api/legal-text/citations/export", { body: searchRes.body });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.total, hitCount);
  assert.equal(r.body.items.length, hitCount);
  assert.equal(r.body.complete, true);
  assert.equal(r.body.format, "markdown");
  for (const [i, item] of r.body.items.entries()) {
    const hit = searchRes.body.hits[i];
    assert.deepEqual(item.provenance, hit.provenance);
    assert.equal(item.excerpt, hit.excerpt);
    assert.equal(item.search_caliber.query, "合同");
    assert.equal(item.search_caliber.validity_label, "现行有效");
    assert.ok(item.source_status.reachable);
  }
  assert.ok(r.body.content.includes("出处："));
});

test("GET /api/legal-text/citations/export：按检索参数现查现导，format=csv 可下载", async () => {
  const { callAsync } = harness();
  const r = await callAsync("get", "/api/legal-text/citations/export", {
    query: { q: "合同", preset: "effective-only", format: "csv" },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.format, "csv");
  assert.ok(r.body.items.length >= 3);
  const lines = r.body.content.split("\r\n");
  assert.equal(lines.length, r.body.items.length + 1);
  assert.ok(lines[0].includes("原文摘录") && lines[0].includes("检索口径"));
});

test("POST /api/legal-text/citations/export：出处不可达条目明示「出处不可达」并保留在清单内", async () => {
  const { call, callAsync } = harness({
    citationSourceChecker: (hit) => (hit.stable_id === "statute:civil-code:577"
      ? { reachable: false, reason: "源站不可达" }
      : true),
  });
  const searchRes = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
  const hitCount = searchRes.body.hits.length;
  assert.ok(searchRes.body.hits.some((h) => h.stable_id === "statute:civil-code:577"));

  const r = await callAsync("post", "/api/legal-text/citations/export", { body: searchRes.body });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.items.length, hitCount, "不可达条目不得被剔除");
  assert.equal(r.body.unreachable_count, 1);
  const broken = r.body.items.find((item) => item.stable_id === "statute:civil-code:577");
  assert.equal(broken.source_status.reachable, false);
  assert.ok(broken.source_status.label.includes("出处不可达"));
  assert.ok(r.body.content.includes("出处不可达"));
  assert.ok(r.body.content.includes("statute:civil-code:577"));
});

test("POST /api/legal-text/citations/export：total 与 hits 数不符返回 400 INCOMPLETE_RESULT_SET", async () => {
  const { call, callAsync } = harness();
  const searchRes = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
  const truncated = { ...searchRes.body, hits: searchRes.body.hits.slice(0, 1) };
  const r = await callAsync("post", "/api/legal-text/citations/export", { body: truncated });
  assert.equal(r.statusCode, 400);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error.code, "INCOMPLETE_RESULT_SET");
});

test("POST /api/legal-text/citations/export：无结果集时按检索参数现查现导，非法口径返回 400", async () => {
  const { callAsync } = harness();
  const ok = await callAsync("post", "/api/legal-text/citations/export", {
    body: { query: "合同", preset: "effective-only", format: "json" },
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.ok, true);
  assert.ok(ok.body.items.length >= 3);
  assert.equal(JSON.parse(ok.body.content).items.length, ok.body.items.length);

  const bad = await callAsync("post", "/api/legal-text/citations/export", {
    body: { query: "合同", doc_type: "bogus" },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error.code, "INVALID_FILTER");

  const badFormat = await callAsync("post", "/api/legal-text/citations/export", {
    body: { query: "合同", format: "docx" },
  });
  assert.equal(badFormat.statusCode, 400);
  assert.equal(badFormat.body.error.code, "UNSUPPORTED_FORMAT");
});

test("真实 loopback HTTP：POST 引证清单导出经过真实网络与路由", async () => {
  const { routes } = harness({
    citationSourceChecker: (hit) => (hit.stable_id === "statute:civil-code:577"
      ? { reachable: false, reason: "源站不可达" }
      : true),
  });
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
    if (req.method === "POST" && url.pathname === "/api/legal-text/citations/export") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => { void routes.post["/api/legal-text/citations/export"]({ body: JSON.parse(raw || "{}") }, send); });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    const searchRes = await fetch(`${origin}/api/legal-text/search?q=${encodeURIComponent("合同")}&preset=effective-only`);
    const searchBody = await searchRes.json();
    assert.ok(searchBody.hits.length >= 3);

    const exportRes = await fetch(`${origin}/api/legal-text/citations/export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...searchBody, format: "markdown" }),
    });
    assert.equal(exportRes.status, 200);
    const exported = await exportRes.json();
    assert.equal(exported.ok, true);
    assert.equal(exported.items.length, searchBody.hits.length);
    assert.ok(exported.content.includes("出处不可达"));
    assert.ok(exported.content.includes("检索口径："));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});