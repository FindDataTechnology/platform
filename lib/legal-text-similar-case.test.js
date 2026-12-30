// 类案检索：按事实要点找相似判决（product-blueprints/serious-text.yaml us-st-similar-case）。
// 覆盖两条验收场景：
//   acc-st-similar-1 语料含裁判文书 → 以事实描述检索返回相似文书列表，每条带相似度
//                    依据（命中的事实段）与出处；不相似的结果不混入凑数；
//   acc-st-similar-2 语料中无相似文书 → 明确返回空并说明依据，不放宽标准硬凑。
import test from "node:test";
import assert from "node:assert/strict";

import { loadDefaultCorpus } from "./legal-text-caliber.js";
import { paragraphsOf } from "./legal-text-citations.js";
import {
  DEFAULT_THRESHOLD,
  MIN_MATCHED_TERMS,
  NO_CASE_DOCUMENTS,
  NO_SIMILAR_CASES,
  SCHEMA,
  SimilarCaseError,
  extractFactPoints,
  extractTerms,
  searchSimilarCases,
} from "./legal-text-similar-case.js";
import { BOUNDARY, DISCLAIMER } from "./legal-text-boundary.js";

const CONTRACT_FACTS = "出卖人交付的货物不符合合同约定，买受人请求继续履行合同并赔偿损失";
const PENALTY_FACTS = "行政机关作出罚款行政处罚时应当说明裁量幅度与依据，处罚明显不当应判决撤销";
const UNRELATED_FACTS = "交通事故人身损害赔偿";

test("acc-st-similar-1：按事实描述检索到相似判决，每条带命中事实段与出处，不混入不相似文书", () => {
  const corpus = loadDefaultCorpus();
  const result = searchSimilarCases(corpus, { query: CONTRACT_FACTS });

  assert.equal(result.schema, SCHEMA);
  assert.equal(result.threshold, DEFAULT_THRESHOLD);
  assert.equal(result.min_matched_terms, MIN_MATCHED_TERMS);
  assert.equal(result.total, result.hits.length);
  assert.ok(result.hits.length >= 1, "应返回至少一条相似判决");
  assert.equal(result.empty_state, null);

  const top = result.hits[0];
  assert.equal(top.stable_id, "case:sample:contract-breach");
  assert.ok(top.score >= DEFAULT_THRESHOLD, `相似度应达到阈值：${top.score}`);

  // 相似度依据：命中的事实段必须真实存在于判决原文，且带段落定位与命中词
  const doc = corpus.documents.find((d) => d.stable_id === top.stable_id);
  const paragraphs = paragraphsOf(doc);
  assert.ok(top.similarity, "每条命中应带 similarity 相似度依据");
  assert.ok(top.similarity.basis.includes("相似度"), "依据应写明相似度");
  assert.ok(Array.isArray(top.matched_segments) && top.matched_segments.length >= 1, "应带命中的事实段");
  assert.deepEqual(top.similarity.matched_segments, top.matched_segments);
  for (const segment of top.matched_segments) {
    assert.ok(segment.text, "命中事实段应有原文");
    assert.ok(Number.isInteger(segment.paragraph) && segment.paragraph >= 1);
    const sourceParagraph = paragraphs.find((p) => p.number === segment.paragraph);
    assert.ok(sourceParagraph, `段落 ${segment.paragraph} 应存在于原文`);
    assert.ok(sourceParagraph.text.includes(segment.text), "命中事实段应是原文段落的真实子串");
    assert.equal(segment.anchor, `${top.stable_id}#p${segment.paragraph}`);
    assert.ok(segment.matched_terms.length >= 1, "命中事实段应标明命中的要点词");
  }
  assert.ok(top.similarity.matched_terms.length >= MIN_MATCHED_TERMS);
  assert.ok(top.similarity.matched_fact_points.length >= 1, "应标明命中的事实要点");
  assert.equal(top.citation.paragraph, top.matched_segments[0].paragraph);
  assert.ok(top.citation.quote.includes(top.matched_segments[0].text), "引用原文应覆盖命中的事实段");
  assert.equal(top.citation.reachable, true);
  assert.equal(top.reachable, true);
  assert.deepEqual(top.warnings, []);

  // 出处三件套
  assert.equal(top.provenance.source, doc.source);
  assert.equal(top.provenance.stable_id, doc.stable_id);
  assert.equal(top.provenance.as_of, doc.as_of);

  // 不相似的结果不应混入凑数（旧合同案 0.14 / 行政处罚案 0，均低于阈值）
  assert.deepEqual(result.hits.map((h) => h.stable_id), ["case:sample:contract-breach"]);
  assert.equal(result.excluded_count, 2);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("case:sample:penalty-review"), "不相似的行政处罚案不应出现");
  assert.ok(!serialized.includes("case:sample:old-contract"), "不相似的旧合同案不应出现");

  // 另一个事实描述命中行政处罚案
  const penalty = searchSimilarCases(corpus, { query: PENALTY_FACTS });
  assert.deepEqual(penalty.hits.map((h) => h.stable_id), ["case:sample:penalty-review"]);
  assert.ok(!JSON.stringify(penalty).includes("case:sample:contract-breach"));
});

