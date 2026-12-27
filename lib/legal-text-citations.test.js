// 法律文本引用可回链（product-blueprints/legal-text.yaml us-lt-cited-conclusion）。
// 覆盖两条验收场景：
//   A1 一次检索返回若干结论 → 展开任一结论的引用 → 回链到语料原文（文档+段落）且真实可达；
//   A2 某结论的语料来源缺失或不可读 → 结论与引用保留并显式标注「出处不可达」。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  UNREACHABLE_LABEL,
  citationsForDocument,
  expandConclusionCitations,
  getDocumentBacklinkView,
  paragraphsOf,
  resolveCitation,
} from "./legal-text-citations.js";
import { searchLegalText, validateCorpus } from "./legal-text-caliber.js";

function doc(overrides = {}) {
  return {
    stable_id: "statute:sample:multi",
    title: "合同样例法条",
    doc_type: "statute",
    level: "national",
    validity: "effective",
    text: "第一段说明适用范围。\n第二段规定合同违约责任与赔偿。\n第三段说明施行日期。",
    source: "sample.statutes",
    as_of: "2026-12-27",
    ...overrides,
  };
}

function corpus(...documents) {
  return { name: "citation-test", as_of: "2026-12-27", documents };
}

test("段落定位：显式 paragraphs 优先，否则按换行切段并给 1-based 段落号", () => {
  const fromText = paragraphsOf(doc());
  assert.equal(fromText.length, 3);
  assert.deepEqual(fromText.map((p) => p.number), [1, 2, 3]);
  assert.equal(fromText[1].text, "第二段规定合同违约责任与赔偿。");
  assert.equal(fromText[1].index, 1);
  assert.equal(fromText[1].anchor, "p2");

  const explicit = paragraphsOf(doc({
    text: "ignored\nbody",
    paragraphs: ["甲段", { text: "乙段含合同" }],
  }));
  assert.deepEqual(explicit.map((p) => p.text), ["甲段", "乙段含合同"]);
});

