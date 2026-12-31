// server/routes/legal-text —— 法律文本检索 / 引文回链 / 引证导出 REST 面
// （product-blueprints/legal-text.yaml us-lt-caliber-retrieval、us-lt-cited-conclusion；
// product-blueprints/serious-text.yaml us-st-citation-export）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const { registerLegalTextRoutes } = await import("./legal-text.js");
const { loadCorpusFile, loadDefaultCorpus } = await import("../../lib/legal-text-caliber.js");

function matchRoute(routes, method, pathname) {
  const table = routes[method] ?? {};
  if (table[pathname]) return { handler: table[pathname], params: {} };
  const parts = pathname.split("/");
  for (const [pattern, handler] of Object.entries(table)) {
    if (!pattern.includes(":")) continue;
    const patternParts = pattern.split("/");
    if (patternParts.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < patternParts.length; i += 1) {
      const part = patternParts[i];
      if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(parts[i]);
      else if (part !== parts[i]) { ok = false; break; }
    }
    if (ok) return { handler, params };
  }
  return null;
}

function harness(ctx = {}) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerLegalTextRoutes({ app, ...ctx });
  const callPath = (method, pathname, { query = {}, body = {}, params = {}, headers = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    const matched = matchRoute(routes, method, pathname);
    if (!matched) throw new Error(`未注册路由：${method.toUpperCase()} ${pathname}`);
    matched.handler({ query, body, params: { ...matched.params, ...params }, headers }, res);
    return { statusCode, body: json };
  };
  const call = (method, pathname, opts = {}) => callPath(method, pathname, opts);
  // 异步路由（引证导出）用：等待 handler 返回的 Promise 落定后再读响应。
  const callAsync = async (method, pathname, { query = {}, body = {}, params = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    const matched = matchRoute(routes, method, pathname);
    if (!matched) throw new Error(`未注册路由：${method.toUpperCase()} ${pathname}`);
    await matched.handler({ query, body, params: { ...matched.params, ...params } }, res);
    return { statusCode, body: json };
  };
  return { routes, call, callAsync, callPath };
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

test("us-st-not-legal-advice：GET/POST /api/legal-text/search 信封带可机读边界声明", () => {
  const { call } = harness();
  const responses = [
    call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } }),
    call("post", "/api/legal-text/search", { body: { query: "第一百零七条", validity: "effective" } }),
    call("get", "/api/legal-text/search", { query: { q: "不存在的检索词xyz" } }),
  ];
  for (const r of responses) {
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.ok, true);
    assert.match(r.body.disclaimer, /不是法律意见/);
    assert.match(r.body.disclaimer, /人工复核/);
    assert.equal(r.body.boundary?.not_legal_advice, true);
    assert.equal(r.body.boundary?.requires_human_review, true);
    assert.equal(r.body.boundary?.disclaimer, r.body.disclaimer);
  }
});

test("us-st-not-legal-advice：类案检索路由信封同样带可机读边界声明（命中与空态）", () => {
  const { call } = harness();
  const facts = "出卖人交付的货物不符合合同约定，买受人请求继续履行合同并赔偿损失";
  for (const r of [
    call("post", "/api/legal-text/similar-cases", { body: { facts } }),
    call("get", "/api/legal-text/similar-cases", { query: { q: "交通事故人身损害赔偿" } }),
  ]) {
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.ok, true);
    assert.match(r.body.disclaimer, /不是法律意见/);
    assert.equal(r.body.boundary?.not_legal_advice, true);
    assert.equal(r.body.boundary?.requires_human_review, true);
    assert.equal(r.body.boundary?.disclaimer, r.body.disclaimer);
  }
});