test("acc-st-similar-1：只检索裁判文书，法条/政务文本即使正文高度相似也不混入", () => {
  const corpus = loadDefaultCorpus();
  // 这句只在行政处罚法条文里命中，裁判文书不相似
  const statuteOnly = searchSimilarCases(corpus, { query: "主动消除或者减轻违法行为危害后果" });
  assert.equal(statuteOnly.total, 0);
  assert.equal(statuteOnly.hits.length, 0);
  assert.equal(statuteOnly.empty_state.code, NO_SIMILAR_CASES);
  assert.ok(!JSON.stringify(statuteOnly).includes("statute:admin-penalty-law:32"));

  // 行政罚款事实同时命中政务文本与裁判文书，结果里只能有裁判文书
  const penalty = searchSimilarCases(corpus, { query: PENALTY_FACTS });
  assert.ok(penalty.hits.length >= 1);
  for (const hit of penalty.hits) {
    assert.equal(hit.caliber.doc_type, "case");
    assert.equal(hit.caliber.doc_type_label, "判例");
  }
  const serialized = JSON.stringify(penalty);
  assert.ok(!serialized.includes("govdoc:sample:penalty-discretion"), "政务文本不应混入类案结果");
  assert.ok(!serialized.includes("statute:admin-penalty-law:32"), "法条不应混入类案结果");
});

test("acc-st-similar-1：命中事实段定位到真实段落号，多段文书的命中段落可回链", () => {
  const corpus = {
    schema: "legal-text-corpus/v1",
    name: "multi-paragraph",
    as_of: "2026-12-27",
    documents: [
      {
        stable_id: "case:test:lease",
        title: "房屋租赁合同纠纷案民事判决书",
        doc_type: "case",
        level: "municipal",
        validity: "effective",
        text: "原告与被告签订房屋租赁合同，约定月租金为五千元。\n本院认为，承租人拖欠租金构成违约，出租人有权请求支付租金并解除租赁合同。",
        source: "test.cases",
        as_of: "2026-12-27",
      },
      {
        stable_id: "case:test:traffic",
        title: "机动车交通事故责任纠纷案民事判决书",
        doc_type: "case",
        level: "municipal",
        validity: "effective",
        text: "本院认为，机动车发生交通事故造成人身损害，保险公司应在交强险限额内承担赔偿责任。",
        source: "test.cases",
        as_of: "2026-12-27",
      },
    ],
  };
  const result = searchSimilarCases(corpus, {
    query: "承租人拖欠租金构成违约，出租人请求支付租金并解除租赁合同",
  });
  assert.deepEqual(result.hits.map((h) => h.stable_id), ["case:test:lease"]);
  const top = result.hits[0];
  const matchedParagraphs = top.matched_segments.map((s) => s.paragraph);
  assert.ok(matchedParagraphs.includes(2), "应定位到第 2 段（本院认为段）");
  for (const segment of top.matched_segments) {
    assert.ok(segment.anchor.startsWith("case:test:lease#p"));
  }
  assert.ok(top.citation.url.includes("/api/legal-text/documents/case%3Atest%3Alease/paragraphs/"));
});

