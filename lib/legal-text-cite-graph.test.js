// 条文之间的引证关系（product-blueprints/serious-text.yaml us-st-cite-graph）。
// 覆盖两条验收场景：
//   acc-st-graph-1 一条引用了其他条文的法条 → 正向返回被引条文列表且每条带出处，反向列出引用它的条文；
//   acc-st-graph-2 某条被引条文不在语料中 → 该引用标「目标不在语料」，不回退成「无引用」冒充完整图。
import test from "node:test";
import assert from "node:assert/strict";

import { loadDefaultCorpus } from "./legal-text-caliber.js";
import {
  CitationGraphError,
  IN_CORPUS_LABEL,
  SCHEMA,
  TARGET_MISSING_LABEL,
  buildCitationGraph,
  extractTextReferences,
  queryCitationGraph,
} from "./legal-text-cite-graph.js";

function citationCorpus() {
  const base = loadDefaultCorpus();
  return {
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
      if (doc.stable_id === "case:sample:penalty-review") {
        return { ...doc, citations: ["statute:missing-law:999"] };
      }
      if (doc.stable_id === "govdoc:sample:contract-performance") {
        return {
          ...doc,
          text: `${doc.text} 相关争议依照《不存在的法律》第九百九十九条处理。`,
        };
      }
      return doc;
    }),
  };
}

test("acc-st-graph-1：正向返回被引条文列表，每条带出处 provenance 三件套", () => {
  const res = queryCitationGraph(citationCorpus(), "statute:admin-penalty-law:32");
  assert.equal(res.schema, SCHEMA);
  assert.equal(res.stable_id, "statute:admin-penalty-law:32");
  assert.equal(res.found, true);
  assert.equal(res.status, "in_corpus");
  assert.equal(res.label, IN_CORPUS_LABEL);
  assert.equal(res.provision.stable_id, "statute:admin-penalty-law:32");
  assert.equal(res.provision.provenance.source, "bundled-sample.statutes");

  assert.equal(res.cites.length, 1);
  const cited = res.cites[0];
  assert.equal(cited.stable_id, "statute:civil-code:577");
  assert.equal(cited.target_stable_id, "statute:civil-code:577");
  assert.equal(cited.title, "中华人民共和国民法典 第五百七十七条");
  assert.equal(cited.found_in_corpus, true);
  assert.equal(cited.target_missing, false);
  assert.equal(cited.status, "in_corpus");
  assert.equal(cited.label, IN_CORPUS_LABEL);
  assert.equal(cited.basis, "declared");
  assert.deepEqual(cited.provenance, {
    source: "bundled-sample.statutes",
    stable_id: "statute:civil-code:577",
    as_of: "2026-12-27",
  });
  assert.equal(cited.source, "bundled-sample.statutes");
  assert.equal(cited.as_of, "2026-12-27");
  assert.equal(cited.url, `/api/legal-text/documents/${encodeURIComponent("statute:civil-code:577")}`);
  assert.equal(res.complete, true);
  assert.deepEqual(res.warnings, []);
});

test("acc-st-graph-1：反向查询列出引用它的条文（显式声明与正文引用均可回溯）", () => {
  const res = queryCitationGraph(citationCorpus(), "statute:civil-code:577", { direction: "reverse" });
  assert.equal(res.found, true);
  assert.equal(res.direction, "reverse");
  assert.deepEqual(res.cites, [], "reverse 方向不返回正向列表");

  const citingIds = res.cited_by.map((item) => item.stable_id).sort();
  assert.deepEqual(citingIds, ["case:sample:contract-breach", "statute:admin-penalty-law:32"]);
  for (const item of res.cited_by) {
    assert.ok(item.provenance.source && item.provenance.stable_id && item.provenance.as_of,
      `${item.stable_id} 反向条目必须带出处三件套`);
    assert.equal(item.target_status, "in_corpus");
    assert.equal(item.target_label, IN_CORPUS_LABEL);
    assert.ok(item.url);
  }
  const viaText = res.cited_by.find((item) => item.stable_id === "case:sample:contract-breach");
  assert.equal(viaText.basis, "text_reference");
  assert.equal(viaText.raw, "《中华人民共和国民法典》第五百七十七条");
  const viaDeclared = res.cited_by.find((item) => item.stable_id === "statute:admin-penalty-law:32");
  assert.equal(viaDeclared.basis, "declared");
});

test("acc-st-graph-1：正文《法规名》第X条 引用按语料标题归一化匹配到条文", () => {
  const res = queryCitationGraph(citationCorpus(), "case:sample:contract-breach");
  assert.equal(res.cites.length, 1);
  assert.equal(res.cites[0].stable_id, "statute:civil-code:577");
  assert.equal(res.cites[0].basis, "text_reference");
  assert.equal(res.cites[0].raw, "《中华人民共和国民法典》第五百七十七条");
  assert.equal(res.cites[0].provenance.source, "bundled-sample.statutes");
});