test("us-st-not-legal-advice：导出路由声明随产物同行，csv 每行不丢", async () => {
  const { callAsync } = harness();
  const csv = await callAsync("get", "/api/legal-text/citations/export", {
    query: { q: "合同", preset: "effective-only", format: "csv" },
  });
  assert.equal(csv.statusCode, 200);
  assert.equal(csv.body.ok, true);
  assert.match(csv.body.disclaimer, /不是法律意见/);
  assert.equal(csv.body.boundary?.not_legal_advice, true);
  assert.equal(csv.body.boundary?.requires_human_review, true);
  const lines = csv.body.content.split("\r\n");
  assert.ok(lines[0].includes("边界声明"));
  assert.ok(lines.slice(1).every((line) => line.includes(csv.body.disclaimer)), "CSV 行内应带声明");

  const md = await callAsync("post", "/api/legal-text/citations/export", {
    body: { query: "合同", preset: "effective-only", format: "markdown" },
  });
  assert.equal(md.statusCode, 200);
  assert.ok(md.body.content.includes(md.body.disclaimer));
  assert.equal(md.body.boundary?.not_legal_advice, true);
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

test("us-lt-cited-conclusion A1：真实 loopback HTTP 检索后沿引用回链读到原文段落", async () => {
  const { routes } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    if (req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const matched = matchRoute(routes, "post", url.pathname);
        if (!matched) { res.statusCode = 404; res.end(); return; }
        matched.handler({ body: JSON.parse(raw || "{}"), params: matched.params }, send);
      });
      return;
    }
    const matched = req.method === "GET" ? matchRoute(routes, "get", url.pathname) : null;
    if (!matched) { res.statusCode = 404; res.end(); return; }
    matched.handler({ query: Object.fromEntries(url.searchParams.entries()), params: matched.params }, send);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    const search = await fetch(`${origin}/api/legal-text/search?q=${encodeURIComponent("合同")}&preset=effective-only`);
    assert.equal(search.status, 200);
    const result = await search.json();
    assert.ok(result.hits.length >= 3);
    assert.ok(result.hits.every((hit) => hit.conclusions === undefined && hit.conclusion?.citations?.length >= 1));

    const hit = result.hits[0];
    const citation = hit.citations[0];
    assert.ok(citation.stable_id && citation.paragraph >= 1 && citation.quote);
    assert.match(citation.anchor, new RegExp(`#p${citation.paragraph}$`));

    const paragraphRes = await fetch(`${origin}${citation.url}`);
    assert.equal(paragraphRes.status, 200);
    const paragraphBody = await paragraphRes.json();
    assert.equal(paragraphBody.ok, true);
    assert.equal(paragraphBody.reachable, true);
    assert.equal(paragraphBody.stable_id, citation.stable_id);
    assert.equal(paragraphBody.paragraph, citation.paragraph);
    assert.equal(paragraphBody.quote, citation.quote);

    const docRes = await fetch(`${origin}${citation.backlink.split("#")[0]}`);
    assert.equal(docRes.status, 200);
    const docBody = await docRes.json();
    assert.equal(docBody.found, true);
    assert.equal(docBody.reachable, true);
    assert.equal(docBody.document.stable_id, citation.stable_id);
    const target = docBody.paragraphs.find((p) => p.number === citation.paragraph);
    assert.ok(target, "文档回链视图应含被引用段落");
    assert.equal(target.anchor, `p${citation.paragraph}`);
    assert.equal(target.text, citation.quote);

    const resolveRes = await fetch(`${origin}${citation.resolve_url}`);
    assert.equal(resolveRes.status, 200);
    const resolved = await resolveRes.json();
    assert.equal(resolved.ok, true);
    assert.equal(resolved.reachable, true);
    assert.equal(resolved.quote, citation.quote);
    assert.equal(resolved.anchor, citation.anchor);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("us-lt-cited-conclusion A2：来源缺失或不可读仍返回结论与引用，显式标注「出处不可达」", () => {
  const missingSourceCorpus = {
    name: "broken-sources",
    as_of: "2026-12-27",
    documents: [
      {
        stable_id: "statute:missing-source:1",
        title: "来源缺失法条",
        text: "合同违约应当承担赔偿责任。",
        doc_type: "statute",
        level: "national",
        validity: "effective",
        as_of: "2026-12-27",
      },
      {
        stable_id: "statute:unreadable-source:1",
        title: "来源不可读法条",
        text: "合同解除应当通知相对方。",
        doc_type: "statute",
        level: "national",
        validity: "effective",
        source: "file-source",
        source_path: "/tmp/legal-text-does-not-exist-404.txt",
        as_of: "2026-12-27",
      },
    ],
  };
  const { call } = harness({ legalTextCorpus: missingSourceCorpus });
  const search = call("get", "/api/legal-text/search", { query: { q: "合同" } });
  assert.equal(search.statusCode, 200);
  assert.equal(search.body.total, 2, "来源缺失/不可读不得丢掉结论");
  for (const hit of search.body.hits) {
    assert.ok(hit.citations.length >= 1, "不得静默去掉引用冒充无出处结论");
    assert.equal(hit.citations[0].reachable, false);
    assert.equal(hit.source_status.status, "unreachable");
    assert.ok(hit.source_status.label.includes("出处不可达"));
    assert.ok(hit.label.includes("出处不可达"));
    assert.ok(hit.warnings.includes("出处不可达"));
    assert.ok(hit.citation.warnings.includes("出处不可达"));
    assert.ok(hit.conclusion.citations.length >= 1);
  }

  const first = search.body.hits[0];
  const expand = call("post", "/api/legal-text/citations/expand", { body: { hit: first } });
  assert.equal(expand.statusCode, 200);
  assert.doesNotThrow(() => JSON.stringify(expand.body), "展开响应必须可 JSON 序列化");
  assert.equal(expand.body.citations.length, first.citations.length);
  assert.equal(expand.body.reachable, false);
  assert.ok(expand.body.label.includes("出处不可达"));
  assert.ok(expand.body.citations.every((c) => c.reachable === false && c.label.includes("出处不可达")));
  assert.equal(expand.body.conclusion.reachable, false);
  assert.ok(expand.body.conclusion.citations.length >= 1);

  const expandFromConclusion = call("post", "/api/legal-text/citations/expand", { body: { conclusion: first } });
  assert.equal(expandFromConclusion.statusCode, 200);
  assert.doesNotThrow(() => JSON.stringify(expandFromConclusion.body));
  assert.equal(expandFromConclusion.body.citations.length, first.citations.length);
  assert.ok(expandFromConclusion.body.label.includes("出处不可达"));

  const resolve = call("get", "/api/legal-text/citations/resolve", {
    query: { stable_id: first.stable_id, paragraph: String(first.citation.paragraph) },
  });
  assert.equal(resolve.statusCode, 200);
  assert.equal(resolve.body.ok, true);
  assert.equal(resolve.body.reachable, false);
  assert.ok(resolve.body.label.includes("出处不可达"));
  assert.equal(resolve.body.quote, first.citation.quote);

  const postResolve = call("post", "/api/legal-text/citations/resolve", { body: { citation: first.citation } });
  assert.equal(postResolve.statusCode, 200);
  assert.equal(postResolve.body.reachable, false);
  assert.ok(postResolve.body.label.includes("出处不可达"));

  const paragraphPath = `/api/legal-text/documents/${encodeURIComponent(first.stable_id)}/paragraphs/${first.citation.paragraph}`;
  const paragraph = call("get", paragraphPath);
  assert.equal(paragraph.statusCode, 200);
  assert.equal(paragraph.body.reachable, false);
  assert.ok(paragraph.body.label.includes("出处不可达"));
  assert.equal(paragraph.body.citation.reachable, false);

  const docPath = `/api/legal-text/documents/${encodeURIComponent(first.stable_id)}`;
  const doc = call("get", docPath);
  assert.equal(doc.statusCode, 200);
  assert.equal(doc.body.reachable, false);
  assert.ok(doc.body.label.includes("出处不可达"));

  const ghost = call("get", "/api/legal-text/documents/statute%3Aghost%3A1");
  assert.equal(ghost.statusCode, 404);
  assert.equal(ghost.body.error.code, "CITATION_SOURCE_UNREACHABLE");
  assert.ok(ghost.body.label.includes("出处不可达"));
});
test("us-st-citation-validity：POST /api/legal-text/citations/revisit 逐条回访导出清单，原文一致且带链接", async () => {
  const { callAsync } = harness();
  const exported = await callAsync("post", "/api/legal-text/citations/export", {
    body: { query: "合同", preset: "effective-only", format: "json" },
  });
  assert.equal(exported.statusCode, 200);
  assert.equal(exported.body.ok, true);
  assert.ok(exported.body.items.every((item) => item.url), "导出清单条目应带原文链接");

  const revisited = await callAsync("post", "/api/legal-text/citations/revisit", {
    body: { citation_list: exported.body, format: "markdown" },
  });
  assert.equal(revisited.statusCode, 200);
  assert.equal(revisited.body.ok, true);
  assert.equal(revisited.body.total, exported.body.total);
  assert.equal(revisited.body.items.length, exported.body.total, "回访不得丢条");
  assert.equal(revisited.body.counts.verified, exported.body.total);
  assert.equal(revisited.body.counts.unreachable, 0);
  assert.ok(revisited.body.content.includes("回访状态：回访一致"));
  assert.ok(revisited.body.content.includes("原文链接："));
  for (const item of revisited.body.items) {
    assert.equal(item.revisit_status, "verified");
    assert.equal(item.revisit.excerpt_matches, true);
    assert.ok(item.url);
    assert.ok(item.provenance.source && item.provenance.stable_id && item.provenance.as_of);
  }

  const fromQuery = await callAsync("post", "/api/legal-text/citations/revisit", {
    body: { query: "合同", preset: "effective-only" },
  });
  assert.equal(fromQuery.statusCode, 200);
  assert.equal(fromQuery.body.ok, true);
  assert.equal(fromQuery.body.counts.verified, fromQuery.body.total);
});

test("us-st-citation-validity：回访路由标注「已撤下」并保留采集时点，不可回访条目不丢", async () => {
  const { callAsync } = harness({
    citationRevisitor: (item) => {
      if (item.stable_id === "statute:old:1") return { status: "withdrawn", reason: "源站已撤下该条文" };
      if (item.stable_id === "statute:ghost:2") return { reachable: false, reason: "源站 503" };
      return { text: "现行条文正文" };
    },
  });
  const list = {
    query: "合同",
    total: 3,
    items: [
      {
        stable_id: "statute:old:1",
        title: "旧条文",
        provenance: { source: "src.site", stable_id: "statute:old:1", as_of: "2026-11-30" },
        excerpt: "旧条文正文",
      },
      {
        stable_id: "statute:ghost:2",
        title: "不可达条文",
        provenance: { source: "src.site", stable_id: "statute:ghost:2", as_of: "2026-11-30" },
        excerpt: "不可达条文正文",
      },
      {
        stable_id: "statute:ok:3",
        title: "现行条文",
        provenance: { source: "src.site", stable_id: "statute:ok:3", as_of: "2026-11-30" },
        excerpt: "现行条文正文",
      },
    ],
  };
  const res = await callAsync("post", "/api/legal-text/citations/revisit", {
    body: { citation_list: list, format: "markdown" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.total, 3);
  assert.equal(res.body.counts.withdrawn, 1);
  assert.equal(res.body.counts.unreachable, 1);
  assert.equal(res.body.counts.verified, 1);

  const old = res.body.items.find((item) => item.stable_id === "statute:old:1");
  assert.equal(old.revisit_status, "withdrawn");
  assert.ok(old.revisit.label.includes("已撤下"));
  assert.equal(old.collected_at, "2026-11-30");
  assert.equal(old.provenance.as_of, "2026-11-30");
  const ghost = res.body.items.find((item) => item.stable_id === "statute:ghost:2");
  assert.equal(ghost.revisit_status, "unreachable");
  assert.ok(ghost.revisit.label.includes("不可回访"));
  assert.ok(res.body.content.includes("已撤下"));
  assert.ok(res.body.content.includes("2026-11-30"));
  assert.ok(res.body.content.includes("不可回访"));

  const bad = await callAsync("post", "/api/legal-text/citations/revisit", { body: { items: "nope" } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error.code, "INVALID_CITATION_LIST");

  const incomplete = await callAsync("post", "/api/legal-text/citations/revisit", {
    body: { citation_list: { total: 2, items: [list.items[0]] } },
  });
  assert.equal(incomplete.statusCode, 400);
  assert.equal(incomplete.body.error.code, "INCOMPLETE_CITATION_LIST");
});

function timeValidityCorpus() {
  return {
    name: "time-validity-sample",
    as_of: "2026-12-28",
    documents: [
      {
        stable_id: "statute:demo:1:v1999",
        title: "样例法 第一条",
        doc_type: "statute",
        level: "national",
        validity: "repealed",
        version_group: "statute:demo:1",
        version_label: "1999版",
        effective_from: "1999-10-01",
        effective_to: "2021-01-01",
        text: "合同订立应当遵循平等自愿原则。",
        source: "route.fixture",
        as_of: "2026-12-28",
      },
      {
        stable_id: "statute:demo:1:v2021",
        title: "样例法 第一条",
        doc_type: "statute",
        level: "national",
        validity: "effective",
        version_group: "statute:demo:1",
        version_label: "2021版",
        effective_from: "2021-01-01",
        effective_to: null,
        text: "合同订立应当遵循公平诚信原则。",
        source: "route.fixture",
        as_of: "2026-12-28",
      },
      {
        stable_id: "statute:unknown:1",
        title: "未标注效力的法条",
        doc_type: "statute",
        level: "national",
        // 未标注 validity
        text: "合同争议效力状态未知。",
        source: "route.fixture",
        as_of: "2026-12-28",
      },
    ],
  };
}

test("us-st-time-validity：GET/POST /api/legal-text/search 按仅现行有效只回现行版本并支持 include_historical", () => {
  const { call } = harness({ legalTextCorpus: timeValidityCorpus() });

  const current = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
  assert.equal(current.statusCode, 200);
  assert.equal(current.body.include_historical, false);
  assert.equal(current.body.total, 1);
  const hit = current.body.hits[0];
  assert.equal(hit.stable_id, "statute:demo:1:v2021");
  assert.equal(hit.validity_status, "effective");
  assert.equal(hit.validity_label, "现行有效");
  assert.equal(hit.caliber.validity, "effective");
  assert.equal(hit.caliber.validity_label, "现行有效");
  assert.equal(hit.is_current, true);
  assert.equal(hit.is_historical, false);
  assert.equal(hit.effective_from, "2021-01-01");
  assert.equal(hit.effective_to, null);
  assert.equal(hit.effective_interval.label, "2021-01-01 起");

  const history = call("get", "/api/legal-text/search", {
    query: { q: "合同", preset: "effective-only", include_historical: "true" },
  });
  assert.equal(history.statusCode, 200);
  assert.equal(history.body.include_historical, true);
  assert.equal(history.body.total, 2);
  const oldHit = history.body.hits.find((h) => h.stable_id === "statute:demo:1:v1999");
  assert.ok(oldHit, "include_historical 应取回历史版本");
  assert.equal(oldHit.is_historical, true);
  assert.equal(oldHit.version_status, "historical");
  assert.equal(oldHit.effective_from, "1999-10-01");
  assert.equal(oldHit.effective_to, "2021-01-01");
  assert.equal(oldHit.effective_interval.label, "1999-10-01 至 2021-01-01");

  const post = call("post", "/api/legal-text/search", {
    body: { query: "合同", preset: "effective-only", include_historical: true },
  });
  assert.equal(post.statusCode, 200);
  assert.equal(post.body.include_historical, true);
  assert.equal(post.body.total, 2);
  assert.ok(post.body.hits.some((h) => h.stable_id === "statute:demo:1:v1999" && h.is_historical));

  const bad = call("post", "/api/legal-text/search", {
    body: { query: "合同", include_historical: "maybe" },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error.code, "INVALID_FILTER");
  assert.equal(bad.body.error.field, "include_historical");
});

test("us-st-time-validity：未标注效力状态的条目返回「效力未知」，不默认当作现行有效", () => {
  const { call } = harness({ legalTextCorpus: timeValidityCorpus() });
  const all = call("get", "/api/legal-text/search", { query: { q: "合同" } });
  assert.equal(all.statusCode, 200);
  assert.equal(all.body.total, 2);
  assert.ok(!all.body.hits.some((h) => h.stable_id === "statute:demo:1:v1999"), "默认不混入历史版本");
  const unknownHit = all.body.hits.find((h) => h.stable_id === "statute:unknown:1");
  assert.ok(unknownHit, "未标注效力的条目不得被丢弃");
  assert.equal(unknownHit.validity_status, "unknown");
  assert.equal(unknownHit.validity_label, "效力未知");
  assert.equal(unknownHit.caliber.validity, "unknown");
  assert.equal(unknownHit.caliber.validity_label, "效力未知");
  assert.equal(unknownHit.validity_known, false);
  assert.equal(unknownHit.is_current, false);

  const current = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
  assert.ok(!current.body.hits.some((h) => h.stable_id === "statute:unknown:1"));

  const vocab = call("get", "/api/legal-text/calibers");
  assert.equal(vocab.statusCode, 200);
  assert.ok(vocab.body.validities.some((x) => x.code === "unknown" && x.label === "效力未知"));
});

test("真实 loopback HTTP：include_historical 与效力未知经真实网络与路由返回", async () => {
  const { routes } = harness({ legalTextCorpus: timeValidityCorpus() });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    const table = req.method === "GET" ? routes.get : routes.post;
    const pathname = url.pathname;
    if (table[pathname]) {
      table[pathname]({ query: Object.fromEntries(url.searchParams.entries()), params: {} }, send);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    const historyRes = await fetch(
      `${origin}/api/legal-text/search?q=${encodeURIComponent("合同")}&preset=effective-only&include_historical=true`,
    );
    assert.equal(historyRes.status, 200);
    const history = await historyRes.json();
    assert.equal(history.include_historical, true);
    assert.equal(history.total, 2);
    const old = history.hits.find((h) => h.stable_id === "statute:demo:1:v1999");
    assert.equal(old.effective_interval.label, "1999-10-01 至 2021-01-01");
    assert.equal(old.is_historical, true);

    const unknownRes = await fetch(`${origin}/api/legal-text/search?q=${encodeURIComponent("合同")}`);
    assert.equal(unknownRes.status, 200);
    const unknownBody = await unknownRes.json();
    const unknownHit = unknownBody.hits.find((h) => h.stable_id === "statute:unknown:1");
    assert.equal(unknownHit.validity_status, "unknown");
    assert.equal(unknownHit.validity_label, "效力未知");
    assert.equal(unknownHit.is_current, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("us-st-similar-case：POST /api/legal-text/similar-cases 按事实描述返回相似判决，带命中事实段与出处", () => {
  const { call } = harness();
  const facts = "出卖人交付的货物不符合合同约定，买受人请求继续履行合同并赔偿损失";
  const res = call("post", "/api/legal-text/similar-cases", { body: { facts } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "legal-text-similar-case/1");
  assert.equal(res.body.total, 1);
  assert.equal(res.body.hits.length, 1);
  assert.equal(res.body.empty_state, null);
  const hit = res.body.hits[0];
  assert.equal(hit.stable_id, "case:sample:contract-breach");
  assert.ok(hit.score >= res.body.threshold);
  assert.ok(hit.similarity.basis.includes("相似度"));
  assert.ok(hit.matched_segments.length >= 1);
  for (const segment of hit.matched_segments) {
    assert.ok(segment.text);
    assert.ok(segment.paragraph >= 1);
    assert.equal(segment.anchor, `${hit.stable_id}#p${segment.paragraph}`);
    assert.ok(segment.matched_terms.length >= 1);
  }
  assert.ok(hit.provenance.source && hit.provenance.stable_id && hit.provenance.as_of);
  assert.equal(hit.reachable, true);
  assert.ok(!JSON.stringify(res.body).includes("case:sample:penalty-review"), "不相似的判决不得混入");

  // GET ?q= 同样可用
  const viaGet = call("get", "/api/legal-text/similar-cases", { query: { q: facts } });
  assert.equal(viaGet.statusCode, 200);
  assert.deepEqual(viaGet.body.hits.map((h) => h.stable_id), ["case:sample:contract-breach"]);
});

test("us-st-similar-case：无相似文书返回空态与依据（不放宽标准），空白事实描述 400", () => {
  const { call } = harness();
  const empty = call("post", "/api/legal-text/similar-cases", {
    body: { fact_description: "交通事故人身损害赔偿" },
  });
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.body.ok, true);
  assert.equal(empty.body.total, 0);
  assert.deepEqual(empty.body.hits, []);
  assert.equal(empty.body.empty_state.code, "NO_SIMILAR_CASES");
  assert.ok(empty.body.empty_state.threshold > 0);
  assert.match(empty.body.empty_state.message, /未放宽标准硬凑/);
  assert.match(empty.body.empty_state.basis, /未放宽标准/);
  const serialized = JSON.stringify(empty.body);
  assert.ok(!serialized.includes("case:sample:contract-breach"));
  assert.ok(!serialized.includes("case:sample:penalty-review"));
  assert.ok(!serialized.includes("case:sample:old-contract"));

  const viaGet = call("get", "/api/legal-text/similar-cases", {
    query: { q: "交通事故人身损害赔偿" },
  });
  assert.equal(viaGet.statusCode, 200);
  assert.equal(viaGet.body.empty_state.code, "NO_SIMILAR_CASES");

  for (const body of [{}, { query: "  " }, { facts: "，。！" }]) {
    const bad = call("post", "/api/legal-text/similar-cases", { body });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.ok, false);
    assert.equal(bad.body.error.code, "INVALID_QUERY");
  }
});

test("真实 loopback HTTP：similar-cases 经真实网络返回命中事实段与空态", async () => {
  const { routes } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    const handler = req.method === "GET" ? routes.get["/api/legal-text/similar-cases"] : null;
    if (handler) {
      handler({ query: Object.fromEntries(url.searchParams.entries()) }, send);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    const hitRes = await fetch(
      `${origin}/api/legal-text/similar-cases?q=${encodeURIComponent("出卖人交付的货物不符合合同约定，买受人请求继续履行合同并赔偿损失")}`,
    );
    assert.equal(hitRes.status, 200);
    const hitBody = await hitRes.json();
    assert.equal(hitBody.total, 1);
    assert.equal(hitBody.hits[0].stable_id, "case:sample:contract-breach");
    assert.ok(hitBody.hits[0].matched_segments.length >= 1);
    assert.ok(hitBody.hits[0].provenance.source);

    const emptyRes = await fetch(
      `${origin}/api/legal-text/similar-cases?q=${encodeURIComponent("交通事故人身损害赔偿")}`,
    );
    assert.equal(emptyRes.status, 200);
    const emptyBody = await emptyRes.json();
    assert.equal(emptyBody.total, 0);
    assert.equal(emptyBody.empty_state.code, "NO_SIMILAR_CASES");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function graphCorpus() {
  const base = loadDefaultCorpus();
  return {
    ...base,
    documents: base.documents.map((doc) => {
      if (doc.stable_id === "statute:admin-penalty-law:32") {
        return { ...doc, citations: [{ target: "statute:civil-code:577" }] };
      }
      if (doc.stable_id === "case:sample:penalty-review") {
        return { ...doc, citations: ["statute:missing-law:999"] };
      }
      return doc;
    }),
  };
}

test("us-st-cite-graph：GET /api/legal-text/citations/graph 正向返回被引条文与出处，反向列出引用条文", () => {
  const { call } = harness({ legalTextCorpus: graphCorpus() });
  const forward = call("get", "/api/legal-text/citations/graph", {
    query: { stable_id: "statute:admin-penalty-law:32" },
  });
  assert.equal(forward.statusCode, 200);
  assert.equal(forward.body.ok, true);
  assert.equal(forward.body.schema, "legal-text-cite-graph/1");
  assert.equal(forward.body.found, true);
  assert.equal(forward.body.cites.length, 1);
  const cited = forward.body.cites[0];
  assert.equal(cited.stable_id, "statute:civil-code:577");
  assert.equal(cited.label, "在语料");
  assert.equal(cited.provenance.source, "bundled-sample.statutes");
  assert.equal(cited.provenance.stable_id, "statute:civil-code:577");
  assert.equal(cited.provenance.as_of, "2026-12-27");
  assert.equal(forward.body.complete, true);

  const reverse = call("get", "/api/legal-text/citations/graph", {
    query: { stable_id: "statute:civil-code:577", direction: "reverse" },
  });
  assert.equal(reverse.statusCode, 200);
  assert.equal(reverse.body.ok, true);
  assert.equal(reverse.body.direction, "reverse");
  assert.deepEqual(reverse.body.cites, []);
  assert.deepEqual(reverse.body.cited_by.map((item) => item.stable_id), ["statute:admin-penalty-law:32"]);
  assert.equal(reverse.body.cited_by[0].provenance.source, "bundled-sample.statutes");
  assert.equal(reverse.body.cited_by[0].provenance.as_of, "2026-12-27");
});

test("us-st-cite-graph：被引条文不在语料时标「目标不在语料」，不回退成无引用", () => {
  const { call } = harness({ legalTextCorpus: graphCorpus() });
  const res = call("get", "/api/legal-text/citations/graph", {
    query: { stable_id: "case:sample:penalty-review" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.cites.length, 1, "缺失目标引用不得被静默丢弃");
  const missing = res.body.cites[0];
  assert.equal(missing.stable_id, "statute:missing-law:999");
  assert.equal(missing.target_missing, true);
  assert.equal(missing.found_in_corpus, false);
  assert.equal(missing.label, "目标不在语料");
  assert.equal(res.body.complete, false);
  assert.equal(res.body.missing_targets.length, 1);
  assert.ok(res.body.warnings.includes("目标不在语料"));
});

test("us-st-cite-graph：缺少 stable_id 返回 400 INVALID_QUERY，查询条文不在语料返回 404", () => {
  const { call } = harness({ legalTextCorpus: graphCorpus() });
  const bad = call("get", "/api/legal-text/citations/graph", { query: {} });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.ok, false);
  assert.equal(bad.body.error.code, "INVALID_QUERY");

  const badDirection = call("get", "/api/legal-text/citations/graph", {
    query: { stable_id: "statute:civil-code:577", direction: "sideways" },
  });
  assert.equal(badDirection.statusCode, 400);
  assert.equal(badDirection.body.error.code, "INVALID_QUERY");
  assert.deepEqual(badDirection.body.error.allowed, ["both", "forward", "reverse"]);

  const notFound = call("get", "/api/legal-text/citations/graph", {
    query: { stable_id: "statute:ghost:404" },
  });
  assert.equal(notFound.statusCode, 404);
  assert.equal(notFound.body.ok, false);
  assert.equal(notFound.body.found, false);
  assert.equal(notFound.body.label, "目标不在语料");
  assert.equal(notFound.body.error.code, "CITATION_TARGET_MISSING");
  assert.equal(notFound.body.error.label, "目标不在语料");
});

test("us-st-cite-graph：真实 loopback HTTP + 真盘语料文件查询引证正反向与缺失目标", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "legal-text-cite-graph-"));
  const corpusFile = path.join(tmpDir, "corpus.json");
  const rawCorpus = graphCorpus();
  fs.writeFileSync(corpusFile, JSON.stringify(rawCorpus), "utf8");
  let loaded;
  try {
    loaded = loadCorpusFile(corpusFile);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  // 先用真盘文件校验读入（loadCorpusFile），再经 loopback HTTP 查引证关系
  assert.equal(loaded.documents.length, rawCorpus.documents.length);

  const { routes } = harness({ legalTextCorpus: loaded });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    const handler = req.method === "GET" ? routes.get["/api/legal-text/citations/graph"] : null;
    if (handler) {
      handler({ query: Object.fromEntries(url.searchParams.entries()) }, send);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/legal-text/citations/graph`;
    const forwardRes = await fetch(`${base}?stable_id=${encodeURIComponent("statute:admin-penalty-law:32")}`);
    assert.equal(forwardRes.status, 200);
    const forward = await forwardRes.json();
    assert.equal(forward.cites[0].stable_id, "statute:civil-code:577");
    assert.equal(forward.cites[0].provenance.source, "bundled-sample.statutes");

    const reverseRes = await fetch(
      `${base}?stable_id=${encodeURIComponent("statute:civil-code:577")}&direction=reverse`,
    );
    assert.equal(reverseRes.status, 200);
    const reverse = await reverseRes.json();
    assert.deepEqual(reverse.cited_by.map((item) => item.stable_id), ["statute:admin-penalty-law:32"]);

    const missingRes = await fetch(`${base}?stable_id=${encodeURIComponent("case:sample:penalty-review")}`);
    assert.equal(missingRes.status, 200);
    const missing = await missingRes.json();
    assert.equal(missing.cites.length, 1);
    assert.equal(missing.cites[0].label, "目标不在语料");
    assert.equal(missing.complete, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ── us-st-credential-scope：检索凭据按面分权——吊销即时生效 ──────────────────

function credentialHarness(prefix = "route", extraCtx = {}) {
  let seq = 0;
  const h = harness({
    legalTextCredentialTokenFactory: (face) => `ltc_${face}_${prefix}_${++seq}`,
    ...extraCtx,
  });
  const issue = (face, extra = {}) => h.call("post", "/api/legal-text/credentials", {
    body: { face, owner: "ops@lex", at: "2026-12-28T10:00:00.000Z", ...extra },
    headers: { "x-legal-text-actor": "ops@lex" },
  });
  return { ...h, issue };
}

test("us-st-credential-scope：三面独立凭据，吊销 agent 面后 agent 调用立刻 401，网页/预设面不受影响", () => {
  const { call, issue } = credentialHarness();
  const web = issue("web");
  const agent = issue("agent");
  const preset = issue("preset");
  for (const res of [web, agent, preset]) {
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.schema, "legal-text-credential-scope/1");
    assert.ok(res.body.token);
    assert.equal(res.body.credential.status, "active");
    assert.equal(res.body.credential.token, undefined);
  }
  assert.equal(new Set([web.body.token, agent.body.token, preset.body.token]).size, 3);

  const listed = call("get", "/api/legal-text/credentials");
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.total, 3);
  assert.equal(JSON.stringify(listed.body).includes(web.body.token), false, "凭据列表泄露 token 明文");

  // 吊销前：agent 面带凭据调检索通过面闸
  const before = call("post", "/api/legal-text/search", {
    body: { query: "合同", preset: "effective-only", face: "agent" },
    headers: { "x-legal-text-credential": agent.body.token, "x-legal-text-actor": "agent-runner" },
  });
  assert.equal(before.statusCode, 200);
  assert.equal(before.body.ok, true);

  // 吊销 agent 面凭据
  const revoked = call("post", "/api/legal-text/credentials/revoke", {
    body: { id: agent.body.credential.id, by: "ops@lex", reason: "凭据泄漏", at: "2026-12-28T10:01:00.000Z" },
  });
  assert.equal(revoked.statusCode, 200);
  assert.equal(revoked.body.revoked, true);
  assert.equal(revoked.body.already_revoked, false);
  assert.equal(revoked.body.credential.status, "revoked");

  // agent 调用立即 401
  const denied = call("post", "/api/legal-text/search", {
    body: { query: "合同", preset: "effective-only", face: "agent" },
    headers: { "x-legal-text-credential": agent.body.token, "x-legal-text-actor": "agent-runner" },
  });
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.body.ok, false);
  assert.equal(denied.body.error.code, "CREDENTIAL_REVOKED");
  assert.match(denied.body.error.message, /吊销/);

  // 网页面与预设面不受影响（GET 走 query + header）
  for (const [face, issued] of [["web", web], ["preset", preset]]) {
    const res = call("get", "/api/legal-text/search", {
      query: { q: "合同", preset: "effective-only" },
      headers: { "x-legal-text-credential": issued.body.token, "x-legal-text-face": face, "x-legal-text-actor": `${face}-user` },
    });
    assert.equal(res.statusCode, 200, `${face} 面不应受 agent 面凭据吊销影响`);
    assert.equal(res.body.ok, true);
  }

  // 面不符也被拒：web 面凭据不能用于 agent 面
  const crossed = call("post", "/api/legal-text/credentials/authenticate", {
    body: { token: web.body.token, face: "agent", actor: "agent-runner", at: "2026-12-28T10:02:00.000Z" },
  });
  assert.equal(crossed.statusCode, 401);
  assert.equal(crossed.body.error.code, "CREDENTIAL_FACE_MISMATCH");
});

test("us-st-credential-scope：复用已吊销凭据被拒，拒绝事件可按凭据/人/时间查（谁在何时用了吊销凭据）", () => {
  const { call, issue } = credentialHarness("rej");
  const issued = issue("agent");
  const id = issued.body.credential.id;
  const token = issued.body.token;
  const revoked = call("post", "/api/legal-text/credentials/revoke", {
    body: { id, by: "ops@lex", reason: "轮换", at: "2026-12-28T11:05:00.000Z" },
  });
  assert.equal(revoked.statusCode, 200);

  const reusedAt = "2026-12-28T11:06:30.000Z";
  const reuse = call("post", "/api/legal-text/credentials/authenticate", {
    body: { token, face: "agent", actor: "agent-runner@host-a", at: reusedAt },
  });
  assert.equal(reuse.statusCode, 401);
  assert.equal(reuse.body.ok, false);
  assert.equal(reuse.body.error.code, "CREDENTIAL_REVOKED");
  assert.match(reuse.body.error.message, /吊销/);

  const events = call("get", "/api/legal-text/credentials/rejections", { query: { credential_id: id } });
  assert.equal(events.statusCode, 200);
  assert.equal(events.body.ok, true);
  assert.equal(events.body.total, 1);
  const event = events.body.events[0];
  assert.equal(event.reason, "revoked");
  assert.equal(event.actor, "agent-runner@host-a");
  assert.equal(event.at, reusedAt);
  assert.equal(event.credential_id, id);
  assert.equal(event.face, "agent");
  assert.equal(event.revoked_at, "2026-12-28T11:05:00.000Z");
  assert.equal(JSON.stringify(events.body).includes(token), false, "拒绝事件泄露 token 明文");

  const byWho = call("get", "/api/legal-text/credentials/rejections", {
    query: { actor: "agent-runner@host-a", since: "2026-12-28T11:05:30.000Z", until: "2026-12-28T11:07:00.000Z" },
  });
  assert.equal(byWho.statusCode, 200);
  assert.equal(byWho.body.total, 1);
  assert.equal(byWho.body.events[0].at, reusedAt);

  const otherWindow = call("get", "/api/legal-text/credentials/rejections", {
    query: { since: "2026-12-28T11:07:01.000Z" },
  });
  assert.equal(otherWindow.body.total, 0);
});

test("us-st-credential-scope：非法面 400 INVALID_FACE、缺标识 400、未知凭据吊销 404、未知/缺凭据 401", () => {
  const { call } = credentialHarness("err");
  const badFace = call("post", "/api/legal-text/credentials", { body: { face: "desktop" } });
  assert.equal(badFace.statusCode, 400);
  assert.equal(badFace.body.ok, false);
  assert.equal(badFace.body.error.code, "INVALID_FACE");
  assert.deepEqual(badFace.body.error.allowed, ["web", "agent", "preset"]);

  const badStatus = call("get", "/api/legal-text/credentials", { query: { status: "expired" } });
  assert.equal(badStatus.statusCode, 400);
  assert.equal(badStatus.body.error.code, "INVALID_FILTER");

  const missing = call("post", "/api/legal-text/credentials/revoke", { body: {} });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.error.code, "INVALID_INPUT");

  const ghost = call("post", "/api/legal-text/credentials/revoke", { body: { id: "cred_ghost_999" } });
  assert.equal(ghost.statusCode, 404);
  assert.equal(ghost.body.error.code, "CREDENTIAL_NOT_FOUND");

  const unknown = call("post", "/api/legal-text/credentials/authenticate", {
    body: { token: "ltc_agent_never_issued", face: "agent", actor: "scanner", at: "2026-12-28T12:00:00.000Z" },
  });
  assert.equal(unknown.statusCode, 401);
  assert.equal(unknown.body.error.code, "CREDENTIAL_UNKNOWN");

  const noToken = call("post", "/api/legal-text/credentials/authenticate", { body: { face: "agent" } });
  assert.equal(noToken.statusCode, 401);
  assert.equal(noToken.body.error.code, "CREDENTIAL_MISSING");
});

test("us-st-credential-scope：真实 loopback HTTP 全流程——吊销 agent 凭据后检索 401，网页/预设面仍 200，拒绝事件可查", async () => {
  const { routes } = credentialHarness("http", { legalTextCredentialNow: () => "2026-12-28T13:00:00.000Z" });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    const method = req.method.toLowerCase();
    const table = routes[method] ?? {};
    let handler = table[url.pathname];
    let params = {};
    if (!handler) {
      for (const [pattern, candidate] of Object.entries(table)) {
        if (!pattern.includes(":")) continue;
        const patternParts = pattern.split("/");
        const pathParts = url.pathname.split("/");
        if (patternParts.length !== pathParts.length) continue;
        let ok = true;
        const captured = {};
        for (let i = 0; i < patternParts.length; i += 1) {
          if (patternParts[i].startsWith(":")) captured[patternParts[i].slice(1)] = decodeURIComponent(pathParts[i]);
          else if (patternParts[i] !== pathParts[i]) { ok = false; break; }
        }
        if (ok) { handler = candidate; params = captured; break; }
      }
    }
    if (!handler) { res.statusCode = 404; res.end(); return; }
    const query = Object.fromEntries(url.searchParams.entries());
    if (method === "get") { handler({ query, headers: req.headers, params }, send); return; }
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => handler({ query: {}, body: JSON.parse(raw || "{}"), headers: req.headers, params }, send));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/legal-text`;
    const issueHttp = async (face) => {
      const res = await fetch(`${base}/credentials`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-legal-text-actor": "ops@lex" },
        body: JSON.stringify({ face, owner: "ops@lex", at: "2026-12-28T13:00:00.000Z" }),
      });
      return { status: res.status, body: await res.json() };
    };
    const web = await issueHttp("web");
    const agent = await issueHttp("agent");
    const preset = await issueHttp("preset");
    assert.equal(web.status, 201);
    assert.equal(agent.status, 201);
    assert.equal(preset.status, 201);

    const revokeRes = await fetch(`${base}/credentials/revoke`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-legal-text-actor": "ops@lex" },
      body: JSON.stringify({ id: agent.body.credential.id, reason: "泄漏", at: "2026-12-28T13:01:00.000Z" }),
    });
    assert.equal(revokeRes.status, 200);

    // agent 面带已吊销凭据调检索 → 401
    const agentCall = await fetch(`${base}/search`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-legal-text-credential": agent.body.token,
        "x-legal-text-face": "agent",
        "x-legal-text-actor": "agent-runner",
      },
      body: JSON.stringify({ query: "合同", preset: "effective-only" }),
    });
    assert.equal(agentCall.status, 401);
    const agentDenied = await agentCall.json();
    assert.equal(agentDenied.ok, false);
    assert.equal(agentDenied.error.code, "CREDENTIAL_REVOKED");

    // 网页与预设面照常 200
    for (const [face, issued] of [["web", web], ["preset", preset]]) {
      const res = await fetch(`${base}/search?q=${encodeURIComponent("合同")}&preset=effective-only`, {
        headers: { "x-legal-text-credential": issued.body.token, "x-legal-text-face": face },
      });
      assert.equal(res.status, 200, `${face} 面不应受 agent 面凭据吊销影响`);
      const body = await res.json();
      assert.equal(body.ok, true);
    }

    // 拒绝事件可查：谁在何时用了吊销凭据
    const rejRes = await fetch(`${base}/credentials/rejections?credential_id=${encodeURIComponent(agent.body.credential.id)}`);
    assert.equal(rejRes.status, 200);
    const rej = await rejRes.json();
    assert.equal(rej.total, 1);
    assert.equal(rej.events[0].actor, "agent-runner");
    assert.equal(rej.events[0].at, "2026-12-28T13:00:00.000Z");
    assert.equal(rej.events[0].credential_id, agent.body.credential.id);
    assert.equal(rej.events[0].reason, "revoked");
    assert.equal(JSON.stringify(rej).includes(agent.body.token), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ── us-st-large-result-paging：大结果集分页可翻，总量可见 ─────────────────────

function pagingCorpus(count = 12) {
  return {
    name: "paging-sample",
    as_of: "2026-12-28",
    documents: Array.from({ length: count }, (_, i) => ({
      stable_id: `statute:paging:${String(i + 1).padStart(2, "0")}`,
      title: `分页样例条文 ${i + 1}`,
      text: `合同分页样例正文第 ${i + 1} 条`,
      doc_type: "statute",
      level: "national",
      validity: "effective",
      source: "paging.fixture",
      as_of: "2026-12-28",
    })),
  };
}

test("us-st-large-result-paging：GET/POST /api/legal-text/search 分页逐页取回，total 不变、无重复 stable_id", () => {
  const { call } = harness({ legalTextCorpus: pagingCorpus(12) });
  const ids = [];
  for (const page of [1, 2, 3]) {
    const r = call("get", "/api/legal-text/search", {
      query: { q: "合同", page: String(page), page_size: "4" },
    });
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.total, 12);
    assert.equal(r.body.page, page);
    assert.equal(r.body.page_size, 4);
    assert.equal(r.body.total_pages, 3);
    assert.equal(r.body.has_more, page < 3);
    assert.equal(r.body.hits.length, 4);
    ids.push(...r.body.hits.map((h) => h.stable_id));
  }
  assert.equal(new Set(ids).size, 12, "页间不得出现重复 stable_id");
  assert.equal(ids.length, 12);

  const post = call("post", "/api/legal-text/search", {
    body: { query: "合同", page: 2, pageSize: 4 },
  });
  assert.equal(post.statusCode, 200);
  assert.equal(post.body.page, 2);
  assert.equal(post.body.hits.length, 4);
  assert.deepEqual(post.body.hits.map((h) => h.stable_id), ids.slice(4, 8));
});

test("us-st-large-result-paging：超出末页返回 200 空页且不改总量；非法分页参数返回 400", () => {
  const { call } = harness({ legalTextCorpus: pagingCorpus(12) });
  const beyond = call("get", "/api/legal-text/search", {
    query: { q: "合同", page: "99", page_size: "4" },
  });
  assert.equal(beyond.statusCode, 200);
  assert.equal(beyond.body.ok, true);
  assert.deepEqual(beyond.body.hits, []);
  assert.equal(beyond.body.total, 12);
  assert.equal(beyond.body.total_pages, 3);
  assert.equal(beyond.body.has_more, false);
  assert.equal(beyond.body.empty_state, null);

  const badPage = call("get", "/api/legal-text/search", { query: { q: "合同", page: "0" } });
  assert.equal(badPage.statusCode, 400);
  assert.equal(badPage.body.error.code, "INVALID_PAGINATION");
  assert.equal(badPage.body.error.field, "page");

  const badSize = call("post", "/api/legal-text/search", { body: { query: "合同", page_size: "abc" } });
  assert.equal(badSize.statusCode, 400);
  assert.equal(badSize.body.error.code, "INVALID_PAGINATION");
  assert.equal(badSize.body.error.field, "page_size");
});

test("us-st-large-result-paging：现查现导按全量取回，不被 /search 单页上限截断", async () => {
  const { callAsync } = harness({ legalTextCorpus: pagingCorpus(12) });
  const r = await callAsync("get", "/api/legal-text/citations/export", {
    query: { query: "合同", page_size: "4", format: "json" },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.total, 12);
  assert.equal(r.body.items.length, 12);
  assert.equal(r.body.complete, true);
});

test("us-st-large-result-paging：真实 loopback HTTP 分页逐页取回与超出末页空页", async () => {
  const { routes } = harness({ legalTextCorpus: pagingCorpus(12) });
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
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/legal-text/search`;
    const ids = [];
    for (const page of [1, 2, 3]) {
      const res = await fetch(`${base}?q=${encodeURIComponent("合同")}&page=${page}&page_size=4`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.total, 12);
      assert.equal(body.page, page);
      assert.equal(body.page_size, 4);
      assert.equal(body.total_pages, 3);
      assert.equal(body.hits.length, 4);
      ids.push(...body.hits.map((h) => h.stable_id));
    }
    assert.equal(ids.length, 12);
    assert.equal(new Set(ids).size, 12);

    const beyondRes = await fetch(`${base}?q=${encodeURIComponent("合同")}&page=99&page_size=4`);
    assert.equal(beyondRes.status, 200);
    const beyond = await beyondRes.json();
    assert.deepEqual(beyond.hits, []);
    assert.equal(beyond.total, 12);
    assert.equal(beyond.has_more, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("us-st-saved-search：保存命名检索式并按名重放同一检索，共享后同事可调用", () => {
  const { call } = harness();
  const name = "合同-法条-现行有效";
  const encoded = encodeURIComponent(name);
  const save = call("post", "/api/legal-text/saved-searches", {
    body: {
      name,
      actor: "lawyer-a@firm",
      query: "合同",
      doc_type: "法条",
      level: "国家级",
      preset: "effective-only",
      include_historical: true,
    },
  });
  assert.equal(save.statusCode, 201);
  assert.equal(save.body.ok, true);
  assert.equal(save.body.created, true);
  assert.equal(save.body.saved_search.name, name);
  assert.equal(save.body.saved_search.conditions.caliber.doc_type, "statute");
  assert.equal(save.body.saved_search.include_historical, true);

  const baseline = call("get", "/api/legal-text/search", {
    query: {
      q: "合同",
      doc_type: "statute",
      level: "national",
      validity: "effective",
      include_historical: "true",
    },
  });
  assert.equal(baseline.statusCode, 200);
  assert.ok(baseline.body.hits.length >= 1);

  const replay = call("post", `/api/legal-text/saved-searches/${encoded}/replay`, {
    body: { actor: "lawyer-a@firm" },
  });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.ok, true);
  assert.equal(replay.body.caliber.doc_type, baseline.body.caliber.doc_type);
  assert.equal(replay.body.caliber.level, baseline.body.caliber.level);
  assert.equal(replay.body.caliber.validity, baseline.body.caliber.validity);
  assert.equal(replay.body.include_historical, baseline.body.include_historical);
  assert.equal(replay.body.total, baseline.body.total);
  assert.deepEqual(
    replay.body.hits.map((h) => h.stable_id),
    baseline.body.hits.map((h) => h.stable_id),
  );
  assert.equal(replay.body.replay.exact_conditions, true);

  const before = call("post", `/api/legal-text/saved-searches/${encoded}/replay`, {
    body: { actor: "lawyer-b@firm" },
  });
  assert.equal(before.statusCode, 403);

  const share = call("post", `/api/legal-text/saved-searches/${encoded}/share`, {
    body: { actor: "lawyer-a@firm", to: "lawyer-b@firm" },
  });
  assert.equal(share.statusCode, 200);
  assert.deepEqual(share.body.shared_with, ["lawyer-b@firm"]);

  const after = call("post", `/api/legal-text/saved-searches/${encoded}/replay`, {
    body: { actor: "lawyer-b@firm" },
  });
  assert.equal(after.statusCode, 200);
  assert.deepEqual(
    after.body.hits.map((h) => h.stable_id),
    baseline.body.hits.map((h) => h.stable_id),
  );

  const unshare = call("post", `/api/legal-text/saved-searches/${encoded}/unshare`, {
    body: { actor: "lawyer-a@firm", from: "lawyer-b@firm" },
  });
  assert.equal(unshare.statusCode, 200);
  const revoked = call("post", `/api/legal-text/saved-searches/${encoded}/replay`, {
    body: { actor: "lawyer-b@firm" },
  });
  assert.equal(revoked.statusCode, 403);
});

test("us-st-saved-search：无权限账号调用他人检索式返回 403，不返回结果也不泄露检索条件全文", () => {
  const { call } = harness();
  const name = "团队合同口径";
  const encoded = encodeURIComponent(name);
  const secretQuery = "商业合同违约金调整口径";
  const save = call("post", "/api/legal-text/saved-searches", {
    body: {
      name,
      actor: "lawyer-a@firm",
      query: secretQuery,
      doc_type: "statute",
      validity: "effective",
      page_size: 5,
    },
  });
  assert.equal(save.statusCode, 201);

  const denied = call("post", `/api/legal-text/saved-searches/${encoded}/replay`, {
    body: { actor: "intern-c@firm" },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.ok, false);
  assert.equal(denied.body.error.code, "SAVED_SEARCH_FORBIDDEN");
  const deniedText = JSON.stringify(denied.body);
  for (const needle of [secretQuery, "statute", "effective", "法条", "现行有效"]) {
    assert.ok(!deniedText.includes(needle), `403 响应泄露检索条件（${needle}）：${deniedText}`);
  }
  assert.equal("hits" in denied.body, false);
  assert.equal("caliber" in denied.body, false);
  assert.equal("saved_search" in denied.body, false);
  assert.equal("conditions" in denied.body, false);

  const get = call("get", `/api/legal-text/saved-searches/${encoded}`, {
    query: { actor: "intern-c@firm" },
  });
  assert.equal(get.statusCode, 403);
  assert.ok(!JSON.stringify(get.body).includes(secretQuery));
  assert.equal("saved_search" in get.body, false);

  const list = call("get", "/api/legal-text/saved-searches", { query: { actor: "intern-c@firm" } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.total, 0);
  assert.ok(!JSON.stringify(list.body).includes(secretQuery));

  const ownerList = call("get", "/api/legal-text/saved-searches", { query: { actor: "lawyer-a@firm" } });
  assert.equal(ownerList.statusCode, 200);
  assert.equal(ownerList.body.total, 1);
  assert.equal(ownerList.body.saved_searches[0].query, secretQuery);

  const rejections = call("get", "/api/legal-text/saved-searches/rejections", {
    query: { actor: "intern-c@firm" },
  });
  assert.equal(rejections.statusCode, 200);
  assert.ok(rejections.body.total >= 2);
  assert.ok(!JSON.stringify(rejections.body).includes(secretQuery));
});

test("us-st-saved-search：真实 loopback HTTP 保存/重放/无权限 403 不泄露条件", async () => {
  const { routes } = harness({ legalTextSavedSearchNow: () => "2026-12-29T01:00:00.000Z" });
  const readBody = (req) => new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => resolve(JSON.parse(raw || "{}")));
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) { res.setHeader("content-type", "application/json; charset=utf-8"); res.end(JSON.stringify(payload)); return this; },
    };
    if (req.method === "POST" && url.pathname === "/api/legal-text/saved-searches") {
      routes.post["/api/legal-text/saved-searches"]({ body: await readBody(req) }, send);
      return;
    }
    const replayMatch = /^\/api\/legal-text\/saved-searches\/([^/]+)\/replay$/.exec(url.pathname);
    if (req.method === "POST" && replayMatch) {
      routes.post["/api/legal-text/saved-searches/:name/replay"](
        { params: { name: decodeURIComponent(replayMatch[1]) }, body: await readBody(req) },
        send,
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/legal-text/saved-searches`;
    const name = "团队口径 HTTP";
    const savedRes = await fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        actor: "lawyer-a@firm",
        query: "合同",
        preset: "effective-only",
      }),
    });
    assert.equal(savedRes.status, 201);
    const saved = await savedRes.json();
    assert.equal(saved.saved_search.conditions.caliber.validity, "effective");

    const replayRes = await fetch(`${base}/${encodeURIComponent(name)}/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actor: "lawyer-a@firm" }),
    });
    assert.equal(replayRes.status, 200);
    const replayed = await replayRes.json();
    assert.equal(replayed.caliber.validity, "effective");
    assert.ok(replayed.hits.length >= 1);

    const deniedRes = await fetch(`${base}/${encodeURIComponent(name)}/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actor: "intern-c@firm" }),
    });
    assert.equal(deniedRes.status, 403);
    const denied = await deniedRes.json();
    assert.equal(denied.error.code, "SAVED_SEARCH_FORBIDDEN");
    assert.ok(!JSON.stringify(denied).includes("合同"));
    assert.ok(!JSON.stringify(denied).includes("effective"));
    assert.equal("hits" in denied, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
