// 检索结果整批导出为引证清单（product-blueprints/serious-text.yaml us-st-citation-export）。
// 覆盖两条验收场景：
//   acc-st-export-1 多条带出处的检索结果 → 逐条含「出处 + 原文摘录 + 检索口径」，条数与命中数一致；
//   acc-st-export-2 某条出处不可达 → 该条明示「出处不可达」并保留在清单内，不静默剔除。
import test from "node:test";
import assert from "node:assert/strict";

import { loadDefaultCorpus, searchLegalText } from "./legal-text-caliber.js";
import {
  CitationExportError,
  DISCLAIMER,
  REACHABLE_LABEL,
  SCHEMA,
  UNREACHABLE_LABEL,
  defaultCheckSource,
  exportCitationList,
  renderCitationList,
} from "./legal-text-citation-export.js";

const search = (params = { query: "合同", preset: "effective-only" }) =>
  searchLegalText(loadDefaultCorpus(), params);

test("acc-st-export-1：结果集整批导出，逐条含出处+原文摘录+检索口径，条数与命中数一致", async () => {
  const result = search();
  assert.ok(result.hits.length >= 3, "前置：一次检索应返回多条带出处的命中");
  assert.equal(result.total, result.hits.length);

  const exported = await exportCitationList(result);
  assert.equal(exported.schema, SCHEMA);
  assert.equal(exported.total, result.total, "清单条数应与检索命中数一致");
  assert.equal(exported.hit_total, result.total);
  assert.equal(exported.complete, true);
  assert.equal(exported.items.length, result.hits.length, "不得静默丢条");
  assert.deepEqual(
    exported.items.map((item) => item.stable_id),
    result.hits.map((hit) => hit.stable_id),
    "条目顺序与 stable_id 应与命中逐一对应",
  );
  assert.equal(exported.unreachable_count, 0);
  assert.equal(exported.disclaimer, DISCLAIMER);
  assert.deepEqual(exported.boundary, {
    not_legal_advice: true,
    requires_human_review: true,
    disclaimer: DISCLAIMER,
  });

  for (const [i, item] of exported.items.entries()) {
    const hit = result.hits[i];
    // 出处
    assert.deepEqual(item.provenance, hit.provenance);
    assert.ok(item.provenance.source && item.provenance.stable_id && item.provenance.as_of);
    // 原文摘录
    assert.equal(item.excerpt, hit.excerpt);
    assert.ok(item.excerpt.length > 0);
    // 检索口径（查询 + 维度 + 可读描述）
    assert.equal(item.search_caliber.query, "合同");
    assert.equal(item.search_caliber.validity, "effective");
    assert.equal(item.search_caliber.validity_label, "现行有效");
    assert.match(item.search_caliber.description, /查询「合同」/);
    assert.match(item.search_caliber.description, /时效：现行有效/);
    assert.match(item.search_caliber.description, /预设：仅现行有效/);
    // 可达状态
    assert.equal(item.source_status.reachable, true);
    assert.equal(item.source_status.status, "reachable");
    assert.equal(item.source_status.label, REACHABLE_LABEL);
    assert.deepEqual(item.warnings, []);
  }

  const markdown = renderCitationList(exported);
  for (const hit of result.hits) {
    assert.ok(markdown.includes(hit.stable_id), `Markdown 清单缺条目 ${hit.stable_id}`);
    assert.ok(markdown.includes(hit.provenance.source), "Markdown 清单缺出处 source");
    assert.ok(markdown.includes(hit.excerpt), "Markdown 清单缺原文摘录");
  }
  assert.ok(markdown.includes("检索口径："), "Markdown 清单缺检索口径");
  assert.ok(markdown.includes("原文摘录："), "Markdown 清单缺原文摘录标签");
  assert.ok(markdown.includes("出处："), "Markdown 清单缺出处标签");
  assert.ok(markdown.includes(DISCLAIMER), "边界声明应随导出产物同行");
  assert.ok(markdown.includes(`共 ${result.total} 条`));
});