test("acc-st-similar-2：语料中无相似文书 → 明确返回空并说明依据，不放宽标准硬凑", () => {
  const corpus = loadDefaultCorpus();
  const result = searchSimilarCases(corpus, { query: UNRELATED_FACTS });

  assert.equal(result.total, 0);
  assert.deepEqual(result.hits, []);
  assert.equal(result.excluded_count, 3, "3 篇裁判文书全部被排除");
  assert.ok(result.empty_state, "零命中应返回空态");
  assert.equal(result.empty_state.code, NO_SIMILAR_CASES);
  assert.equal(result.empty_state.threshold, DEFAULT_THRESHOLD);
  assert.equal(result.empty_state.min_matched_terms, MIN_MATCHED_TERMS);
  assert.equal(result.empty_state.candidate_count, 3);
  assert.ok(result.empty_state.best_score < DEFAULT_THRESHOLD);
  assert.match(result.empty_state.message, /未找到达到相似度标准的裁判文书/);
  assert.match(result.empty_state.message, /未放宽标准硬凑/);
  assert.match(result.empty_state.basis, /未放宽标准/);

  // 空结果不泄露任何被排除文书的内容/标识
  const serialized = JSON.stringify(result);
  for (const doc of corpus.documents.filter((d) => d.doc_type === "case")) {
    assert.ok(!serialized.includes(doc.stable_id), `空态不应返回 ${doc.stable_id}`);
    assert.ok(!serialized.includes(doc.title), `空态不应返回 ${doc.title}`);
  }

  // 单个泛词不足以形成类案（命中要点词数低于下限），同样明确空且不硬凑
  const tooGeneric = searchSimilarCases(corpus, { query: "合同" });
  assert.equal(tooGeneric.total, 0);
  assert.deepEqual(tooGeneric.hits, []);
  assert.equal(tooGeneric.empty_state.code, NO_SIMILAR_CASES);
  assert.ok(tooGeneric.empty_state.best_matched_terms < MIN_MATCHED_TERMS);
  assert.match(tooGeneric.empty_state.message, /命中事实要点词/);
  assert.match(tooGeneric.empty_state.message, /未放宽标准硬凑/);
});

test("acc-st-similar-2：语料没有裁判文书时明确空态，不拿法条/政务文本凑数", () => {
  const base = loadDefaultCorpus();
  const noCases = {
    ...base,
    documents: base.documents.filter((d) => d.doc_type !== "case"),
  };
  const result = searchSimilarCases(noCases, { query: CONTRACT_FACTS });
  assert.equal(result.total, 0);
  assert.deepEqual(result.hits, []);
  assert.equal(result.empty_state.code, NO_CASE_DOCUMENTS);
  assert.equal(result.empty_state.candidate_count, 0);
  assert.match(result.empty_state.message, /没有裁判文书/);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("statute:civil-code:577"), "法条不应被当成类案返回");
  assert.ok(!serialized.includes("govdoc:sample:contract-performance"), "政务文本不应被当成类案返回");
});

test("输入校验与出处可达性：空白事实描述报 INVALID_QUERY，不可达来源保留并标注", () => {
  const corpus = loadDefaultCorpus();
  for (const params of [{}, { query: "   " }, { query: "，。！" }]) {
    assert.throws(
      () => searchSimilarCases(corpus, params),
      (err) => err instanceof SimilarCaseError && err.code === "INVALID_QUERY",
    );
  }
  // 以 facts 字段传入同样可用
  const viaFacts = searchSimilarCases(corpus, { facts: CONTRACT_FACTS });
  assert.equal(viaFacts.hits[0]?.stable_id, "case:sample:contract-breach");

  // 来源可达性注入：不可达时保留命中并明示「出处不可达」，不静默丢条
  const unreachable = searchSimilarCases(corpus, { query: CONTRACT_FACTS }, {
    checkSource: (doc) => (doc.stable_id === "case:sample:contract-breach"
      ? { reachable: false, reason: "源站不可达" }
      : true),
  });
  assert.equal(unreachable.total, 1);
  const hit = unreachable.hits[0];
  assert.equal(hit.reachable, false);
  assert.equal(hit.status, "unreachable");
  assert.ok(hit.label.includes("出处不可达"));
  assert.ok(hit.reason.includes("源站不可达"));
  assert.ok(hit.warnings.includes("出处不可达"));
  assert.equal(hit.provenance.source, "bundled-sample.cases");
});

test("要点切分：extractTerms 生成中文字二元组与英文数字词，extractFactPoints 按标点切分", () => {
  assert.deepEqual(extractFactPoints(CONTRACT_FACTS).map((p) => p.index), [1, 2]);
  assert.ok(extractFactPoints(CONTRACT_FACTS)[0].text.includes("出卖人"));
  assert.deepEqual(extractFactPoints("   "), []);
  const terms = extractTerms("民法典577条 ABC");
  assert.ok(terms.includes("民法"));
  assert.ok(terms.includes("577"));
  assert.ok(terms.includes("abc"));
  assert.deepEqual(extractTerms("，。"), []);
});

test("us-st-not-legal-advice A1：类案检索信封同样带可机读边界声明（命中与零命中均不丢）", () => {
  const corpus = loadDefaultCorpus();
  for (const result of [
    searchSimilarCases(corpus, { query: CONTRACT_FACTS }),
    searchSimilarCases(corpus, { query: UNRELATED_FACTS }),
    searchSimilarCases(corpus, { query: "合同" }),
  ]) {
    assert.equal(result.disclaimer, DISCLAIMER);
    assert.deepEqual(result.boundary, BOUNDARY);
    assert.equal(result.boundary.not_legal_advice, true);
    assert.equal(result.boundary.requires_human_review, true);
  }
});