test("acc-st-graph-2：被引条文不在语料时标「目标不在语料」，不回退成「无引用」", () => {
  const res = queryCitationGraph(citationCorpus(), "case:sample:penalty-review");
  assert.equal(res.found, true);
  assert.equal(res.cites.length, 1, "缺失目标的引用不得被静默丢弃（cites 不能变成空数组）");
  const missing = res.cites[0];
  assert.equal(missing.stable_id, "statute:missing-law:999");
  assert.equal(missing.found_in_corpus, false);
  assert.equal(missing.in_corpus, false);
  assert.equal(missing.target_missing, true);
  assert.equal(missing.status, "target_missing");
  assert.equal(missing.label, TARGET_MISSING_LABEL);
  assert.equal(missing.provenance.stable_id, "statute:missing-law:999");

  assert.equal(res.complete, false, "存在目标不在语料的引用时不得自称完整图");
  assert.equal(res.missing_targets.length, 1);
  assert.equal(res.counts.missing_targets, 1);
  assert.ok(res.warnings.includes(TARGET_MISSING_LABEL));
  assert.ok(JSON.stringify(res).includes(TARGET_MISSING_LABEL));
});

test("acc-st-graph-2：正文引用不在语料的法规同样标「目标不在语料」并保留原文引用", () => {
  const res = queryCitationGraph(citationCorpus(), "govdoc:sample:contract-performance");
  assert.equal(res.cites.length, 1);
  const missing = res.cites[0];
  assert.equal(missing.stable_id, null);
  assert.equal(missing.found_in_corpus, false);
  assert.equal(missing.target_missing, true);
  assert.equal(missing.label, TARGET_MISSING_LABEL);
  assert.equal(missing.raw, "《不存在的法律》第九百九十九条");
  assert.equal(res.complete, false);
  assert.ok(res.warnings.includes(TARGET_MISSING_LABEL));
});

test("acc-st-graph-2：查询条文本身不在语料时 found=false 并标「目标不在语料」，反向仍可列出引用方", () => {
  const res = queryCitationGraph(citationCorpus(), "statute:missing-law:999", { direction: "both" });
  assert.equal(res.found, false);
  assert.equal(res.status, "target_missing");
  assert.equal(res.label, TARGET_MISSING_LABEL);
  assert.equal(res.provision, null);
  assert.equal(res.complete, false);
  assert.ok(res.warnings.includes(TARGET_MISSING_LABEL));
  assert.deepEqual(res.cited_by.map((item) => item.stable_id), ["case:sample:penalty-review"]);
  assert.equal(res.cited_by[0].target_missing, true);
});

test("引证关系去重：显式声明优先于正文引用，重复引用只保留一条边", () => {
  const corpus = citationCorpus();
  const doc = corpus.documents.find((d) => d.stable_id === "case:sample:contract-breach");
  doc.citations = ["statute:civil-code:577"];
  const res = queryCitationGraph(corpus, "case:sample:contract-breach");
  assert.equal(res.cites.length, 1);
  assert.equal(res.cites[0].stable_id, "statute:civil-code:577");
  assert.equal(res.cites[0].basis, "declared");

  const graph = buildCitationGraph(corpus);
  const edge = graph.edges.find((e) => e.from === "case:sample:contract-breach" && e.to === "statute:civil-code:577");
  assert.ok(edge);
  assert.equal(graph.counts.missing_targets, graph.missing_targets.length);
  assert.ok(graph.missing_targets.every((e) => e.label === TARGET_MISSING_LABEL));
});

test("显式声明支持 {law, article} 与 {stable_id: meta} 映射形态", () => {
  const base = loadDefaultCorpus();
  const corpus = {
    ...base,
    documents: base.documents.map((doc) => {
      if (doc.stable_id === "statute:admin-penalty-law:32") {
        return {
          ...doc,
          citations: [{ law: "中华人民共和国民法典", article: "第五百七十七条" }],
          cites: { "statute:contract-law:107": { title: "合同法第一百零七条" } },
        };
      }
      return doc;
    }),
  };
  const res = queryCitationGraph(corpus, "statute:admin-penalty-law:32");
  assert.deepEqual(
    res.cites.map((c) => [c.stable_id, c.label]).sort(),
    [
      ["statute:civil-code:577", IN_CORPUS_LABEL],
      ["statute:contract-law:107", IN_CORPUS_LABEL],
    ],
  );
});

test("入参校验：缺条文标识或非法 direction 报 INVALID_QUERY", () => {
  assert.throws(
    () => queryCitationGraph(citationCorpus(), ""),
    (err) => err instanceof CitationGraphError && err.code === "INVALID_QUERY",
  );
  assert.throws(
    () => queryCitationGraph(citationCorpus(), "statute:civil-code:577", { direction: "sideways" }),
    (err) => err instanceof CitationGraphError
      && err.code === "INVALID_QUERY"
      && err.field === "direction"
      && Array.isArray(err.allowed),
  );
});

test("extractTextReferences 抽取《法规》第X条（含之一）并去重", () => {
  const refs = extractTextReferences(
    "依照《中华人民共和国民法典》第五百七十七条之一与《中华人民共和国民法典》第五百七十七条处理；再次引用《中华人民共和国民法典》第五百七十七条。",
  );
  assert.deepEqual(refs.map((r) => r.raw), [
    "《中华人民共和国民法典》第五百七十七条之一",
    "《中华人民共和国民法典》第五百七十七条",
  ]);
  assert.deepEqual(extractTextReferences("没有引用"), []);
});