test("acc-st-export-2：某条出处不可达时明示「出处不可达」并保留在清单内，不冒充完整", async () => {
  const result = search();
  assert.ok(result.hits.length >= 2);
  const brokenId = result.hits[1].stable_id;

  const exported = await exportCitationList(result, {
    checkSource: (hit) => (hit.stable_id === brokenId
      ? { reachable: false, reason: "源站 503" }
      : { reachable: true }),
  });

  assert.equal(exported.items.length, result.hits.length, "不可达条目不得被剔除");
  assert.equal(exported.total, result.total);
  assert.equal(exported.complete, true);
  assert.equal(exported.unreachable_count, 1);
  assert.deepEqual(exported.counts, {
    total: result.hits.length,
    reachable: result.hits.length - 1,
    unreachable: 1,
  });

  const broken = exported.items.find((item) => item.stable_id === brokenId);
  assert.ok(broken, "不可达条目必须保留在清单内");
  assert.equal(broken.source_status.reachable, false);
  assert.equal(broken.source_status.status, "unreachable");
  assert.ok(broken.source_status.label.includes(UNREACHABLE_LABEL), "条目状态应明示出处不可达");
  assert.ok(broken.source_status.label.includes("源站 503"), "应带不可达原因");
  assert.deepEqual(broken.warnings, [UNREACHABLE_LABEL]);
  // 该条仍保留出处/原文摘录/检索口径
  assert.deepEqual(broken.provenance, result.hits[1].provenance);
  assert.equal(broken.excerpt, result.hits[1].excerpt);
  assert.ok(broken.search_caliber.description);

  const others = exported.items.filter((item) => item.stable_id !== brokenId);
  assert.ok(others.every((item) => item.source_status.reachable === true));

  const markdown = renderCitationList(exported);
  assert.ok(markdown.includes(UNREACHABLE_LABEL), "导出产物应明示「出处不可达」");
  assert.ok(markdown.includes(brokenId), "不可达条目仍在导出产物的清单内");
  assert.ok(markdown.includes(`共 ${result.hits.length} 条`));
  assert.ok(markdown.includes(`${UNREACHABLE_LABEL} 1 条`));
});

test("可达性校验抛错时条目按不可达保留，不静默剔除", async () => {
  const result = search();
  const brokenId = result.hits[0].stable_id;
  const exported = await exportCitationList(result, {
    checkSource: (hit) => {
      if (hit.stable_id === brokenId) throw new Error("timeout");
      return true;
    },
  });
  assert.equal(exported.items.length, result.hits.length);
  const broken = exported.items.find((item) => item.stable_id === brokenId);
  assert.equal(broken.source_status.reachable, false);
  assert.ok(broken.source_status.label.includes(UNREACHABLE_LABEL));
  assert.match(broken.source_status.label, /timeout/);
});

test("结果集声明 total 与实传 hits 数不一致时拒绝导出（不静默丢条）", async () => {
  const result = search();
  assert.ok(result.hits.length >= 2);
  const truncated = { ...result, hits: result.hits.slice(0, 1) };
  await assert.rejects(
    () => exportCitationList(truncated),
    (err) => err instanceof CitationExportError
      && err.code === "INCOMPLETE_RESULT_SET"
      && err.declared_total === result.hits.length
      && err.actual === 1,
  );
});

test("缺 provenance 字段的条目按「出处不可达」保留，不被丢掉", async () => {
  const exported = await exportCitationList({
    query: "测试",
    caliber: { doc_type: "statute", validity: "effective" },
    total: 2,
    hits: [
      {
        stable_id: "ok:1",
        title: "完整条目",
        excerpt: "原文一",
        provenance: { source: "s", stable_id: "ok:1", as_of: "2026-12-27" },
      },
      {
        stable_id: "bad:2",
        title: "缺出处条目",
        excerpt: "原文二",
        provenance: { source: "s", stable_id: "bad:2" },
      },
    ],
  });
  assert.equal(exported.items.length, 2);
  assert.equal(exported.unreachable_count, 1);
  const bad = exported.items[1];
  assert.equal(bad.source_status.reachable, false);
  assert.ok(bad.source_status.label.includes(UNREACHABLE_LABEL));
  assert.match(bad.source_status.label, /as_of/);
  assert.equal(bad.excerpt, "原文二");
});

