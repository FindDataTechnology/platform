#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// legal-text 故事场景判据（product-blueprints/legal-text.yaml
// us-lt-caliber-retrieval + us-lt-cited-conclusion）。
// 直接调用真实实现（lib/legal-text-caliber.js + lib/legal-text-citations.js +
// server/routes/legal-text.js）执行验收场景，不是只读文件内容的静态断言；
// 能力缺失时如实红。
import { loadDefaultCorpus, searchLegalText } from "../lib/legal-text-caliber.js";
import { paragraphsOf, resolveCitation } from "../lib/legal-text-citations.js";
import { registerLegalTextRoutes } from "../server/routes/legal-text.js";

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval|us-lt-cited-conclusion --scenario A1|A2");
  process.exit(0);
}
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };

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

function routeHarness(ctx = {}) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerLegalTextRoutes({ app, ...ctx });
  return (method, pathname, { query = {}, body = {}, params = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = { status(c) { statusCode = c; return this; }, json(b) { json = b; return this; } };
    const matched = matchRoute(routes, method, pathname);
    if (!matched) throw new Error(`未注册路由：${method.toUpperCase()} ${pathname}`);
    matched.handler({ query, body, params: { ...matched.params, ...params } }, res);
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
    if (okTypes !== "case,govdoc,statute") fail(`跨类型过滤结果未覆盖法条/判例/政务文本：${okTypes}`);
    if (r.body.caliber?.validity !== "effective" || r.body.caliber?.preset !== "effective-only") {
      fail(`响应未回显生效口径：${JSON.stringify(r.body.caliber)}`);
    }
    if (r.body.excluded_by_caliber !== cross.total - r.body.total || r.body.excluded_by_caliber < 1) {
      fail(`被口径挡掉的计数不符：${r.body.excluded_by_caliber} != ${cross.total - r.body.total}`);
    }

    const byType = call("get", "/api/legal-text/search", { query: { q: "罚款", doc_type: "case" } });
    if (byType.statusCode !== 200 || !byType.body?.hits?.length) fail("按文书类型收窄后无命中");
    if (!byType.body.hits.every((h) => h.caliber?.doc_type === "case" && h.caliber?.doc_type_label === "判例")) {
      fail("按文书类型收窄后混入其他类型");
    }
    const byLevel = call("get", "/api/legal-text/search", { query: { q: "罚款", doc_type: "govdoc", level: "provincial" } });
    if (byLevel.statusCode !== 200 || byLevel.body.hits?.length !== 1) fail(`按文书类型+层级收窄后应命中 1 条，实得 ${byLevel.body.hits?.length}`);
    const levelHit = byLevel.body.hits[0];
    if (levelHit.caliber?.doc_type !== "govdoc" || levelHit.caliber?.level !== "provincial" || levelHit.caliber?.level_label !== "省级") {
      fail("按层级收窄结果的口径维度不符");
    }
    return `跨类型查询（${[...types].join("/")}）按「仅现行有效」过滤后 ${r.body.hits.length} 条全为现行有效（挡掉 ${r.body.excluded_by_caliber} 条），逐条带口径维度（${okTypes}）；按文书类型/层级收窄分别命中的 case 与 govdoc/provincial 亦口径一致`;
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
  "us-lt-cited-conclusion.A1": () => {
    const corpus = loadDefaultCorpus();
    const call = routeHarness();
    const r = call("get", "/api/legal-text/search", { query: { q: "合同", preset: "effective-only" } });
    if (r.statusCode !== 200 || !r.body?.ok) fail(`REST 检索失败：HTTP ${r.statusCode}`);
    if (!r.body.hits?.length || r.body.hits.length < 2) fail("前置：一次检索应返回若干条结论");
    if (r.body.conclusions?.length !== r.body.hits.length) fail("返回的结论集合与命中不一致");

    let checkedCitations = 0;
    for (const hit of r.body.hits) {
      if (!Array.isArray(hit.citations) || hit.citations.length === 0) fail(`${hit.stable_id} 缺引用 citations`);
      if (!hit.conclusion?.citations?.length) fail(`${hit.stable_id} 的结论缺引用`);
      if (!hit.conclusion.text) fail(`${hit.stable_id} 的结论缺正文`);
      const doc = corpus.documents.find((d) => d.stable_id === hit.stable_id);
      if (!doc) fail(`${hit.stable_id} 不在内置语料中`);
      const realParagraphs = paragraphsOf(doc);
      for (const citation of hit.citations) {
        if (citation.stable_id !== hit.stable_id) fail(`引用文档不符：${citation.stable_id} != ${hit.stable_id}`);
        if (!Number.isInteger(citation.paragraph) || citation.paragraph < 1) fail(`${hit.stable_id} 引用缺合法段落号`);
        const real = realParagraphs.find((p) => p.number === citation.paragraph);
        if (!real) fail(`${hit.stable_id} 引用段落 ${citation.paragraph} 不存在（位置不可达）`);
        if (citation.quote !== real.text) fail(`${hit.stable_id} 引用原文与语料第 ${citation.paragraph} 段不一致`);
        if (!String(citation.anchor ?? "").endsWith(`#p${citation.paragraph}`)) fail(`${hit.stable_id} 缺段落锚点`);

        const resolved = resolveCitation(corpus, citation);
        if (!resolved.reachable) fail(`${hit.stable_id} 引用解析不可达：${resolved.reason}`);
        if (resolved.quote !== real.text) fail(`${hit.stable_id} 解析回的段落原文不一致`);

        const paragraphUrl = new URL(citation.url, "http://local.test");
        const paragraphRes = call("get", paragraphUrl.pathname);
        if (paragraphRes.statusCode !== 200 || !paragraphRes.body?.reachable) {
          fail(`${hit.stable_id} 段落回链 HTTP ${paragraphRes.statusCode} 不可达`);
        }
        if (paragraphRes.body.stable_id !== hit.stable_id || paragraphRes.body.paragraph !== citation.paragraph) {
          fail(`${hit.stable_id} 段落回链定位不符`);
        }
        if (paragraphRes.body.quote !== citation.quote) fail(`${hit.stable_id} 段落回链原文不符`);

        const docUrl = new URL(citation.backlink, "http://local.test");
        const docRes = call("get", docUrl.pathname);
        if (docRes.statusCode !== 200 || !docRes.body?.reachable) {
          fail(`${hit.stable_id} 文档回链 HTTP ${docRes.statusCode} 不可达`);
        }
        const anchored = docRes.body.paragraphs?.find((p) => p.fragment === docUrl.hash);
        if (!anchored || anchored.text !== citation.quote) fail(`${hit.stable_id} 文档回链锚点 ${docUrl.hash} 不存在`);

        const resolveUrl = new URL(citation.resolve_url, "http://local.test");
        const resolveRes = call("get", resolveUrl.pathname, {
          query: Object.fromEntries(resolveUrl.searchParams.entries()),
        });
        if (resolveRes.statusCode !== 200 || !resolveRes.body?.reachable) fail(`${hit.stable_id} 引用解析接口不可达`);
        if (resolveRes.body.quote !== citation.quote) fail(`${hit.stable_id} 引用解析接口原文不符`);
        checkedCitations += 1;
      }

      const expanded = call("post", "/api/legal-text/citations/expand", { body: { hit } });
      if (expanded.statusCode !== 200 || !expanded.body?.ok) fail(`${hit.stable_id} 展开引用失败：HTTP ${expanded.statusCode}`);
      if (expanded.body.reachable !== true) fail(`${hit.stable_id} 展开结论引用不可达：${expanded.body.label}`);
      if (!String(expanded.body.label ?? "").includes("出处可达")) fail(`${hit.stable_id} 展开结果未标「出处可达」`);
      if (expanded.body.citations?.length !== hit.citations.length) fail(`${hit.stable_id} 展开后引用条数不一致`);
      if (expanded.body.conclusion?.citations?.length !== hit.citations.length) fail(`${hit.stable_id} 展开结论未携带引用`);
      for (const expandedCitation of expanded.body.citations) {
        if (expandedCitation.reachable !== true) fail(`${hit.stable_id} 展开后引用不可达：${expandedCitation.reason}`);
        if (!String(expandedCitation.label ?? "").includes("出处可达")) fail(`${hit.stable_id} 展开后引用未标「出处可达」`);
        const real = realParagraphs.find((p) => p.number === expandedCitation.paragraph);
        if (!real || expandedCitation.quote !== real.text) fail(`${hit.stable_id} 展开后引用未回到真实文档段落`);
      }
    }

    const firstHit = r.body.hits[0];
    const fabricated = resolveCitation(corpus, {
      stable_id: firstHit.stable_id,
      paragraph: 9999,
      quote: firstHit.citations[0].quote,
    });
    if (fabricated.reachable !== false || !String(fabricated.label ?? "").includes("出处不可达")) {
      fail("越界段落的伪造引用未被判为「出处不可达」");
    }

    return `检索 ${r.body.hits.length} 条结论，展开 ${checkedCitations} 条引用均回链到真实文档段落且可达，伪造越界段落判不可达`;
  },
  "us-lt-cited-conclusion.A2": () => {
    const brokenCorpus = {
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
          source_path: "/tmp/legal-text-missing-source-404.txt",
          as_of: "2026-12-27",
        },
      ],
    };
    const call = routeHarness({ legalTextCorpus: brokenCorpus });
    const r = call("get", "/api/legal-text/search", { query: { q: "合同" } });
    if (r.statusCode !== 200 || !r.body?.ok) fail(`REST 检索失败：HTTP ${r.statusCode}`);
    if (r.body.total !== 2 || r.body.hits?.length !== 2) fail(`来源不可达的结论被静默丢掉：实得 ${r.body.total}`);
    for (const hit of r.body.hits) {
      if (!hit.citations?.length) fail(`${hit.stable_id} 静默去掉了引用`);
      if (hit.source_status?.reachable !== false) fail(`${hit.stable_id} 未判为出处不可达`);
      if (!String(hit.source_status?.label ?? "").includes("出处不可达")) fail(`${hit.stable_id} 未明示「出处不可达」`);
      if (!hit.warnings?.includes("出处不可达")) fail(`${hit.stable_id} warnings 缺「出处不可达」`);
      if (hit.conclusion?.reachable !== false) fail(`${hit.stable_id} 结论未携带不可达状态`);
    }
    const first = r.body.hits[0];
    if (first.citations.length !== 1) fail("不可达结论应保留原引用条数");

    const expanded = call("post", "/api/legal-text/citations/expand", { body: { hit: first } });
    if (expanded.statusCode !== 200 || !expanded.body?.ok) fail(`展开引用失败：HTTP ${expanded.statusCode}`);
    if (expanded.body.citations?.length !== first.citations.length) fail("展开后不可达引用被剔除");
    if (!String(expanded.body.label ?? "").includes("出处不可达")) fail("展开结果未明示「出处不可达」");
    if (!expanded.body.citations.every((c) => c.reachable === false && String(c.label).includes("出处不可达"))) {
      fail("展开后的引用未逐条标注「出处不可达」");
    }

    const resolved = call("get", "/api/legal-text/citations/resolve", {
      query: { stable_id: first.stable_id, paragraph: String(first.citation.paragraph) },
    });
    if (resolved.statusCode !== 200) fail(`引用解析接口异常：HTTP ${resolved.statusCode}`);
    if (resolved.body?.reachable !== false || !String(resolved.body?.label ?? "").includes("出处不可达")) {
      fail("引用解析未返回「出处不可达」");
    }
    if (resolved.body.quote !== first.citation.quote) fail("不可达引用不应丢失原文引文");

    const paragraphUrl = new URL(first.citation.url, "http://local.test");
    const paragraph = call("get", paragraphUrl.pathname);
    if (paragraph.statusCode !== 200 || paragraph.body?.reachable !== false) {
      fail("回链落点未如实返回不可达状态");
    }
    if (!String(paragraph.body?.label ?? "").includes("出处不可达")) fail("回链落点未明示「出处不可达」");

    return `来源缺失/不可读的 ${r.body.total} 条结论均保留引用并标注「出处不可达」，展开/解析/回链都不静默丢条`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);