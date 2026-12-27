#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// legal-text 故事场景判据（product-blueprints/legal-text.yaml us-lt-caliber-retrieval）。
// 直接调用真实实现（lib/legal-text-caliber.js + server/routes/legal-text.js）执行验收场景，
// 不是只读文件内容的静态断言；口径能力缺失时如实红。
import { loadDefaultCorpus, searchLegalText } from "../lib/legal-text-caliber.js";
import { registerLegalTextRoutes } from "../server/routes/legal-text.js";

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A1|A2"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };

function routeHarness() {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerLegalTextRoutes({ app });
  return (method, p, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = { status(c) { statusCode = c; return this; }, json(b) { json = b; return this; } };
    routes[method][p]({ query, body }, res);
    return { statusCode, body: json };
  };
}

const CHECKS = {
  "us-lt-caliber-retrieval.A1": () => {
    const corpus = loadDefaultCorpus();
    const types = new Set(corpus.documents.map((d) => d.doc_type));
    if (!["statute", "case", "govdoc"].every((t) => types.has(t))) fail(`语料缺多种文书类型：${[...types].join(",")}`);

    const cross = searchLegalText(corpus, { query: "合同" });
    if (new Set(cross.hits.map((h) => h.caliber.doc_type)).size < 3) fail("跨类型查询未同时命中法条/判例/政务文本");

    const call = routeHarness();
    const r = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
    if (r.statusCode !== 200 || !r.body?.ok) fail(`REST 检索失败：HTTP ${r.statusCode}`);
    if (!r.body.hits?.length) fail("按仅现行有效过滤后无命中");
    for (const hit of r.body.hits) {
      if (hit.caliber?.validity !== "effective") fail(`${hit.stable_id} 时效不是现行有效`);
      for (const k of ["doc_type", "doc_type_label", "level", "level_label", "validity", "validity_label"]) {
        if (!hit.caliber?.[k]) fail(`${hit.stable_id} 缺口径字段 caliber.${k}`);
      }
      if (!hit.provenance?.source || !hit.provenance?.stable_id || !hit.provenance?.as_of) fail(`${hit.stable_id} 缺 provenance 三件套`);
    }
    const okTypes = [...new Set(r.body.hits.map((h) => h.caliber.doc_type))].sort().join(",");
    return `跨类型查询（${[...types].join("/")}）按「仅现行有效」过滤后 ${r.body.hits.length} 条全为现行有效，逐条带口径维度（${okTypes}）`;
  },
  "us-lt-caliber-retrieval.A2": () => {
    const corpus = loadDefaultCorpus();
    const relaxed = searchLegalText(corpus, { query: "第一百零七条" });
    if (!relaxed.total) fail("对照失败：放宽口径查询本身应命中已废止文书");

    const call = routeHarness();
    const r = call("post", "/api/legal-text/search", { body: { query: "第一百零七条", validity: "effective" } });
    if (r.statusCode !== 200 || !r.body?.ok) fail(`REST 检索失败：HTTP ${r.statusCode}`);
    if (r.body.total !== 0 || r.body.hits?.length !== 0) fail(`口径过滤后应为零命中，实得 ${r.body.total}`);
    if (r.body.empty_state?.code !== "NO_RESULTS_UNDER_CALIBER") fail("零命中未返回口径空态");
    if (!/当前口径下无结果/.test(String(r.body.empty_state?.message ?? ""))) fail("空态未说明该口径下无结果");
    if (!/现行有效/.test(String(r.body.empty_state?.message ?? ""))) fail("空态说明未带生效口径");
    if (!(r.body.excluded_by_caliber >= 1)) fail("未记录被口径挡掉的命中计数");
    const serialized = JSON.stringify(r.body);
    if (serialized.includes("statute:contract-law:107") || serialized.includes("中华人民共和国合同法")) {
      fail("放宽口径命中的文书被混入结果");
    }
    return `口径过滤后零命中返回空态「${r.body.empty_state.message}」，放宽口径的 ${r.body.excluded_by_caliber} 条未混入`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);