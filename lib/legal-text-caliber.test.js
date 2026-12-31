// 法律文本按文书口径检索（product-blueprints/legal-text.yaml us-lt-caliber-retrieval）。
// 覆盖两条验收场景：
//   A1 多文书类型语料 + 「仅现行有效」口径过滤 → 只含现行有效，每条显式带口径维度；
//   A2 口径过滤后零命中 → 空态说明该口径下无结果，不混入放宽口径的结果。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_PAGE_SIZE,
  DOC_TYPES,
  LEVELS,
  MAX_PAGE_SIZE,
  VALIDITIES,
  LegalTextCaliberError,
  caliberVocabularies,
  loadCorpusFile,
  loadDefaultCorpus,
  normalizeCaliber,
  normalizePagination,
  searchLegalText,
  validateCorpus,
} from "./legal-text-caliber.js";
import { BOUNDARY, DISCLAIMER } from "./legal-text-boundary.js";

const corpus = () => loadDefaultCorpus();

test("语料含法条/判例/政务文本多种文书类型", () => {
  const types = new Set(corpus().documents.map((d) => d.doc_type));
  for (const expected of ["statute", "case", "govdoc"]) {
    assert.ok(types.has(expected), `内置语料应含 ${expected}，实有 ${[...types].join(",")}`);
  }
});

test("A1：跨类型查询按「仅现行有效」过滤，只含现行有效且每条显式携带口径维度", () => {
  const cross = searchLegalText(corpus(), { query: "合同" });
  const crossTypes = new Set(cross.hits.map((h) => h.caliber.doc_type));
  assert.ok(cross.total >= 3, "无口径过滤时「合同」应跨多个文书类型命中");
  assert.equal(crossTypes.size, 3, `未过滤查询应跨法条/判例/政务文本三类，实有 ${[...crossTypes].join(",")}`);

  const filtered = searchLegalText(corpus(), { query: "合同", preset: "effective-only" });
  assert.ok(filtered.total > 0, "按仅现行有效过滤后仍应有有效文书命中");
  assert.equal(filtered.caliber.validity, "effective");
  assert.equal(filtered.caliber.validity_label, "现行有效");
  assert.equal(filtered.empty_state, null);
  for (const hit of filtered.hits) {
    assert.equal(hit.caliber.validity, "effective", `${hit.stable_id} 时效不是现行有效`);
    assert.equal(hit.caliber.validity_label, "现行有效");
    assert.ok(Object.keys(DOC_TYPES).includes(hit.caliber.doc_type), "命中必须带合法文书类型");
    assert.ok(hit.caliber.doc_type_label, "命中必须带文书类型中文标签");
    assert.ok(Object.keys(LEVELS).includes(hit.caliber.level), "命中必须带合法层级");
    assert.ok(hit.caliber.level_label, "命中必须带层级中文标签");
    assert.ok(hit.provenance?.source && hit.provenance?.stable_id && hit.provenance?.as_of, "命中必须带 provenance 三件套");
  }
  const filteredTypes = new Set(filtered.hits.map((h) => h.caliber.doc_type));
  assert.deepEqual([...filteredTypes].sort(), ["case", "govdoc", "statute"], "现行有效口径下仍跨三类命中");
  assert.ok(!filtered.hits.some((h) => h.stable_id === "statute:contract-law:107"), "已废止的合同法条文不得混入");
});

test("A2：口径过滤后零命中返回空态并说明该口径下无结果，不混入放宽口径结果", () => {
  // 「第一百零七条」只在已废止的合同法条里命中：放宽口径有结果，按仅现行有效过滤后为零。
  const result = searchLegalText(corpus(), { query: "第一百零七条", preset: "effective-only" });
  assert.equal(result.total, 0);
  assert.deepEqual(result.hits, []);
  assert.ok(result.excluded_by_caliber >= 1, "应有被口径挡掉的命中计数");
  assert.ok(result.empty_state, "零命中必须返回空态");
  assert.equal(result.empty_state.code, "NO_RESULTS_UNDER_CALIBER");
  assert.match(result.empty_state.message, /当前口径下无结果/);
  assert.match(result.empty_state.message, /现行有效/);
  assert.deepEqual(result.empty_state.caliber, {
    doc_type: null,
    doc_type_label: null,
    level: null,
    level_label: null,
    validity: "effective",
    validity_label: "现行有效",
    preset: "effective-only",
    preset_label: "仅现行有效",
  });
  // 放宽口径的结果不得混入：结果里除计数外不出现被过滤文书的任何正文/标识。
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("statute:contract-law:107"), "放宽口径命中的文书标识不得出现在结果里");
  assert.ok(!serialized.includes("中华人民共和国合同法"), "放宽口径命中的文书标题不得出现在结果里");

  // 无口径过滤时同一查询确实有命中——对照证明「零命中」来自口径过滤而不是查询本身无解。
  const relaxed = searchLegalText(corpus(), { query: "第一百零七条" });
  assert.equal(relaxed.total, 1);
  assert.equal(relaxed.hits[0].caliber.validity, "repealed");
});