test("A1：检索命中带引用，引用回链到真实文档段落且解析可达", () => {
  const data = validateCorpus(corpus(doc()));
  const result = searchLegalText(data, { query: "合同" });
  assert.equal(result.total, 1);
  assert.equal(result.conclusions.length, 1);

  const hit = result.hits[0];
  assert.ok(Array.isArray(hit.citations) && hit.citations.length >= 1);
  assert.equal(hit.citation, hit.citations[0]);
  assert.ok(Array.isArray(hit.conclusion.citations) && hit.conclusion.citations.length >= 1);

  const citation = hit.citations[0];
  assert.equal(citation.stable_id, "statute:sample:multi");
  assert.equal(citation.document_id, "statute:sample:multi");
  assert.equal(citation.paragraph, 2, "查询词「合同」所在段落应被引用");
  assert.equal(citation.paragraph_index, 1);
  assert.match(citation.quote, /合同违约责任/);
  assert.equal(citation.anchor, "statute:sample:multi#p2");
  assert.equal(citation.fragment, "#p2");
  assert.match(citation.url, /\/api\/legal-text\/documents\/statute%3Asample%3Amulti\/paragraphs\/2$/);
  assert.match(citation.backlink, /#p2$/);
  assert.equal(citation.reachable, true);
  assert.equal(citation.source_status.status, "reachable");

  const resolved = resolveCitation(data, citation);
  assert.equal(resolved.reachable, true);
  assert.equal(resolved.quote, "第二段规定合同违约责任与赔偿。");
  assert.equal(resolved.paragraph, 2);
  assert.equal(resolved.anchor, citation.anchor);
  assert.deepEqual(resolved.provenance, citation.provenance);

  const view = getDocumentBacklinkView(data, citation.stable_id);
  assert.equal(view.found, true);
  assert.equal(view.reachable, true);
  const target = view.paragraphs.find((p) => p.number === citation.paragraph);
  assert.ok(target);
  assert.equal(target.text, citation.quote);
  assert.equal(target.anchor, "p2");
});

test("A1：展开结论引用会重新回链；文档被移出语料时保留引用并标「出处不可达」", () => {
  const data = validateCorpus(corpus(doc()));
  const hit = searchLegalText(data, { query: "合同" }).hits[0];
  const expanded = expandConclusionCitations(data, hit);
  assert.equal(expanded.citations.length, hit.citations.length);
  assert.equal(expanded.reachable, true);

  const removedCorpus = validateCorpus(corpus(doc({ stable_id: "statute:other:1", title: "其他" })));
  const missing = resolveCitation(removedCorpus, hit.citations[0]);
  assert.equal(missing.reachable, false);
  assert.equal(missing.source_status.status, "unreachable");
  assert.ok(missing.source_status.label.includes(UNREACHABLE_LABEL));
  assert.ok(missing.warnings.includes(UNREACHABLE_LABEL));
  assert.equal(missing.stable_id, hit.citations[0].stable_id);
  assert.equal(missing.paragraph, 2);
});

test("A2：语料来源缺失仍返回结论与引用，并显式标注「出处不可达」", () => {
  const data = validateCorpus(corpus(
    doc({ stable_id: "statute:no-source:1", title: "来源缺失样例", source: undefined }),
  ));
  const result = searchLegalText(data, { query: "合同" });
  assert.equal(result.total, 1, "来源缺失不得把结论从检索结果里丢掉");
  const hit = result.hits[0];
  assert.equal(hit.citations.length >= 1, true, "不得静默去掉引用冒充无出处结论");
  assert.equal(hit.citations[0].stable_id, "statute:no-source:1");
  assert.equal(hit.citations[0].paragraph, 2);
  assert.equal(hit.source_status.reachable, false);
  assert.equal(hit.source_status.status, "unreachable");
  assert.ok(hit.source_status.label.includes(UNREACHABLE_LABEL));
  assert.ok(hit.label.includes(UNREACHABLE_LABEL));
  assert.deepEqual(hit.warnings, [UNREACHABLE_LABEL]);
  assert.ok(hit.conclusion.citations.length >= 1);
  assert.ok(hit.citation.warnings.includes(UNREACHABLE_LABEL));

  const resolved = resolveCitation(data, hit.citations[0]);
  assert.equal(resolved.reachable, false);
  assert.ok(resolved.label.includes(UNREACHABLE_LABEL));
  assert.equal(resolved.quote, "第二段规定合同违约责任与赔偿。", "不可达仍保留引用原文与位置");

  const expanded = expandConclusionCitations(data, hit);
  assert.equal(expanded.citations.length, hit.citations.length);
  assert.equal(expanded.reachable, false);
  assert.ok(expanded.label.includes(UNREACHABLE_LABEL));
  assert.ok(expanded.warnings.includes(UNREACHABLE_LABEL));
});

test("A2：语料来源文件不可读（缺失/目录）标「出处不可达」，可读文件正常可达", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "legal-citation-"));
  const readableFile = path.join(tmpDir, "source.txt");
  fs.writeFileSync(readableFile, "合同原文", "utf8");
  const missingPath = path.join(tmpDir, "missing.txt");
  try {
    const data = validateCorpus(corpus(
      doc({ stable_id: "statute:missing-file:1", title: "源文件缺失", source_path: missingPath }),
      doc({ stable_id: "statute:dir-source:1", title: "源是目录", source_path: tmpDir }),
      doc({ stable_id: "statute:readable-file:1", title: "源文件可读", source_path: readableFile }),
    ));
    const result = searchLegalText(data, { query: "合同" });
    assert.equal(result.total, 3);

    const byId = new Map(result.hits.map((hit) => [hit.stable_id, hit]));
    for (const id of ["statute:missing-file:1", "statute:dir-source:1"]) {
      const hit = byId.get(id);
      assert.ok(hit, `${id} 不得被丢弃`);
      assert.equal(hit.citations.length >= 1, true);
      assert.equal(hit.citations[0].reachable, false);
      assert.ok(hit.citations[0].label.includes(UNREACHABLE_LABEL));
      assert.match(hit.citations[0].reason ?? "", /不可读/);
      assert.ok(hit.citations[0].warnings.includes(UNREACHABLE_LABEL));
    }
    const readable = byId.get("statute:readable-file:1");
    assert.equal(readable.citations[0].reachable, true);
    assert.equal(readable.source_status.status, "reachable");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("A2：注入 checkSource 判定不可达/抛错时保留引用并标注", () => {
  const data = validateCorpus(corpus(doc()));
  const base = searchLegalText(data, { query: "合同" }).hits[0];
  const brokenId = base.stable_id;

  const viaFalse = searchLegalText(data, { query: "合同" }, {
    checkSource: (hit) => (hit.stable_id === brokenId ? { reachable: false, reason: "源站不可达" } : true),
  });
  assert.equal(viaFalse.total, 1);
  assert.equal(viaFalse.hits[0].citations.length, base.citations.length);
  assert.equal(viaFalse.hits[0].source_status.reachable, false);
  assert.ok(viaFalse.hits[0].source_status.label.includes(UNREACHABLE_LABEL));
  assert.match(viaFalse.hits[0].source_status.reason, /源站不可达/);

  const viaThrow = searchLegalText(data, { query: "合同", checkSource: () => { throw new Error("checker boom"); } });
  assert.equal(viaThrow.total, 1);
  assert.equal(viaThrow.hits[0].citations.length, base.citations.length);
  assert.equal(viaThrow.hits[0].source_status.reachable, false);
  assert.match(viaThrow.hits[0].source_status.reason, /可达性校验失败/);

  const expanded = expandConclusionCitations(data, base, {
    checkSource: () => false,
  });
  assert.equal(expanded.citations.length, base.citations.length);
  assert.equal(expanded.reachable, false);
  assert.ok(expanded.label.includes(UNREACHABLE_LABEL));
});

test("引用解析：越界段落、缺少定位、引文漂移都如实标不可达，不抛错", () => {
  const data = validateCorpus(corpus(doc()));
  const citation = citationsForDocument(data.documents[0], { terms: ["合同"] })[0];

  const outOfRange = resolveCitation(data, { ...citation, paragraph: 99, anchor: undefined, id: undefined, fragment: undefined });
  assert.equal(outOfRange.reachable, false);
  assert.match(outOfRange.reason, /没有第 99 段/);
  assert.ok(outOfRange.label.includes(UNREACHABLE_LABEL));

  const noParagraph = resolveCitation(data, { stable_id: citation.stable_id, quote: citation.quote });
  assert.equal(noParagraph.reachable, false);
  assert.match(noParagraph.reason, /缺少段落定位/);

  const drifted = resolveCitation(data, { ...citation, quote: "一段已经改掉的旧原文" });
  assert.equal(drifted.reachable, false);
  assert.match(drifted.reason, /不一致/);
  assert.ok(drifted.label.includes(UNREACHABLE_LABEL));

  const noDoc = resolveCitation(data, { ...citation, stable_id: "statute:ghost:1" });
  assert.equal(noDoc.reachable, false);
  assert.match(noDoc.reason, /找不到文档/);
  assert.equal(noDoc.warnings[0], UNREACHABLE_LABEL);
});