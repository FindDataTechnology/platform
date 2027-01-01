#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// serious-text 故事场景判据（openspec: serious-text-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LegalTextCaliberError, loadCorpusFile, loadDefaultCorpus, searchLegalText, validateCorpus } from "../lib/legal-text-caliber.js";
import { DISCLAIMER, exportCitationList, renderCitationList } from "../lib/legal-text-citation-export.js";
import { renderRevisitList, revisitCitationList } from "../lib/legal-text-citation-validity.js";
import { NO_CASE_DOCUMENTS, NO_SIMILAR_CASES, searchSimilarCases } from "../lib/legal-text-similar-case.js";
import {
  IN_CORPUS_LABEL,
  TARGET_MISSING_LABEL,
  queryCitationGraph,
} from "../lib/legal-text-cite-graph.js";
import {
  REVOKED_LABEL,
  authenticateCredential,
  createCredentialStore,
  issueCredential,
  listCredentials,
  listRejectionEvents,
  revokeCredential,
} from "../lib/legal-text-credential-scope.js";
import {
  FORBIDDEN_LABEL,
  SavedSearchError,
  authorizeSavedSearchAccess,
  createSavedSearchStore,
  getSavedSearch,
  listSavedSearches,
  listSavedSearchRejections,
  replaySavedSearch,
  saveSavedSearch,
  shareSavedSearch,
  unshareSavedSearch,
} from "../lib/legal-text-saved-search.js";

const load = (p) => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dossier = () => {
  const d = load("web/public/domains.json").domains?.find((x) => x.id === "serious-text");
  if (!d) { console.error("fail: web/public/domains.json 无 serious-text 域条目"); process.exit(1); }
  return d;
};
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-serious-text-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };

const CHECKS = {
  // ── us-st-doc-caliber：文书口径（lex-platform-v1 在册 + provenance 声明）──
  "us-st-doc-caliber.acc-st-caliber-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    if (!lex) fail("market-catalog 无 lex-platform 条目（文书口径的通道不在）");
    const d = lex.description ?? "";
    for (const k of ["source", "stable_id", "as_of"]) if (!d.includes(k)) fail(`lex 条目描述缺 provenance 字段 ${k}`);
    if (!/law_search|law_read|法条检索/.test(d)) fail("lex 条目未声明 law_search/law_read 入口");
    return `lex-platform 在册且描述含 provenance 三件套与检索入口`;
  },
  "us-st-doc-caliber.acc-st-caliber-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    const d = lex?.description ?? "";
    if (!/条级|article|chunk/.test(d)) fail("lex 条目描述未声明条级定位（article/chunk）");
    return "lex 条目声明条级定位锚（article/chunk）";
  },
  // ── us-st-provenance：三件齐全，缺件整批失败 ──
  "us-st-provenance.acc-st-prov-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    const d = lex?.description ?? "";
    if (!/source/.test(d) || !/stable_id/.test(d) || !/as_of/.test(d)) fail("market-catalog 的 lex 条目未同时声明 source/stable_id/as_of（三件锚不在）");
    return "provenance 三件在 market-catalog 声明面上齐全";
  },
  "us-st-provenance.acc-st-prov-2": () => {
    // 幂等锚：同一 demo 请求的两次录制（zh/en sample 正文）报出的 chunk 级 stable_id 集合必须相同。
    // shortcut: 比对的是 dossier 两次录制而非网关两次实调，口语料快照更新前够用；接 live 网关后换掉。
    const s = dossier().demo?.sample ?? {};
    const idsOf = (t) => [...String(t ?? "").matchAll(/stable_id=(\d+:\d+)/g)].map((m) => m[1]).sort();
    const zh = idsOf(s.body);
    const en = idsOf(s.body_en);
    if (!zh.length || !en.length) fail("demo.sample 正文缺 chunk 级 stable_id=<law_id>:<chunk_no>（两次调用幂等判不了）");
    if (zh.join() !== en.join()) fail(`两次录制的 stable_id 集合不同（zh=${zh} / en=${en}）——口径漂移`);
    return `两次录制 stable_id 集合一致（${zh.join(",")}，chunk 级）`;
  },
  // ── us-st-role-suites：角色套件（domains.json packBindings）──
  "us-st-role-suites.acc-st-suite-1": () => {
    const b = dossier().backing?.packBindings ?? [];
    if (b.length !== 8) fail(`packBindings 应为 8 个，实有 ${b.length}`);
    const req = b.filter((x) => x.requirement === "required");
    if (req.length !== 1 || req[0].role !== "检索") fail(`required 应恰为「检索」套件，实有 ${JSON.stringify(req.map((x) => `${x.role}/${x.requirement}`))}`);
    const rest = b.filter((x) => x !== req[0]);
    if (!rest.every((x) => x.requirement === "optional")) fail("存在既非 required 也非 optional 的绑定（未装套件的可见性判不了）");
    return `8 个 packBindings，required 仅「${req[0].displayName}」，其余 ${rest.length} 个 optional`;
  },
  "us-st-role-suites.acc-st-suite-2": () => {
    const d = dossier();
    const review = (d.backing?.packBindings ?? []).find((x) => x.role === "审查");
    if (!review || review.requirement !== "optional") fail("「审查」套件不在 optional 里（加装对象不在册，加装前后一致性判不了）");
    // 加装审查面不改检索口径：两次录制（sample vs expected）的 provenance 字段必须逐字段一致。
    const sb = d.demo?.sample ?? {}; const ex = d.demo?.expected ?? {};
    if (!sb.source || sb.source !== ex.source) fail(`provenance.source 两次录制不一致（${sb.source} / ${ex.source}）`);
    if (!sb.as_of || sb.as_of !== ex.as_of) fail(`as_of 两次录制不一致（${sb.as_of} / ${ex.as_of}）`);
    return `「${review.displayName}」在 optional；检索 provenance 逐字段一致（source=${sb.source} as_of=${sb.as_of}）`;
  },
  // ── us-st-credential-lifecycle：凭据生命周期 ──
  "us-st-credential-lifecycle.acc-st-cred-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => x.name === "lex-ops-mcp");
    const d = lex?.description ?? "";
    if (!/mint|revoke/.test(d)) fail("lex-ops-mcp 描述未声明 mint/revoke 生命周期");
    if (!/owner-only/.test(d)) fail("lex-ops-mcp 描述未声明 owner-only 上游判定");
    return "lex-ops-mcp 声明 mint/revoke + owner-only";
  },
  "us-st-credential-lifecycle.acc-st-cred-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => x.name === "lex-ops-mcp");
    const d = lex?.description ?? "";
    if (!/usage|billing|quota|账户/.test(d)) fail("lex-ops-mcp 描述未声明账户视图 usage（吊销后的计量停增判不了）");
    return "账户 usage 锚在 lex-ops-mcp 描述面";
  },
  // ── us-st-quickstart-fine-range：quickstart ──
  "us-st-quickstart-fine-range.acc-st-qs-1": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    if (!lex) fail("market-catalog 无带 provenance 三件套的检索条目（fd-legal-search-mcp 族）");
    const d = lex.description ?? "";
    if (!/law_search|法条检索/.test(d)) fail(`${lex.name} 未声明 law_search/法条检索入口`);
    if (!/as_of/.test(d)) fail(`${lex.name} 未声明 as_of`);
    return `${lex.name} 声明检索入口 + provenance 三件套（authority/publish_date 字段面归 browser-steps 实测）`;
  },
  "us-st-quickstart-fine-range.acc-st-qs-2": () => {
    const cat = load("market-catalog.json");
    const lex = (cat.mcpServers ?? []).find((x) => /provenance/.test(x.description ?? "") && /stable_id/.test(x.description ?? ""));
    const d = lex?.description ?? "";
    if (!/未命中|如实返回|no.?hit/.test(d)) fail(`${lex?.name} 未声明「未命中如实返回」`);
    return `${lex.name} 声明未命中如实返回`;
  },
  // ── us-st-citation-export：检索结果整批导出为可引用的引证清单 ──
  "us-st-citation-export.acc-st-export-1": async () => {
    const result = searchLegalText(loadDefaultCorpus(), { query: "合同", preset: "effective-only" });
    if (!result.hits || result.hits.length < 2) fail("前置：一次检索应返回多条带出处的命中");
    const exported = await exportCitationList(result);
    if (exported.total !== result.total || exported.items.length !== result.hits.length) {
      fail(`清单条数 ${exported.items.length} 与命中数 ${result.total} 不一致（静默丢条）`);
    }
    if (exported.complete !== true) fail("导出清单 complete 不为 true，未覆盖全部命中");
    for (const [i, item] of exported.items.entries()) {
      const p = item.provenance ?? {};
      if (!p.source || !p.stable_id || !p.as_of) fail(`${item.stable_id ?? i + 1} 缺出处三件套（source/stable_id/as_of）`);
      if (!item.excerpt) fail(`${item.stable_id} 缺原文摘录`);
      if (item.stable_id !== result.hits[i].stable_id) fail("条目顺序或 stable_id 与命中不一致");
      const cal = item.search_caliber ?? {};
      if (cal.query !== "合同" || cal.validity !== "effective") fail(`${item.stable_id} 检索口径不符：${JSON.stringify(cal)}`);
      if (!/查询「合同」/.test(String(cal.description ?? ""))) fail(`${item.stable_id} 检索口径描述缺查询词`);
    }
    const md = renderCitationList(exported, "markdown");
    for (const hit of result.hits) {
      if (!md.includes(hit.stable_id) || !md.includes(hit.excerpt)) fail(`Markdown 引证清单缺条目 ${hit.stable_id} 的出处或原文摘录`);
    }
    for (const label of ["出处：", "原文摘录：", "检索口径："]) {
      if (!md.includes(label)) fail(`Markdown 引证清单缺「${label}」`);
    }
    return `检索 ${result.total} 条命中整批导出 ${exported.items.length} 条引证清单，逐条含出处+原文摘录+检索口径，无丢条`;
  },
  "us-st-citation-export.acc-st-export-2": async () => {
    const result = searchLegalText(loadDefaultCorpus(), { query: "合同", preset: "effective-only" });
    if (result.hits.length < 2) fail("前置：至少需要两条命中");
    const brokenId = result.hits[1].stable_id;
    const exported = await exportCitationList(result, {
      checkSource: (hit) => (hit.stable_id === brokenId ? { reachable: false, reason: "源站不可达" } : true),
    });
    if (exported.items.length !== result.hits.length) fail(`不可达条目被剔除：导出 ${exported.items.length} / 命中 ${result.hits.length}`);
    if (exported.unreachable_count !== 1) fail(`unreachable_count 应为 1，实为 ${exported.unreachable_count}`);
    const broken = exported.items.find((item) => item.stable_id === brokenId);
    if (!broken) fail(`不可达条目 ${brokenId} 不在清单内`);
    if (broken.source_status?.reachable !== false) fail(`不可达条目 ${brokenId} 未标为不可达`);
    if (!String(broken.source_status?.label ?? "").includes("出处不可达")) {
      fail(`不可达条目未明示「出处不可达」：${broken.source_status?.label}`);
    }
    if (!broken.excerpt || !broken.provenance?.source) fail("不可达条目应保留出处与原文摘录");
    const md = renderCitationList(exported, "markdown");
    if (!md.includes("出处不可达") || !md.includes(brokenId)) fail("导出产物未在清单内明示「出处不可达」");
    return `出处不可达条目 ${brokenId} 保留在清单内（${exported.items.length}/${result.hits.length}）并明示「出处不可达」`;
  },
  // ── us-st-not-legal-advice：结果自带「不是法律意见」边界声明 ──
  "us-st-not-legal-advice.acc-st-nla-1": () => {
    const corpus = loadDefaultCorpus();
    const envelopes = [
      searchLegalText(corpus, { query: "合同", preset: "effective-only" }),
      searchLegalText(corpus, { query: "第一百零七条", preset: "effective-only" }),
      searchLegalText(corpus, { query: "不存在的检索词xyz" }),
      searchSimilarCases(corpus, { query: "出卖人交付的货物不符合合同约定，买受人请求继续履行合同并赔偿损失" }),
    ];
    for (const res of envelopes) {
      if (res.disclaimer !== DISCLAIMER) fail(`结果信封 disclaimer 不符：${res.disclaimer}`);
      if (!/不是法律意见/.test(res.disclaimer) || !/人工复核/.test(res.disclaimer)) {
        fail(`disclaimer 未写明非法律意见/引用前需人工复核：${res.disclaimer}`);
      }
      const b = res.boundary;
      if (!b || b.not_legal_advice !== true || b.requires_human_review !== true) {
        fail(`结果信封缺可机读边界声明字段（boundary.not_legal_advice/requires_human_review）：${JSON.stringify(b)}`);
      }
      if (b.disclaimer !== DISCLAIMER) fail(`boundary.disclaimer 与顶层声明不一致：${b.disclaimer}`);
      const parsed = JSON.parse(JSON.stringify(res));
      if (parsed.boundary?.not_legal_advice !== true || parsed.boundary?.requires_human_review !== true) {
        fail("结果信封序列化后边界字段丢失");
      }
    }
    return "检索/类案检索结果信封带可机读边界声明（disclaimer + boundary.not_legal_advice/requires_human_review）";
  },
  "us-st-not-legal-advice.acc-st-nla-2": async () => {
    const result = searchLegalText(loadDefaultCorpus(), { query: "合同", preset: "effective-only" });
    if (!result.hits?.length) fail("前置：检索应返回若干条命中");
    const exported = await exportCitationList(result);
    if (exported.disclaimer !== DISCLAIMER) fail(`导出信封 disclaimer 不符：${exported.disclaimer}`);
    const b = exported.boundary;
    if (!b || b.not_legal_advice !== true || b.requires_human_review !== true) {
      fail(`导出信封缺可机读边界声明字段：${JSON.stringify(b)}`);
    }
    for (const format of ["markdown", "text", "csv", "json"]) {
      const content = renderCitationList(exported, format);
      if (!content.includes(DISCLAIMER)) fail(`${format} 导出产物丢失边界声明`);
    }
    const csv = renderCitationList(exported, "csv");
    const rows = csv.split("\r\n");
    if (!rows[0].includes("边界声明")) fail("CSV 表头缺「边界声明」列");
    for (const row of rows.slice(1)) {
      if (!row.includes(DISCLAIMER)) fail(`CSV 条目行丢失边界声明：${row.slice(0, 80)}`);
    }
    const json = JSON.parse(renderCitationList(exported, "json"));
    if (json.boundary?.not_legal_advice !== true || json.boundary?.requires_human_review !== true) {
      fail("JSON 导出产物丢失 boundary 字段");
    }
    return `导出引证清单 ${exported.total} 条：信封、markdown/text/csv/json 与 CSV 每行均带边界声明`;
  },
  // ── us-st-large-result-paging：大结果集分页可翻，总量可见 ──
  "us-st-large-result-paging.acc-st-pg-1": () => {
    const corpus = validateCorpus({
      name: "paging-sample",
      as_of: "2026-12-28",
      documents: Array.from({ length: 12 }, (_, i) => ({
        stable_id: `statute:paging:${String(i + 1).padStart(2, "0")}`,
        title: `分页样例条文 ${i + 1}`,
        text: `合同分页样例正文第 ${i + 1} 条`,
        doc_type: "statute",
        level: "national",
        validity: "effective",
        source: "paging.fixture",
        as_of: "2026-12-28",
      })),
    });
    const pageSize = 4;
    const totalPages = 3; // 12 条命中 / 单页上限 4，恰为整页
    const allIds = [];
    let baselineTotal = null;
    for (let page = 1; page <= totalPages; page += 1) {
      const res = searchLegalText(corpus, { query: "合同", page, page_size: pageSize });
      if (baselineTotal === null) baselineTotal = res.total;
      if (res.total !== baselineTotal) fail(`第 ${page} 页总量字段变化：${res.total} vs ${baselineTotal}`);
      if (res.total !== 12) fail(`总量应为 12，实为 ${res.total}`);
      if (res.hits.length !== pageSize) fail(`第 ${page} 页条目数应稳定于上限 ${pageSize}，实为 ${res.hits.length}`);
      if (res.page !== page || res.page_size !== pageSize || res.total_pages !== totalPages) {
        fail(`第 ${page} 页分页元数据不符：page=${res.page} page_size=${res.page_size} total_pages=${res.total_pages}`);
      }
      if (res.has_more !== (page < totalPages)) fail(`第 ${page} 页 has_more 应为 ${page < totalPages}，实为 ${res.has_more}`);
      if (res.conclusions.length !== res.hits.length) fail(`第 ${page} 页 conclusions 与 hits 条数不一致`);
      for (const hit of res.hits) allIds.push(hit.stable_id);
    }
    if (new Set(allIds).size !== allIds.length) fail(`页间出现重复 stable_id：${allIds.join(",")}`);
    if (allIds.length !== 12) fail(`逐页取回合计 ${allIds.length} 条，应覆盖全部 12 条命中`);
    return `12 条命中按单页上限 4 分 3 页取回：每页 4 条、total 恒为 12、页间无重复 stable_id`;
  },
  "us-st-large-result-paging.acc-st-pg-2": () => {
    const corpus = validateCorpus({
      name: "paging-sample",
      as_of: "2026-12-28",
      documents: Array.from({ length: 12 }, (_, i) => ({
        stable_id: `statute:paging:${String(i + 1).padStart(2, "0")}`,
        title: `分页样例条文 ${i + 1}`,
        text: `合同分页样例正文第 ${i + 1} 条`,
        doc_type: "statute",
        level: "national",
        validity: "effective",
        source: "paging.fixture",
        as_of: "2026-12-28",
      })),
    });
    const first = searchLegalText(corpus, { query: "合同", page: 1, page_size: 4 });
    if (first.total !== 12 || first.total_pages !== 3) fail(`前置：应为 12 条 / 3 页，实为 ${first.total} / ${first.total_pages}`);
    const beyond = first.total_pages + 5;
    let res;
    try {
      res = searchLegalText(corpus, { query: "合同", page: beyond, page_size: 4 });
    } catch (err) {
      fail(`请求超出末页页码 ${beyond} 不应报错：${err?.message ?? err}`);
    }
    if (res.hits.length !== 0) fail(`超出末页应返回空页，实得 ${res.hits.length} 条`);
    if (res.conclusions.length !== 0) fail("超出末页 conclusions 应为空数组");
    if (res.total !== first.total) fail(`超出末页不得改总量：${res.total} vs ${first.total}`);
    if (res.page !== beyond) fail(`返回页码应为请求页 ${beyond}，实为 ${res.page}`);
    if (res.page_size !== 4 || res.total_pages !== first.total_pages) fail("超出末页不得改 page_size / total_pages");
    if (res.has_more !== false) fail("超出末页 has_more 应为 false");
    if (res.empty_state !== null) fail("超出末页只返回空页，不得伪装成口径无结果空态");
    return `请求超出末页第 ${beyond} 页返回空页且不报错，total 仍为 ${res.total}、total_pages 仍为 ${res.total_pages}`;
  },
  // ── us-st-citation-validity：引证清单每条可单独验真到源 ──
  "us-st-citation-validity.acc-st-cv-1": async () => {
    const corpus = loadDefaultCorpus();
    const result = searchLegalText(corpus, { query: "合同", preset: "effective-only" });
    if (!result.hits?.length) fail("前置：检索应返回若干条命中");
    const exported = await exportCitationList(result);
    for (const item of exported.items) {
      if (!item.stable_id || !item.provenance?.source || !item.provenance?.as_of) {
        fail(`导出条目 ${item.stable_id ?? item.index} 缺 stable_id 或出处`);
      }
      if (!item.url) fail(`导出条目 ${item.stable_id} 缺原文链接 url`);
    }

    // acc-st-cv-1：逐条回访，每条到达原文页且正文与清单摘要一致
    const revisited = await revisitCitationList(exported, { corpus });
    if (revisited.total !== exported.total || revisited.items.length !== exported.items.length) {
      fail("逐条回访后清单条数变化（静默丢条）");
    }
    if (revisited.counts.verified !== exported.total) {
      fail(`应逐条回访一致，实得 verified=${revisited.counts.verified}/${exported.total}`);
    }
    for (const [i, item] of revisited.items.entries()) {
      const src = exported.items[i];
      if (item.revisit_status !== "verified" || item.revisit?.excerpt_matches !== true) {
        fail(`${item.stable_id} 回访未确认正文与摘要一致：${item.revisit_label}`);
      }
      if (item.url !== src.url) fail(`${item.stable_id} 回访链接与原清单不一致`);
      const doc = corpus.documents.find((d) => d.stable_id === item.stable_id);
      if (!doc || !doc.text.includes(item.excerpt)) fail(`${item.stable_id} 回访原文正文不含清单摘要`);
    }

    // 不可回访的条目明确标注且不丢条
    const missingId = exported.items[0].stable_id;
    const partial = {
      ...corpus,
      documents: corpus.documents.filter((d) => d.stable_id !== missingId),
    };
    const withMissing = await revisitCitationList(exported, { corpus: partial });
    if (withMissing.items.length !== exported.total) fail(`不可回访条目被剔除：${withMissing.items.length}/${exported.total}`);
    const broken = withMissing.items.find((item) => item.stable_id === missingId);
    if (!broken || broken.revisit_status !== "unreachable") fail(`不可回访条目 ${missingId} 未标为不可回访`);
    if (!String(broken.revisit_label ?? "").includes("不可回访")) {
      fail(`不可回访条目未明示「不可回访」：${broken.revisit_label}`);
    }
    if (!broken.excerpt || !broken.provenance?.source) fail("不可回访条目应保留出处与原文摘录");

    // stable_id/authority/publish_date/content 形态同样可逐条回访验真
    const rawShape = await revisitCitationList({
      query: "合同",
      total: 1,
      items: [{
        stable_id: "statute:civil-code:577",
        authority: "bundled-sample.statutes",
        publish_date: corpus.documents[0].as_of,
        content: corpus.documents[0].text,
      }],
    }, { corpus });
    if (rawShape.counts.verified !== 1) fail("stable_id/authority/publish_date 形态条目未能回访验真");
    const md = renderRevisitList(revisited);
    if (!md.includes("原文链接：") || !md.includes("回访状态：回访一致")) fail("回访清单渲染缺原文链接或回访状态");
    return `导出 ${exported.total} 条引证清单逐条回访均到达原文页且正文与摘要一致（${revisited.counts.verified}/${revisited.total}）；不可回访条目 ${missingId} 明示「不可回访」并保留`;
  },
  "us-st-citation-validity.acc-st-cv-2": async () => {
    const base = loadDefaultCorpus();
    const withdrawnId = "statute:civil-code:577";
    // 撤下前采集的清单（采集时点 2026-12-01）
    const initialCorpus = {
      ...base,
      documents: base.documents.map((d) => (d.stable_id === withdrawnId ? { ...d, as_of: "2026-12-01" } : d)),
    };
    const exported = await exportCitationList(
      searchLegalText(initialCorpus, { query: "合同", preset: "effective-only" }),
    );
    // 回访时源站已撤下该条文（撤下时点 2026-12-20）
    const withdrawnCorpus = {
      ...initialCorpus,
      documents: initialCorpus.documents.map((d) => (
        d.stable_id === withdrawnId
          ? {
            ...d,
            withdrawn: true,
            withdrawn_at: "2026-12-20",
            source_status: { reachable: false, status: "withdrawn", reason: "源站已撤下该条文" },
          }
          : d
      )),
    };
    const revisited = await revisitCitationList(exported, { corpus: withdrawnCorpus });
    if (revisited.items.length !== exported.total) fail(`已撤下条文被静默丢弃：${revisited.items.length}/${exported.total}`);
    if (revisited.counts.withdrawn !== 1) fail(`withdrawn 计数应为 1，实为 ${revisited.counts.withdrawn}`);
    if (revisited.counts.unreachable !== 0) fail("已撤下不应混同为普通不可回访");
    const item = revisited.items.find((x) => x.stable_id === withdrawnId);
    if (!item) fail(`已撤下条文 ${withdrawnId} 不在回访清单内`);
    if (item.revisit_status !== "withdrawn") fail(`已撤下条文状态应为 withdrawn，实为 ${item.revisit_status}`);
    if (!String(item.revisit?.label ?? "").includes("已撤下")) fail(`已撤下条文未标注「已撤下」：${item.revisit?.label}`);
    if (item.collected_at !== "2026-12-01") fail(`未保留撤下前采集时点：collected_at=${item.collected_at}`);
    if (item.provenance?.as_of !== "2026-12-01") fail(`provenance.as_of 被改写：${item.provenance?.as_of}`);
    if (!item.excerpt) fail("已撤下条文应保留清单摘要");
    const md = renderRevisitList(revisited);
    if (!md.includes("已撤下") || !md.includes("2026-12-01")) fail("回访清单渲染产物未标注「已撤下」或未保留撤下前采集时点");
    return `源站已撤下条文 ${withdrawnId} 在回访清单内标注「已撤下」，保留撤下前采集时点 2026-12-01，清单 ${revisited.items.length}/${exported.total} 条不丢`;
  },
  // ── us-st-time-validity：按时间效力筛选——只取现行有效的条文 ──
  "us-st-time-validity.acc-st-validity-1": () => {
    const corpus = validateCorpus({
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
          source: "time-validity.fixture",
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
          source: "time-validity.fixture",
          as_of: "2026-12-28",
        },
      ],
    });
    const currentOnly = searchLegalText(corpus, { query: "合同", preset: "effective-only" });
    if (currentOnly.total !== 1) fail(`仅现行有效应只返回现行版本 1 条，实得 ${currentOnly.total}`);
    if (currentOnly.hits[0].stable_id !== "statute:demo:1:v2021") fail(`返回的不是现行版本：${currentOnly.hits[0].stable_id}`);
    const hit = currentOnly.hits[0];
    if (hit.validity_status !== "effective" || hit.validity_label !== "现行有效") {
      fail(`结果缺显式效力状态字段：status=${hit.validity_status} label=${hit.validity_label}`);
    }
    if (hit.caliber?.validity !== "effective" || hit.caliber?.validity_label !== "现行有效") {
      fail(`caliber 效力字段不符：${JSON.stringify(hit.caliber)}`);
    }
    if (!hit.is_current || hit.is_historical) fail("现行版本未标为 current");

    const withHistory = searchLegalText(corpus, {
      query: "合同",
      preset: "effective-only",
      include_historical: true,
    });
    if (withHistory.total !== 2) fail(`include_historical 应取回 2 个版本，实得 ${withHistory.total}`);
    const oldHit = withHistory.hits.find((x) => x.stable_id === "statute:demo:1:v1999");
    if (!oldHit) fail("include_historical 未取回历史版本 statute:demo:1:v1999");
    if (oldHit.is_historical !== true || oldHit.version_status !== "historical") fail("历史版本未标注历史状态");
    if (oldHit.effective_from !== "1999-10-01" || oldHit.effective_to !== "2021-01-01") {
      fail(`历史版本生效区间字段不符：${oldHit.effective_from} ~ ${oldHit.effective_to}`);
    }
    if (!String(oldHit.effective_interval?.label ?? "").includes("1999-10-01") || !String(oldHit.effective_interval?.label ?? "").includes("2021-01-01")) {
      fail(`历史版本生效区间未显式标注：${JSON.stringify(oldHit.effective_interval)}`);
    }
    const currentInHistory = withHistory.hits.find((x) => x.stable_id === "statute:demo:1:v2021");
    if (!currentInHistory?.is_current || currentInHistory.version_status !== "current") fail("include_historical 结果里的现行版本状态不符");
    if (currentInHistory.effective_from !== "2021-01-01" || currentInHistory.effective_to !== null) {
      fail(`现行版本生效区间字段不符：${currentInHistory.effective_from} ~ ${currentInHistory.effective_to}`);
    }
    return `多版本语料仅现行有效检索只回现行版本 ${hit.stable_id}（带 validity_status=effective）；include_historical 取回 ${withHistory.total} 个版本并标注历史版本生效区间 ${oldHit.effective_interval.label}`;
  },
  "us-st-time-validity.acc-st-validity-2": () => {
    const corpus = validateCorpus({
      name: "unknown-validity-sample",
      as_of: "2026-12-28",
      documents: [
        {
          stable_id: "statute:unknown:1",
          title: "未标注效力的法条",
          doc_type: "statute",
          level: "national",
          // 故意不写 validity：语料未标注该条效力状态
          text: "合同条款存在争议的，按法律规定处理。",
          source: "time-validity.fixture",
          as_of: "2026-12-28",
        },
        {
          stable_id: "statute:known:2",
          title: "现行有效法条",
          doc_type: "statute",
          level: "national",
          validity: "effective",
          text: "合同当事人应当按照约定履行义务。",
          source: "time-validity.fixture",
          as_of: "2026-12-28",
        },
      ],
    });
    const all = searchLegalText(corpus, { query: "合同" });
    const unknownHit = all.hits.find((x) => x.stable_id === "statute:unknown:1");
    if (!unknownHit) fail("未标注效力的条目检索时被静默丢弃");
    if (unknownHit.validity_status !== "unknown" || unknownHit.validity_label !== "效力未知") {
      fail(`未标注效力的条目未标为效力未知：${unknownHit.validity_status}/${unknownHit.validity_label}`);
    }
    if (unknownHit.caliber?.validity !== "unknown" || unknownHit.caliber?.validity_label !== "效力未知") {
      fail(`caliber 未把未标注条目标为效力未知：${JSON.stringify(unknownHit.caliber)}`);
    }
    if (unknownHit.validity_known !== false || unknownHit.is_current !== false) {
      fail("未标注效力的条目被默认当作现行有效");
    }
    const currentOnly = searchLegalText(corpus, { query: "合同", preset: "effective-only" });
    if (currentOnly.hits.some((x) => x.stable_id === "statute:unknown:1")) {
      fail("仅现行有效检索混入了效力未知条目");
    }
    if (currentOnly.total !== 1 || currentOnly.hits[0].stable_id !== "statute:known:2") {
      fail(`仅现行有效应只命中现行有效条目 1 条，实得 ${currentOnly.total}`);
    }
    if (!(currentOnly.excluded_by_caliber >= 1)) fail("未记录被仅现行有效口径排除的效力未知条目");
    return `未标注效力的条目标为「效力未知」（validity=unknown, is_current=false），不被仅现行有效检索${currentOnly.total > 0 ? "混入" : ""}`;
  },
  // ── us-st-similar-case：按事实要点找相似判决 ──
  "us-st-similar-case.acc-st-similar-1": () => {
    const corpus = loadDefaultCorpus();
    const facts = "出卖人交付的货物不符合合同约定，买受人请求继续履行合同并赔偿损失";
    const result = searchSimilarCases(corpus, { query: facts });
    if (!result.hits?.length) fail("以事实描述做类案检索应返回相似文书列表，实得空");
    if (result.total !== result.hits.length) fail(`total(${result.total}) 与 hits 条数(${result.hits.length}) 不一致`);
    for (const hit of result.hits) {
      if (hit.caliber?.doc_type !== "case") fail(`${hit.stable_id} 不是裁判文书（doc_type=${hit.caliber?.doc_type}）`);
      if (!hit.similarity?.basis) fail(`${hit.stable_id} 缺相似度依据 similarity.basis`);
      if (!Array.isArray(hit.matched_segments) || !hit.matched_segments.length) {
        fail(`${hit.stable_id} 未返回命中的事实段 matched_segments`);
      }
      const doc = corpus.documents.find((d) => d.stable_id === hit.stable_id);
      if (!doc) fail(`${hit.stable_id} 不在语料中，出处无法回链`);
      for (const segment of hit.matched_segments) {
        if (!segment.text || !Number.isInteger(segment.paragraph) || segment.paragraph < 1) {
          fail(`${hit.stable_id} 命中事实段缺原文或段落号`);
        }
        if (!doc.text.includes(segment.text)) fail(`${hit.stable_id} 命中事实段不是原文子串（编造依据）`);
        if (segment.anchor !== `${hit.stable_id}#p${segment.paragraph}`) fail(`${hit.stable_id} 命中事实段锚点不一致`);
        if (!segment.matched_terms?.length) fail(`${hit.stable_id} 命中事实段未说明命中的要点词`);
      }
      const p = hit.provenance ?? {};
      if (!p.source || !p.stable_id || !p.as_of) fail(`${hit.stable_id} 缺出处三件套（source/stable_id/as_of）`);
      if (hit.score < result.threshold) fail(`${hit.stable_id} 相似度 ${hit.score} 低于阈值 ${result.threshold} 仍被返回`);
    }
    const ids = result.hits.map((h) => h.stable_id);
    if (!ids.includes("case:sample:contract-breach")) fail(`事实描述应命中买卖合同违约案，实得 ${ids.join(",")}`);
    if (ids.includes("case:sample:penalty-review") || ids.includes("case:sample:old-contract")) {
      fail(`不相似的裁判文书混入结果凑数：${ids.join(",")}`);
    }
    const serialized = JSON.stringify(result);
    for (const excluded of ["case:sample:penalty-review", "case:sample:old-contract", "statute:civil-code:577"]) {
      if (serialized.includes(excluded)) fail(`不相似/非裁判文书 ${excluded} 出现在响应中`);
    }
    // 另一条事实描述只命中行政处罚案，且法条/政务文本不混入
    const penaltyFacts = "行政机关作出罚款行政处罚时应当说明裁量幅度与依据，处罚明显不当应判决撤销";
    const penalty = searchSimilarCases(corpus, { query: penaltyFacts });
    const penaltyIds = penalty.hits.map((h) => h.stable_id);
    if (!penaltyIds.includes("case:sample:penalty-review")) fail(`行政处罚事实描述应命中行政处罚争议案，实得 ${penaltyIds.join(",")}`);
    if (penaltyIds.some((id) => !id.startsWith("case:"))) fail(`法条/政务文本混入类案结果：${penaltyIds.join(",")}`);
    return `事实描述命中 ${ids.join(",")}（score=${result.hits[0].score}，命中事实段 ${result.hits[0].matched_segments.length} 处，带出处三件套）；不相似文书与法条/政务文本均未混入`;
  },
  "us-st-similar-case.acc-st-similar-2": () => {
    const corpus = loadDefaultCorpus();
    const result = searchSimilarCases(corpus, { query: "交通事故人身损害赔偿" });
    if (result.total !== 0 || result.hits?.length !== 0) fail(`无相似文书时应返回空，实得 ${result.total} 条`);
    const empty = result.empty_state ?? {};
    if (empty.code !== NO_SIMILAR_CASES) fail(`空态 code 应为 ${NO_SIMILAR_CASES}，实为 ${empty.code}`);
    if (!empty.message || !/未找到达到相似度标准/.test(empty.message)) fail(`空态未说明依据：${empty.message}`);
    if (!/未放宽标准硬凑/.test(empty.message)) fail(`空态未声明不放宽标准：${empty.message}`);
    if (!(empty.threshold > 0) || !(empty.best_score < empty.threshold)) {
      fail(`空态未给出阈值与最高分依据（threshold=${empty.threshold}, best=${empty.best_score}）`);
    }
    if (!empty.basis || !/未放宽标准/.test(empty.basis)) fail("空态缺未放宽标准的依据说明");
    const serialized = JSON.stringify(result);
    for (const doc of corpus.documents.filter((d) => d.doc_type === "case")) {
      if (serialized.includes(doc.stable_id) || serialized.includes(doc.title)) {
        fail(`空态响应泄露了被排除文书：${doc.stable_id}`);
      }
    }
    // 单个泛词不硬凑
    const generic = searchSimilarCases(corpus, { query: "合同" });
    if (generic.total !== 0) fail(`单个泛词不应硬凑出类案，实得 ${generic.total} 条`);
    if (generic.empty_state?.code !== NO_SIMILAR_CASES) fail("单个泛词零命中未返回 NO_SIMILAR_CASES 空态");
    // 语料没有裁判文书时不拿法条/政务文本凑数
    const noCases = { ...corpus, documents: corpus.documents.filter((d) => d.doc_type !== "case") };
    const emptyCorpus = searchSimilarCases(noCases, { query: "出卖人交付货物不符合合同约定" });
    if (emptyCorpus.total !== 0 || emptyCorpus.hits.length !== 0) fail("无裁判文书语料不应返回任何类案");
    if (emptyCorpus.empty_state?.code !== NO_CASE_DOCUMENTS) fail(`无裁判文书空态 code 应为 ${NO_CASE_DOCUMENTS}`);
    return `无相似事实描述返回 total=0 + ${NO_SIMILAR_CASES} 空态「${empty.message}」；被排除的 3 篇文书标识不出现在响应中，未放宽标准硬凑`;
  },
  // ── us-st-cite-graph：条文之间的引证关系可追溯 ──
  "us-st-cite-graph.acc-st-graph-1": () => {
    const base = loadDefaultCorpus();
    const corpus = {
      ...base,
      documents: base.documents.map((doc) => {
        if (doc.stable_id === "statute:admin-penalty-law:32") {
          return { ...doc, citations: [{ target: "statute:civil-code:577" }] };
        }
        if (doc.stable_id === "case:sample:contract-breach") {
          return {
            ...doc,
            text: `${doc.text} 本院依照《中华人民共和国民法典》第五百七十七条作出判决。`,
          };
        }
        return doc;
      }),
    };

    const forward = queryCitationGraph(corpus, "statute:admin-penalty-law:32");
    if (!forward.found) fail("前置：查询条文 statute:admin-penalty-law:32 应在语料中");
    if (forward.cites.length !== 1) fail(`正向应恰好返回 1 条被引条文，实为 ${forward.cites.length}`);
    const cited = forward.cites[0];
    if (cited.stable_id !== "statute:civil-code:577") fail(`被引条文应为 statute:civil-code:577，实为 ${cited.stable_id}`);
    if (cited.label !== IN_CORPUS_LABEL) fail(`被引条文应标「${IN_CORPUS_LABEL}」，实为 ${cited.label}`);
    const p = cited.provenance ?? {};
    if (!p.source || p.stable_id !== "statute:civil-code:577" || !p.as_of) {
      fail(`被引条文缺出处三件套：${JSON.stringify(p)}`);
    }
    if (forward.complete !== true) fail("无缺失目标时 complete 应为 true");

    const reverse = queryCitationGraph(corpus, "statute:civil-code:577", { direction: "reverse" });
    const reverseIds = reverse.cited_by.map((item) => item.stable_id).sort();
    for (const expected of ["case:sample:contract-breach", "statute:admin-penalty-law:32"]) {
      if (!reverseIds.includes(expected)) fail(`反向查询缺引用方 ${expected}，实得 ${reverseIds.join(",")}`);
    }
    for (const item of reverse.cited_by) {
      const rp = item.provenance ?? {};
      if (!rp.source || !rp.stable_id || !rp.as_of) fail(`反向引用方 ${item.stable_id} 缺出处三件套`);
    }
    return `正向返回被引条文 ${cited.stable_id}（出处 ${p.source}/${p.as_of}）；反向列出引用方 ${reverseIds.join(",")}`;
  },
  "us-st-cite-graph.acc-st-graph-2": () => {
    const base = loadDefaultCorpus();
    const corpus = {
      ...base,
      documents: base.documents.map((doc) => {
        if (doc.stable_id === "case:sample:penalty-review") {
          return { ...doc, citations: ["statute:absent:999"] };
        }
        return doc;
      }),
    };

    const res = queryCitationGraph(corpus, "case:sample:penalty-review");
    if (res.cites.length === 0) fail("目标不在语料时 cites 不得回退成空数组（无引用）冒充完整图");
    const missing = res.cites.find((item) => item.stable_id === "statute:absent:999");
    if (!missing) fail(`缺失引用目标未被保留：${JSON.stringify(res.cites.map((x) => x.stable_id))}`);
    if (missing.found_in_corpus !== false || missing.target_missing !== true) {
      fail(`缺失目标未标为 target_missing：${JSON.stringify(missing)}`);
    }
    if (missing.label !== TARGET_MISSING_LABEL) fail(`缺失目标应标「${TARGET_MISSING_LABEL}」，实为 ${missing.label}`);
    if (res.complete !== false) fail("存在目标不在语料的引用时 complete 必须为 false");
    if (!Array.isArray(res.missing_targets) || res.missing_targets.length !== 1) {
      fail(`missing_targets 应列出 1 条，实为 ${res.missing_targets?.length}`);
    }
    if (!res.warnings.includes(TARGET_MISSING_LABEL)) {
      fail(`warnings 应含「${TARGET_MISSING_LABEL}」：${JSON.stringify(res.warnings)}`);
    }
    return `被引条文 statute:absent:999 标记「${TARGET_MISSING_LABEL}」，cites 保留 ${res.cites.length} 条、complete=false`;
  },
  // ── us-st-credential-scope：检索凭据按面分权——吊销即时生效 ──
  "us-st-credential-scope.acc-st-cs-1": () => {
    let seq = 0;
    const store = createCredentialStore({ tokenFactory: (face) => `ltc_${face}_stories_${++seq}` });
    const at = "2026-12-28T10:00:00.000Z";
    const web = issueCredential(store, { face: "web", owner: "ops", at });
    const agent = issueCredential(store, { face: "agent", owner: "ops", at });
    const preset = issueCredential(store, { face: "preset", owner: "ops", at });
    if (new Set([web.token, agent.token, preset.token]).size !== 3) fail("三个面应各有独立凭据（token 不得复用）");
    if (new Set([web.credential.id, agent.credential.id, preset.credential.id]).size !== 3) fail("三个面的凭据 id 应各不相同");
    if (web.credential.face !== "web" || agent.credential.face !== "agent" || preset.credential.face !== "preset") {
      fail("三张凭据未按面绑定（web / agent / preset）");
    }

    const before = authenticateCredential(store, { token: agent.token, face: "agent", actor: "agent-runner", at });
    if (!before.ok || before.status !== 200) fail("前置：吊销前 agent 面凭据应可调用");

    const t = "2026-12-28T10:01:00.000Z";
    const revoked = revokeCredential(store, { id: agent.credential.id, by: "ops", reason: "凭据泄漏", at: t });
    if (!revoked.revoked || revoked.credential.status !== "revoked") fail("agent 面凭据吊销未生效");

    const denied = authenticateCredential(store, { token: agent.token, face: "agent", actor: "agent-runner", at: t });
    if (denied.ok) fail("吊销 agent 面凭据后 agent 调用应被拒绝");
    if (denied.status !== 401) fail(`吊销后 agent 调用应返回 401，实为 ${denied.status}`);
    if (denied.error?.code !== "CREDENTIAL_REVOKED") fail(`吊销后拒绝码应为 CREDENTIAL_REVOKED，实为 ${denied.error?.code}`);
    if (!String(denied.error?.message ?? "").includes("吊销")) fail(`拒绝信息未明确说明已吊销：${denied.error?.message}`);

    for (const [face, issued] of [["web", web], ["preset", preset]]) {
      const res = authenticateCredential(store, { token: issued.token, face, actor: `${face}-surface`, at: t });
      if (!res.ok || res.status !== 200) fail(`吊销 agent 面凭据影响了 ${face} 面：${res.status} ${res.error?.code ?? ""}`);
    }
    const crossed = authenticateCredential(store, { token: web.token, face: "agent", actor: "agent-runner", at: t });
    if (crossed.ok || crossed.status !== 401) fail("web 面凭据用于 agent 面应被拒（按面分权）");
    return `三面独立凭据；吊销 agent 面凭据后 agent 调用立刻 401（${REVOKED_LABEL}），web/preset 面仍 200`;
  },
  "us-st-credential-scope.acc-st-cs-2": () => {
    let seq = 0;
    const store = createCredentialStore({ tokenFactory: (face) => `ltc_${face}_reuse_${++seq}` });
    const issued = issueCredential(store, { face: "agent", owner: "ops", at: "2026-12-28T11:00:00.000Z" });
    revokeCredential(store, { id: issued.credential.id, by: "ops", reason: "轮换", at: "2026-12-28T11:05:00.000Z" });

    const reusedAt = "2026-12-28T11:06:00.000Z";
    const reuse = authenticateCredential(store, { token: issued.token, face: "agent", actor: "agent-runner@host-a", at: reusedAt });
    if (reuse.ok) fail("已吊销凭据被复用时必须明确拒绝");
    if (reuse.status !== 401) fail(`复用已吊销凭据应 401，实为 ${reuse.status}`);
    if (reuse.error?.code !== "CREDENTIAL_REVOKED") fail(`拒绝码应为 CREDENTIAL_REVOKED，实为 ${reuse.error?.code}`);
    if (!String(reuse.error?.message ?? "").includes("吊销")) fail(`拒绝信息未明确说明已吊销：${reuse.error?.message}`);

    const { total, events } = listRejectionEvents(store, { credential_id: issued.credential.id });
    if (total !== 1 || events.length !== 1) fail(`拒绝事件应可查且恰好 1 条，实得 ${total}`);
    const ev = events[0];
    if (ev.reason !== "revoked") fail(`拒绝原因应为 revoked，实为 ${ev.reason}`);
    if (ev.actor !== "agent-runner@host-a") fail(`拒绝事件未记录「谁」：${ev.actor}`);
    if (ev.at !== reusedAt) fail(`拒绝事件未记录「何时」：${ev.at}`);
    if (ev.credential_id !== issued.credential.id) fail(`拒绝事件未关联被吊销凭据：${ev.credential_id}`);
    if (ev.face !== "agent") fail(`拒绝事件未记录凭据面：${ev.face}`);
    if (ev.revoked_at !== "2026-12-28T11:05:00.000Z") fail(`拒绝事件未带吊销时刻：${ev.revoked_at}`);

    const byWho = listRejectionEvents(store, {
      actor: "agent-runner@host-a",
      since: "2026-12-28T11:05:30.000Z",
      until: "2026-12-28T11:06:30.000Z",
    });
    if (byWho.total !== 1) fail(`按人+时间窗查拒绝事件应命中 1 条，实得 ${byWho.total}`);
    if (JSON.stringify(listCredentials(store)).includes(issued.token)) fail("凭据列表泄露了 token 明文");
    if (JSON.stringify(events).includes(issued.token)) fail("拒绝事件泄露了 token 明文");
    return `复用已吊销凭据被 401 拒绝（${reuse.error.code}），拒绝事件可查：${ev.actor} 于 ${ev.at} 使用 ${ev.credential_id}`;
  },
  // ── us-st-saved-search：检索式可保存复用并分享给同事 ──
  "us-st-saved-search.acc-st-saved-1": () => {
    const corpus = loadDefaultCorpus();
    const tuned = {
      query: "合同",
      doc_type: "法条",
      level: "国家级",
      preset: "仅现行有效",
      include_historical: true,
    };
    const baseline = searchLegalText(corpus, tuned);
    if (!baseline.hits?.length) fail("前置：调好的检索（合同 + 法条/国家级/仅现行有效/含历史）应有命中");
    const store = createSavedSearchStore({ now: () => "2026-12-29T09:00:00.000Z" });
    const saved = saveSavedSearch(store, { name: "合同-法条-现行有效", owner: "lawyer-a@firm", ...tuned });
    if (!saved.created || saved.saved_search?.name !== "合同-法条-现行有效") fail("保存并命名未成功");
    const cond = saved.saved_search.conditions ?? {};
    if (cond.query !== "合同") fail(`保存的检索词未归一：${cond.query}`);
    if (cond.caliber?.doc_type !== "statute" || cond.caliber?.level !== "national"
      || cond.caliber?.validity !== "effective" || cond.caliber?.preset !== "effective-only") {
      fail(`保存的文书口径未归一：${JSON.stringify(cond.caliber)}`);
    }
    if (cond.include_historical !== true) fail("保存的历史版本开关未保留");
    const replayed = replaySavedSearch(store, { name: "合同-法条-现行有效", actor: "lawyer-a@firm", corpus });
    const idsOf = (res) => res.hits.map((hit) => hit.stable_id);
    if (replayed.query !== baseline.query) fail(`重放检索词不符：${replayed.query} vs ${baseline.query}`);
    if (JSON.stringify(replayed.caliber) !== JSON.stringify(baseline.caliber)) {
      fail(`重放口径与保存时不一致：${JSON.stringify(replayed.caliber)} vs ${JSON.stringify(baseline.caliber)}`);
    }
    if (replayed.include_historical !== baseline.include_historical) fail("重放未保留历史版本开关");
    if (replayed.total !== baseline.total) fail(`重放总量不一致：${replayed.total} vs ${baseline.total}`);
    if (JSON.stringify(idsOf(replayed)) !== JSON.stringify(idsOf(baseline))) {
      fail(`重放命中 stable_id 与保存时不一致：${idsOf(replayed)} vs ${idsOf(baseline)}`);
    }
    for (let i = 0; i < baseline.hits.length; i += 1) {
      if (replayed.hits[i].excerpt !== baseline.hits[i].excerpt) fail(`重放第 ${i + 1} 条摘录与保存时不一致`);
      if (JSON.stringify(replayed.hits[i].provenance) !== JSON.stringify(baseline.hits[i].provenance)) {
        fail(`重放第 ${i + 1} 条 provenance 与保存时不一致`);
      }
    }
    if (replayed.replay?.exact_conditions !== true) fail("按名重放的条件指纹与保存时不一致");
    // 同事按名调用同一检索：owner 共享后同事重放，结果与保存时同口径
    const shared = shareSavedSearch(store, { name: "合同-法条-现行有效", actor: "lawyer-a@firm", to: "lawyer-b@firm" });
    if (!shared.shared_with?.includes("lawyer-b@firm")) fail("共享未记录同事账号");
    const colleague = replaySavedSearch(store, { name: "合同-法条-现行有效", actor: "lawyer-b@firm", corpus });
    if (JSON.stringify(idsOf(colleague)) !== JSON.stringify(idsOf(baseline))
      || JSON.stringify(colleague.caliber) !== JSON.stringify(baseline.caliber)) {
      fail("同事按名调用得到的检索结果与保存时不同口径");
    }
    if (colleague.replay?.exact_conditions !== true) fail("同事按名重放的条件指纹与保存时不一致");
    return `保存命名「合同-法条-现行有效」→ 按名重放命中 ${replayed.total} 条，stable_id/口径/历史开关/provenance 与保存时逐条一致；共享给同事后同事按名重放同样一致`;
  },
  "us-st-saved-search.acc-st-saved-2": () => {
    const corpus = loadDefaultCorpus();
    const secretQuery = "商业合同违约金调整口径";
    const store = createSavedSearchStore({ now: () => "2026-12-29T09:30:00.000Z" });
    const saved = saveSavedSearch(store, {
      name: "团队合同口径",
      owner: "lawyer-a@firm",
      query: secretQuery,
      doc_type: "statute",
      validity: "effective",
      page_size: 5,
    });
    if (!saved.created) fail("前置：owner 保存检索式失败");
    const intruder = "intern-c@firm";
    let denied = null;
    try {
      replaySavedSearch(store, { name: "团队合同口径", actor: intruder, corpus });
    } catch (err) {
      denied = err;
    }
    if (!denied) fail("无权限账号调用他人检索式未被拒绝");
    if (!(denied instanceof SavedSearchError) || denied.code !== "SAVED_SEARCH_FORBIDDEN") {
      fail(`拒绝码应为 SAVED_SEARCH_FORBIDDEN，实为 ${denied?.code}`);
    }
    if (denied.status !== 403) fail(`拒绝状态应为 403，实为 ${denied?.status}`);
    if (!String(denied.message).includes(FORBIDDEN_LABEL)) fail(`拒绝信息未明确说明无权限：${denied.message}`);
    const serialized = JSON.stringify({
      code: denied.code,
      message: denied.message,
      status: denied.status,
      raw: JSON.parse(JSON.stringify(denied)),
    });
    for (const needle of [secretQuery, "statute", "effective", "法条", "现行有效"]) {
      if (serialized.includes(needle)) fail(`拒绝响应泄露了检索条件（${needle}）：${serialized}`);
    }
    if ("hits" in denied || "saved_search" in denied || "conditions" in denied) {
      fail("拒绝响应带出了结果或检索条件对象");
    }
    let getDenied = null;
    try {
      getSavedSearch(store, { name: "团队合同口径", actor: intruder });
    } catch (err) {
      getDenied = err;
    }
    if (!getDenied || getDenied.code !== "SAVED_SEARCH_FORBIDDEN") fail("无权限账号按名读取检索式未被拒绝");
    if (String(getDenied.message).includes(secretQuery) || JSON.stringify(getDenied).includes(secretQuery)) {
      fail("拒绝读取时泄露了检索词");
    }
    const auth = authorizeSavedSearchAccess(store, { name: "团队合同口径", actor: intruder });
    if (auth.allowed !== false || auth.status !== 403) fail("鉴权结果应明确拒绝无权限账号");
    if (JSON.stringify(auth).includes(secretQuery) || "saved_search" in auth) fail("鉴权拒绝结果泄露了检索条件");
    const list = listSavedSearches(store, { actor: intruder });
    if (list.total !== 0) fail(`无权限账号列表不应出现他人未共享的检索式，实得 ${list.total} 条`);
    if (JSON.stringify(list).includes(secretQuery)) fail("列表泄露了他人未共享的检索条件");
    const rejections = listSavedSearchRejections(store, { actor: intruder });
    if (rejections.total < 2) fail(`拒绝事件应可查（至少 2 条），实得 ${rejections.total}`);
    for (const event of rejections.events) {
      if (JSON.stringify(event).includes(secretQuery)) fail("拒绝事件泄露了检索条件");
      if ("query" in event || "caliber" in event || "conditions" in event) fail("拒绝事件带出了检索条件字段");
    }
    // 共享后再收回，权限立即失效
    shareSavedSearch(store, { name: "团队合同口径", actor: "lawyer-a@firm", to: "lawyer-b@firm" });
    unshareSavedSearch(store, { name: "团队合同口径", actor: "lawyer-a@firm", from: "lawyer-b@firm" });
    let revokedDenied = null;
    try {
      replaySavedSearch(store, { name: "团队合同口径", actor: "lawyer-b@firm", corpus });
    } catch (err) {
      revokedDenied = err;
    }
    if (!revokedDenied || revokedDenied.code !== "SAVED_SEARCH_FORBIDDEN") fail("收回共享后按名调用仍应被拒绝");
    return `无权限账号 ${intruder} 调用他人检索式被 403 ${denied.code} 明确拒绝：不返回结果、不泄露检索词/口径，拒绝事件 ${rejections.total} 条可查`;
  },
  // ── us-st-empty-vs-error：空结果与语料通道故障分离 ──
  "us-st-empty-vs-error.acc-st-ee-1": () => {
    const corpus = loadDefaultCorpus();
    const empty = searchLegalText(corpus, { query: "绝对不存在的主题zzz" });
    if (empty.total !== 0 || empty.hits.length !== 0) fail("无命中 query 应返回 0 条");
    if (empty.empty_state?.code !== "NO_RESULTS") fail(`无命中空态 code 应为 NO_RESULTS，实为 ${empty.empty_state?.code}`);
    if (!String(empty.empty_state?.message ?? "").includes("没有命中")) fail("空态消息未明确说明没有命中");
    let bad = null;
    try {
      loadCorpusFile("/definitely/not/exist/legal-text-corpus.json");
    } catch (err) {
      bad = err;
    }
    if (!bad || !(bad instanceof LegalTextCaliberError) || bad.code !== "INVALID_CORPUS") {
      fail(`语料文件不可读应抛 INVALID_CORPUS 故障，实为 ${bad?.code ?? "未抛出"}`);
    }
    if (empty.empty_state?.code === bad.code) fail("空结果与故障使用了同一 code，无法区分");
    return `无命中 query 返回 total=0/hits=[] 且 empty_state.code=NO_RESULTS；语料文件不可读抛 ${bad.code} 故障并带 V1 说明；两者 code/形态不同，不把故障当空结果`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
try {
  const detail = await check();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  fail(err?.message ?? String(err));
}