test("文书类型与层级过滤可叠加收窄，且逐条带口径字段", () => {
  const byType = searchLegalText(corpus(), { query: "罚款", doc_type: "case" });
  assert.ok(byType.total >= 1);
  assert.ok(byType.hits.every((h) => h.caliber.doc_type === "case" && h.caliber.doc_type_label === "判例"));

  const byLevel = searchLegalText(corpus(), { query: "罚款", doc_type: "govdoc", level: "provincial" });
  assert.equal(byLevel.total, 1);
  assert.equal(byLevel.hits[0].stable_id, "govdoc:sample:penalty-discretion");
  assert.equal(byLevel.hits[0].caliber.level, "provincial");
  assert.equal(byLevel.hits[0].caliber.level_label, "省级");
});

test("口径取值非法或预设冲突时报 INVALID_FILTER，不静默忽略", () => {
  assert.throws(
    () => normalizeCaliber({ doc_type: "bogus" }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_FILTER" && err.field === "doc_type",
  );
  assert.throws(
    () => normalizeCaliber({ validity: "永远有效" }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_FILTER" && err.field === "validity",
  );
  assert.throws(
    () => normalizeCaliber({ preset: "effective-only", validity: "repealed" }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_FILTER",
  );
  assert.throws(
    () => searchLegalText(corpus(), { query: "合同", level: "galaxy" }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_FILTER",
  );
});

test("中文口径别名与预设名可作过滤输入；无口径无查询返回全量", () => {
  const zh = searchLegalText(corpus(), { query: "合同", validity: "现行有效", doc_type: "法条" });
  assert.ok(zh.total >= 1);
  assert.ok(zh.hits.every((h) => h.caliber.doc_type === "statute" && h.caliber.validity === "effective"));

  const presetZh = searchLegalText(corpus(), { query: "合同", preset: "仅现行有效" });
  assert.equal(presetZh.caliber.validity, "effective");

  const all = searchLegalText(corpus(), {});
  assert.equal(all.total, corpus().documents.length);
  assert.equal(all.empty_state, null);
});

test("语料校验：缺字段或口径非法报 INVALID_CORPUS；文件读取可用", () => {
  assert.throws(
    () => validateCorpus({ documents: [{ stable_id: "x", title: "t", text: "x", doc_type: "nope", level: "national", validity: "effective", source: "s", as_of: "2026-01-01" }] }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_CORPUS",
  );
  assert.throws(
    () => validateCorpus({ documents: [{ stable_id: "x", title: "t", text: "x", doc_type: "statute", level: "national", validity: "effective", source: "s" }] }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_CORPUS",
  );
  assert.throws(
    () => validateCorpus({
      documents: [
        { stable_id: "dup:1", title: "t1", text: "x", doc_type: "statute", level: "national", validity: "effective", source: "s", as_of: "2026-01-01" },
        { stable_id: "dup:1", title: "t2", text: "y", doc_type: "case", level: "national", validity: "effective", source: "s", as_of: "2026-01-01" },
      ],
    }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_CORPUS" && /重复 stable_id/.test(err.message),
  );

  const tmp = path.join(os.tmpdir(), `legal-text-corpus-${process.pid}.json`);
  fs.writeFileSync(tmp, JSON.stringify({
    name: "tmp-corpus",
    as_of: "2026-12-27",
    documents: [{
      stable_id: "s:1",
      title: "合同样例",
      text: "合同违约",
      doc_type: "statute",
      level: "national",
      validity: "effective",
      source: "tmp",
      as_of: "2026-12-27",
    }],
  }));
  try {
    const loaded = loadCorpusFile(tmp);
    assert.equal(loaded.name, "tmp-corpus");
    const r = searchLegalText(loaded, { query: "合同", preset: "effective-only" });
    assert.equal(r.total, 1);
    assert.equal(r.corpus.name, "tmp-corpus");
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  assert.equal(loadCorpusFile(null), null);
});

test("支持与结果同构的嵌套 caliber 入参；顶层口径字段优先于嵌套", () => {
  const nested = searchLegalText(corpus(), {
    query: "合同",
    caliber: { doc_type: "判例", validity: "现行有效" },
  });
  assert.equal(nested.total, 1);
  assert.equal(nested.hits[0].stable_id, "case:sample:contract-breach");
  assert.equal(nested.hits[0].caliber.doc_type_label, "判例");
  assert.equal(nested.hits[0].caliber.validity_label, "现行有效");

  const precedence = searchLegalText(corpus(), {
    query: "合同",
    caliber: { validity: "repealed" },
    validity: "effective",
  });
  assert.ok(precedence.total > 0);
  assert.ok(precedence.hits.every((h) => h.caliber.validity === "effective"));
});

test("长文摘要把命中词纳入截取窗口，不命中时回退开头", () => {
  const longCorpus = validateCorpus({
    name: "long-text",
    documents: [
      {
        stable_id: "statute:long:1",
        title: "长文样例",
        text: `${"前缀填充".repeat(80)}目标条款违约责任${"后缀填充".repeat(80)}`,
        doc_type: "statute",
        level: "national",
        validity: "effective",
        source: "tmp",
        as_of: "2026-12-27",
      },
      {
        stable_id: "statute:long:2",
        title: "无命中长文",
        text: "其余内容".repeat(100),
        doc_type: "statute",
        level: "national",
        validity: "effective",
        source: "tmp",
        as_of: "2026-12-27",
      },
    ],
  });
  const matched = searchLegalText(longCorpus, { query: "目标条款" });
  assert.equal(matched.total, 1);
  assert.ok(matched.hits[0].excerpt.includes("目标条款"), "命中词应留在摘要窗口内");
  assert.ok(matched.hits[0].excerpt.startsWith("…") && matched.hits[0].excerpt.endsWith("…"));

  const fallback = searchLegalText(longCorpus, { query: "其余内容", doc_type: "statute" });
  assert.ok(fallback.total >= 1);
  assert.ok(fallback.hits.every((h) => h.excerpt.length <= 202));
});

test("口径词表可供 FilterBar 使用（三口径 + 仅现行有效预设）", () => {
  const vocab = caliberVocabularies();
  assert.deepEqual(vocab.doc_types.map((x) => x.code), Object.keys(DOC_TYPES));
  assert.deepEqual(vocab.levels.map((x) => x.code), Object.keys(LEVELS));
  assert.deepEqual(vocab.validities.map((x) => x.code), Object.keys(VALIDITIES));
  const preset = vocab.presets.find((p) => p.id === "effective-only");
  assert.ok(preset);
  assert.equal(preset.label, "仅现行有效");
  assert.deepEqual(preset.caliber, { validity: "effective" });
  assert.ok(vocab.validities.some((x) => x.code === "unknown" && x.label === "效力未知"));
});

function versionedCorpus() {
  return validateCorpus({
    name: "versioned-sample",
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
        source: "tmp",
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
        source: "tmp",
        as_of: "2026-12-28",
      },
    ],
  });
}

test("us-st-time-validity acc-1：多历史版本按仅现行有效只回现行版本，include_historical 取回并标注生效区间", () => {
  const data = versionedCorpus();
  const current = searchLegalText(data, { query: "合同", preset: "effective-only" });
  assert.equal(current.total, 1);
  assert.equal(current.include_historical, false);
  assert.equal(current.hits[0].stable_id, "statute:demo:1:v2021");
  assert.equal(current.hits[0].validity_status, "effective");
  assert.equal(current.hits[0].validity_label, "现行有效");
  assert.equal(current.hits[0].validity_known, true);
  assert.equal(current.hits[0].is_current, true);
  assert.equal(current.hits[0].is_historical, false);
  assert.equal(current.hits[0].version_status, "current");
  assert.equal(current.hits[0].caliber.validity, "effective");
  assert.equal(current.hits[0].caliber.validity_label, "现行有效");

  // 默认无口径过滤也不把同组被替代的历史版本混入现行结果。
  const relaxed = searchLegalText(data, { query: "合同" });
  assert.equal(relaxed.total, 1);
  assert.equal(relaxed.hits[0].stable_id, "statute:demo:1:v2021");

  const history = searchLegalText(data, { query: "合同", include_historical: true });
  assert.equal(history.total, 2);
  assert.equal(history.include_historical, true);
  const old = history.hits.find((h) => h.stable_id === "statute:demo:1:v1999");
  const next = history.hits.find((h) => h.stable_id === "statute:demo:1:v2021");
  assert.ok(old && next);
  assert.equal(old.is_historical, true);
  assert.equal(old.historical, true);
  assert.equal(old.is_current, false);
  assert.equal(old.version_status, "historical");
  assert.equal(old.validity_status, "repealed");
  assert.equal(old.effective_from, "1999-10-01");
  assert.equal(old.effective_to, "2021-01-01");
  assert.equal(old.effective_interval.label, "1999-10-01 至 2021-01-01");
  assert.equal(old.version.effective_from, "1999-10-01");
  assert.equal(old.version.effective_to, "2021-01-01");
  assert.equal(old.version.group, "statute:demo:1");
  assert.equal(next.is_current, true);
  assert.equal(next.effective_from, "2021-01-01");
  assert.equal(next.effective_to, null);
  assert.equal(next.effective_interval.label, "2021-01-01 起");

  // 显式带上「仅现行有效」+ include_historical 也能取回历史版本。
  const withPreset = searchLegalText(data, {
    query: "合同",
    preset: "effective-only",
    include_historical: true,
  });
  assert.equal(withPreset.total, 2);
  assert.ok(withPreset.hits.some((h) => h.stable_id === "statute:demo:1:v1999" && h.is_historical));
  assert.ok(withPreset.hits.some((h) => h.stable_id === "statute:demo:1:v2021" && h.is_current));

  assert.throws(
    () => searchLegalText(data, { query: "合同", include_historical: "maybe" }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_FILTER" && err.field === "include_historical",
  );
});

test("us-st-time-validity：同组多条标 effective 时取生效起始日最新者，过期区间不当作现行有效", () => {
  const data = validateCorpus({
    name: "same-group-effective",
    as_of: "2026-12-28",
    documents: [
      {
        stable_id: "statute:dup:old",
        title: "同组旧版",
        doc_type: "statute",
        level: "national",
        validity: "effective",
        version_group: "statute:dup",
        effective_from: "2010-01-01",
        effective_to: "2020-12-31",
        text: "合同旧版条文",
        source: "tmp",
        as_of: "2026-12-28",
      },
      {
        stable_id: "statute:dup:new",
        title: "同组新版",
        doc_type: "statute",
        level: "national",
        validity: "effective",
        version_group: "statute:dup",
        effective_from: "2021-01-01",
        text: "合同新版条文",
        source: "tmp",
        as_of: "2026-12-28",
      },
    ],
  });
  const current = searchLegalText(data, { query: "合同", preset: "effective-only" });
  assert.equal(current.total, 1);
  assert.equal(current.hits[0].stable_id, "statute:dup:new");
  const history = searchLegalText(data, { query: "合同", preset: "effective-only", include_historical: true });
  assert.equal(history.total, 2);
  const old = history.hits.find((h) => h.stable_id === "statute:dup:old");
  assert.equal(old.is_current, false);
  assert.equal(old.is_historical, true);
});

test("us-st-time-validity acc-2：语料未标注效力状态的条目标为效力未知，不默认当作现行有效", () => {
  const data = validateCorpus({
    name: "unknown-validity",
    as_of: "2026-12-28",
    documents: [
      {
        stable_id: "statute:unknown:1",
        title: "未标注效力的法条",
        doc_type: "statute",
        level: "national",
        // 故意缺 validity
        text: "合同争议未标注效力状态。",
        source: "tmp",
        as_of: "2026-12-28",
      },
      {
        stable_id: "statute:unknown:blank",
        title: "效力状态留空白的法条",
        doc_type: "statute",
        level: "national",
        validity: "   ",
        text: "合同争议效力状态空白。",
        source: "tmp",
        as_of: "2026-12-28",
      },
      {
        stable_id: "statute:known:2",
        title: "现行有效法条",
        doc_type: "statute",
        level: "national",
        validity: "effective",
        text: "合同应当按约履行。",
        source: "tmp",
        as_of: "2026-12-28",
      },
    ],
  });
  assert.equal(data.documents[0].validity, "unknown");
  assert.equal(data.documents[1].validity, "unknown");

  const all = searchLegalText(data, { query: "合同" });
  const unknownHit = all.hits.find((h) => h.stable_id === "statute:unknown:1");
  assert.ok(unknownHit, "未标注效力的条目不因缺 validity 被丢弃");
  assert.equal(unknownHit.validity_status, "unknown");
  assert.equal(unknownHit.validity_label, "效力未知");
  assert.equal(unknownHit.validity_known, false);
  assert.equal(unknownHit.caliber.validity, "unknown");
  assert.equal(unknownHit.caliber.validity_label, "效力未知");
  assert.equal(unknownHit.is_current, false);
  assert.equal(unknownHit.version_status, "unknown");

  const currentOnly = searchLegalText(data, { query: "合同", preset: "effective-only" });
  assert.equal(currentOnly.total, 1);
  assert.equal(currentOnly.hits[0].stable_id, "statute:known:2");
  assert.ok(!currentOnly.hits.some((h) => h.validity_status === "unknown"));
  assert.ok(currentOnly.excluded_by_caliber >= 2);

  const onlyUnknown = searchLegalText(data, { query: "合同", validity: "效力未知" });
  assert.equal(onlyUnknown.total, 2);
  assert.ok(onlyUnknown.hits.every((h) => h.validity_status === "unknown" && h.validity_label === "效力未知"));

  assert.throws(
    () => validateCorpus({
      name: "bad-validity",
      documents: [{
        stable_id: "statute:bad:1",
        title: "非法效力",
        doc_type: "statute",
        level: "national",
        validity: "永远有效",
        text: "合同",
        source: "tmp",
        as_of: "2026-12-28",
      }],
    }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_CORPUS",
  );
});

test("语料校验：生效区间日期非法或区间颠倒报 INVALID_CORPUS；别名日期与版本组可归一化", () => {
  const makeDoc = (extra) => ({
    stable_id: "statute:date:1",
    title: "日期样例",
    doc_type: "statute",
    level: "national",
    validity: "effective",
    text: "合同",
    source: "tmp",
    as_of: "2026-12-28",
    ...extra,
  });
  assert.throws(
    () => validateCorpus({ documents: [makeDoc({ effective_from: "2021/01/01" })] }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_CORPUS",
  );
  assert.throws(
    () => validateCorpus({ documents: [makeDoc({ effective_from: "2022-01-01", effective_to: "2021-01-01" })] }),
    (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_CORPUS",
  );
  const aliased = validateCorpus({
    name: "alias-dates",
    as_of: "2026-12-28",
    documents: [makeDoc({
      stable_id: "statute:date:alias@v1",
      valid_from: "2020-01-01",
      valid_to: "2020-12-31",
    })],
  });
  assert.equal(aliased.documents[0].effective_from, "2020-01-01");
  assert.equal(aliased.documents[0].effective_to, "2020-12-31");
  assert.equal(aliased.documents[0].version_group, "statute:date:alias");
});

// ── us-st-large-result-paging：大结果集分页可翻，总量可见 ─────────────────────

function pagingCorpus(count = 12) {
  return validateCorpus({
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
  });
}

test("us-st-large-result-paging A1：逐页取回，每页条目数稳定于上限、total 不变、页间 stable_id 不重复", () => {
  const data = pagingCorpus(12);
  const pageSize = 4;
  const pages = [1, 2, 3].map((page) => searchLegalText(data, { query: "合同", page, page_size: pageSize }));
  const totals = new Set(pages.map((res) => res.total));
  assert.deepEqual([...totals], [12], "总量字段应跨页不变");
  for (const [i, res] of pages.entries()) {
    const page = i + 1;
    assert.equal(res.page, page);
    assert.equal(res.page_size, pageSize);
    assert.equal(res.total_pages, 3);
    assert.equal(res.hits.length, pageSize, `第 ${page} 页条目数应稳定于上限 ${pageSize}`);
    assert.equal(res.conclusions.length, pageSize);
    assert.equal(res.has_more, page < 3);
    assert.equal(res.empty_state, null);
  }
  const ids = pages.flatMap((res) => res.hits.map((h) => h.stable_id));
  assert.equal(ids.length, 12);
  assert.equal(new Set(ids).size, 12, "页间不得出现重复 stable_id");
  assert.deepEqual([...ids].sort(), data.documents.map((doc) => doc.stable_id).sort(), "逐页取回应覆盖全部命中");
});

test("us-st-large-result-paging A2：请求超出末页的页码返回空页、不报错、不改总量", () => {
  const data = pagingCorpus(12);
  const first = searchLegalText(data, { query: "合同", page: 1, page_size: 4 });
  const beyond = searchLegalText(data, { query: "合同", page: 99, page_size: 4 });
  assert.deepEqual(beyond.hits, []);
  assert.deepEqual(beyond.conclusions, []);
  assert.equal(beyond.total, first.total);
  assert.equal(beyond.total, 12);
  assert.equal(beyond.page, 99);
  assert.equal(beyond.page_size, 4);
  assert.equal(beyond.total_pages, 3);
  assert.equal(beyond.has_more, false);
  assert.equal(beyond.empty_state, null, "超出末页不是口径零命中空态");
});

test("分页参数：默认上限/硬上限封顶，别名可用，非法取值报 INVALID_PAGINATION", () => {
  assert.deepEqual(normalizePagination({}), {
    page: 1,
    page_size: DEFAULT_PAGE_SIZE,
    requested_page_size: DEFAULT_PAGE_SIZE,
    capped: false,
  });
  const capped = normalizePagination({ page: "2", limit: String(MAX_PAGE_SIZE + 50) });
  assert.equal(capped.page, 2);
  assert.equal(capped.page_size, MAX_PAGE_SIZE);
  assert.equal(capped.requested_page_size, MAX_PAGE_SIZE + 50);
  assert.equal(capped.capped, true);

  const data = pagingCorpus(12);
  const res = searchLegalText(data, { query: "合同", pageSize: 500 });
  assert.equal(res.page_size, MAX_PAGE_SIZE);
  assert.equal(res.hits.length, 12, "命中数不足硬上限时仍返回全部命中");
  assert.equal(res.total_pages, 1);
  assert.equal(res.has_more, false);

  const defaults = searchLegalText(data, { query: "合同" });
  assert.equal(defaults.page, 1);
  assert.equal(defaults.page_size, DEFAULT_PAGE_SIZE);
  assert.equal(defaults.hits.length, 12);

  for (const bad of [{ page: 0 }, { page: -1 }, { page: "abc" }, { page: 1.5 }, { page_size: 0 }, { page_size: "x" }]) {
    assert.throws(
      () => searchLegalText(data, { query: "合同", ...bad }),
      (err) => err instanceof LegalTextCaliberError && err.code === "INVALID_PAGINATION",
    );
  }
});

test("us-st-not-legal-advice A1：任一次检索返回的结果信封带可机读边界声明（命中/零命中/超末页均不丢）", () => {
  const results = [
    searchLegalText(corpus(), { query: "合同", preset: "effective-only" }),
    searchLegalText(corpus(), { query: "第一百零七条", preset: "effective-only" }),
    searchLegalText(corpus(), { query: "合同", page: 99, page_size: 4 }),
    searchLegalText(corpus(), { query: "不存在的检索词xyz" }),
  ];
  for (const res of results) {
    assert.equal(res.disclaimer, DISCLAIMER);
    assert.deepEqual(res.boundary, BOUNDARY);
    assert.equal(res.boundary.not_legal_advice, true);
    assert.equal(res.boundary.requires_human_review, true);
    assert.match(res.boundary.disclaimer, /不是法律意见/);
    assert.match(res.boundary.disclaimer, /人工复核/);
    // 机器可读：信封 JSON 序列化后两个布尔字段与声明全文逐字段可读
    const parsed = JSON.parse(JSON.stringify(res));
    assert.equal(parsed.disclaimer, DISCLAIMER);
    assert.equal(parsed.boundary.not_legal_advice, true);
    assert.equal(parsed.boundary.requires_human_review, true);
    assert.equal(parsed.boundary.disclaimer, DISCLAIMER);
  }
});