test("支持命中数组与 results/count 形态；空结果集导出 0 条", async () => {
  const hits = [
    {
      stable_id: "x:1",
      title: "命中一",
      excerpt: "摘录一",
      provenance: { source: "src", stable_id: "x:1", as_of: "2026-12-27" },
    },
  ];
  const fromArray = await exportCitationList(hits, {
    query: "数组输入",
    caliber: { level: "national", doc_type_label: "法条" },
  });
  assert.equal(fromArray.total, 1);
  assert.equal(fromArray.items[0].search_caliber.query, "数组输入");
  assert.equal(fromArray.items[0].search_caliber.level_label, "国家级");

  const fromResults = await exportCitationList({ results: hits, count: 1, query: "results 形态" });
  assert.equal(fromResults.total, 1);
  assert.equal(fromResults.items[0].stable_id, "x:1");

  const empty = await exportCitationList({ hits: [], total: 0, query: "无命中" });
  assert.equal(empty.total, 0);
  assert.equal(empty.complete, true);
  assert.deepEqual(empty.items, []);
  assert.ok(renderCitationList(empty).includes("共 0 条"));
});

test("渲染格式 markdown/text/csv/json 均含出处/原文摘录/检索口径；非法格式报错", async () => {
  const exported = await exportCitationList(search());
  const text = renderCitationList(exported, "text");
  assert.ok(text.includes("出处：") && text.includes("原文摘录：") && text.includes("检索口径："));
  assert.ok(text.includes(DISCLAIMER));

  const csv = renderCitationList(exported, "csv");
  const csvLines = csv.split("\r\n");
  assert.equal(csvLines.length, exported.items.length + 1);
  assert.ok(csvLines[0].includes("原文摘录"));
  assert.ok(csvLines[0].includes("检索口径"));
  assert.ok(csvLines[0].includes("出处source"));
  assert.ok(csvLines[0].includes("边界声明"));
  assert.ok(csvLines.slice(1).every((line) => line.includes(DISCLAIMER)), "CSV 每行都应带边界声明");

  const json = JSON.parse(renderCitationList(exported, "json"));
  assert.equal(json.items.length, exported.items.length);
  assert.equal(json.disclaimer, DISCLAIMER);
  assert.equal(json.boundary?.not_legal_advice, true);
  assert.equal(json.boundary?.requires_human_review, true);

  assert.throws(
    () => renderCitationList(exported, "docx"),
    (err) => err instanceof CitationExportError && err.code === "UNSUPPORTED_FORMAT",
  );
});

test("us-st-not-legal-advice A2：导出为引证清单后声明随产物同行，四种渲染格式都不丢", async () => {
  const exported = await exportCitationList(search());
  assert.equal(exported.disclaimer, DISCLAIMER);
  assert.equal(exported.boundary?.not_legal_advice, true);
  assert.equal(exported.boundary?.requires_human_review, true);

  for (const format of ["markdown", "text", "csv", "json"]) {
    const content = renderCitationList(exported, format);
    assert.ok(content.includes(DISCLAIMER), `${format} 导出产物丢失边界声明`);
  }
  const csv = renderCitationList(exported, "csv");
  const rows = csv.split("\r\n");
  assert.ok(rows[0].includes("边界声明"));
  for (const row of rows.slice(1)) {
    assert.ok(row.includes(DISCLAIMER), "CSV 每一条引证都与声明同行");
  }
  const json = JSON.parse(renderCitationList(exported, "json"));
  assert.equal(json.boundary.not_legal_advice, true);
  assert.equal(json.boundary.requires_human_review, true);
  assert.equal(json.boundary.disclaimer, DISCLAIMER);
});

test("defaultCheckSource：尊重上游 unreachable 标记，完整 provenance 判可达", () => {
  assert.deepEqual(
    defaultCheckSource({ provenance: { source: "s", stable_id: "id", as_of: "2026-12-27" } }),
    { reachable: true, reason: "" },
  );
  const marked = defaultCheckSource({
    provenance: { source: "s", stable_id: "id", as_of: "2026-12-27", reachable: false, reason: "已撤下" },
  });
  assert.equal(marked.reachable, false);
  assert.equal(marked.reason, "已撤下");
  const missing = defaultCheckSource({ provenance: { source: "s" } });
  assert.equal(missing.reachable, false);
  assert.match(missing.reason, /stable_id/);
  assert.match(missing.reason, /as_of/);
});