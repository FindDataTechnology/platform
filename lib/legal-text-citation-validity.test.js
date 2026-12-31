// 引证清单逐条回访验真（product-blueprints/serious-text.yaml us-st-citation-validity）。
// 覆盖两条验收场景：
//   acc-st-cv-1 导出的引证清单逐条回访原文页 → 每条可达且正文与清单摘要一致；不可回访明确标注；
//   acc-st-cv-2 源站已撤下的条文 → 清单标注「已撤下」并保留撤下前采集时点，不静默丢失。
import test from "node:test";
import assert from "node:assert/strict";

import { loadDefaultCorpus, searchLegalText } from "./legal-text-caliber.js";
import { DISCLAIMER, exportCitationList, renderCitationList } from "./legal-text-citation-export.js";
import {
  CitationValidityError,
  MISMATCH_LABEL,
  SCHEMA,
  UNREACHABLE_LABEL,
  VERIFIED_LABEL,
  WITHDRAWN_LABEL,
  renderRevisitList,
  revisitCitationList,
} from "./legal-text-citation-validity.js";

const corpus = () => loadDefaultCorpus();
const search = (params = { query: "合同", preset: "effective-only" }) =>
  searchLegalText(loadDefaultCorpus(), params);

test("acc-st-cv-1：导出清单逐条回访原文页，正文与摘要一致且带可回访链接", async () => {
  const exported = await exportCitationList(search());
  assert.ok(exported.items.length >= 3, "前置：应有若干条导出条目");
  for (const item of exported.items) {
    assert.ok(item.url, "导出条目应带原文链接 url");
    assert.equal(item.url, `/api/legal-text/documents/${encodeURIComponent(item.stable_id)}`);
  }

  const revisited = await revisitCitationList(exported, { corpus: corpus() });
  assert.equal(revisited.schema, SCHEMA);
  assert.equal(revisited.total, exported.total);
  assert.equal(revisited.complete, true);
  assert.equal(revisited.items.length, exported.total, "回访不得静默丢条");
  assert.equal(revisited.counts.total, exported.total);
  assert.equal(revisited.counts.verified, exported.total);
  assert.equal(revisited.counts.unreachable, 0);
  assert.equal(revisited.counts.withdrawn, 0);
  assert.equal(revisited.disclaimer, DISCLAIMER);
  assert.deepEqual(revisited.boundary, {
    not_legal_advice: true,
    requires_human_review: true,
    disclaimer: DISCLAIMER,
  });

  const docs = corpus().documents;
  for (const [i, item] of revisited.items.entries()) {
    const source = exported.items[i];
    assert.equal(item.stable_id, source.stable_id);
    assert.deepEqual(item.provenance, source.provenance);
    assert.equal(item.excerpt, source.excerpt);
    assert.ok(item.url, "回访结果应保留原文链接");
    assert.equal(item.collected_at, source.provenance.as_of);
    assert.equal(item.revisit_status, "verified");
    assert.equal(item.revisit.status, "verified");
    assert.equal(item.revisit.label, VERIFIED_LABEL);
    assert.equal(item.revisit.reachable, true);
    assert.equal(item.revisit.withdrawn, false);
    assert.equal(item.revisit.excerpt_matches, true);
    assert.deepEqual(item.warnings, []);

    const doc = docs.find((d) => d.stable_id === item.stable_id);
    assert.ok(doc, `${item.stable_id} 应回到原文文档`);
    assert.ok(doc.text.includes(item.excerpt), "回访拿到的原文正文应包含清单摘要");
    assert.ok(item.revisit.source_excerpt.includes(item.excerpt));
  }

  const markdown = renderRevisitList(revisited);
  assert.ok(markdown.includes("原文链接："));
  assert.ok(markdown.includes("回访状态：回访一致"));
  assert.ok(markdown.includes("采集时点："));
  for (const item of revisited.items) {
    assert.ok(markdown.includes(item.stable_id));
    assert.ok(markdown.includes(item.url));
    assert.ok(markdown.includes(item.excerpt));
  }
});

test("acc-st-cv-1：stable_id/authority/publish_date/content 形态条目同样可逐条回访验真", async () => {
  const rawList = {
    query: "合同",
    total: 2,
    items: [
      {
        stable_id: "statute:civil-code:577",
        title: "中华人民共和国民法典 第五百七十七条",
        authority: "bundled-sample.statutes",
        publish_date: "2026-12-27",
        content: corpus().documents[0].text,
      },
      {
        stable_id: "case:sample:contract-breach",
        title: "买卖合同纠纷案民事判决书（语料样例）",
        authority: "bundled-sample.cases",
        publish_date: "2026-12-27",
        content: corpus().documents[3].text,
      },
    ],
  };
  const revisited = await revisitCitationList(rawList, { corpus: corpus() });
  assert.equal(revisited.counts.verified, 2);
  for (const item of revisited.items) {
    assert.equal(item.revisit.status, "verified");
    assert.equal(item.provenance.source, item.title.includes("民法典") ? "bundled-sample.statutes" : "bundled-sample.cases");
    assert.equal(item.provenance.as_of, "2026-12-27");
    assert.ok(item.url.startsWith("/api/legal-text/documents/"));
    assert.equal(item.collected_at, "2026-12-27");
  }
});

test("acc-st-cv-1：不可回访条目明确标注「不可回访」并保留在清单内，不静默丢失", async () => {
  const exported = await exportCitationList(search());
  const missingId = exported.items[1].stable_id;
  const partialCorpus = {
    ...corpus(),
    documents: corpus().documents.filter((doc) => doc.stable_id !== missingId),
  };

  const revisited = await revisitCitationList(exported, { corpus: partialCorpus });
  assert.equal(revisited.items.length, exported.items.length, "不可回访条目不得被剔除");
  assert.equal(revisited.counts.unreachable, 1);
  assert.equal(revisited.counts.verified, exported.items.length - 1);
  assert.equal(revisited.unreachable_count, 1);

  const broken = revisited.items.find((item) => item.stable_id === missingId);
  assert.ok(broken, "不可回访条目必须保留");
  assert.equal(broken.revisit_status, "unreachable");
  assert.equal(broken.revisit.reachable, false);
  assert.ok(broken.revisit.label.includes(UNREACHABLE_LABEL), "应明示「不可回访」");
  assert.ok(broken.revisit.label.includes(missingId), "应附不可回访原因");
  assert.deepEqual(broken.warnings, [UNREACHABLE_LABEL]);
  assert.deepEqual(broken.provenance, exported.items[1].provenance);
  assert.equal(broken.excerpt, exported.items[1].excerpt);

  const markdown = renderRevisitList(revisited);
  assert.ok(markdown.includes(UNREACHABLE_LABEL));
  assert.ok(markdown.includes(missingId));
  assert.ok(markdown.includes(`共 ${exported.total} 条`));
});

test("回访校验返回不可达/抛错时按「不可回访」保留，正文不一致标「回访不一致」", async () => {
  const exported = await exportCitationList(search());
  const [first, second] = exported.items;
  const revisited = await revisitCitationList(exported, {
    revisit: (item) => {
      if (item.stable_id === first.stable_id) return { reachable: false, reason: "源站 503" };
      if (item.stable_id === second.stable_id) {
        return { text: "这是一段与清单摘要完全不同的正文", url: "https://example.test/changed" };
      }
      return { text: exported.items.find((x) => x.stable_id === item.stable_id).excerpt };
    },
  });
  assert.equal(revisited.items.length, exported.items.length);
  const unreachable = revisited.items.find((item) => item.stable_id === first.stable_id);
  assert.equal(unreachable.revisit.status, "unreachable");
  assert.ok(unreachable.revisit.label.includes(UNREACHABLE_LABEL));
  assert.ok(unreachable.revisit.label.includes("源站 503"));

  const mismatch = revisited.items.find((item) => item.stable_id === second.stable_id);
  assert.equal(mismatch.revisit.status, "mismatch");
  assert.ok(mismatch.revisit.label.includes(MISMATCH_LABEL));
  assert.equal(mismatch.revisit.excerpt_matches, false);
  assert.equal(mismatch.url, "https://example.test/changed");
  assert.deepEqual(mismatch.warnings, [MISMATCH_LABEL]);

  const thrown = await revisitCitationList(exported, {
    revisit: () => {
      throw new Error("timeout");
    },
  });
  assert.equal(thrown.unreachable_count, exported.total);
  assert.ok(thrown.items.every((item) => item.revisit.status === "unreachable"));
  assert.match(thrown.items[0].revisit.label, /timeout/);
});

test("acc-st-cv-2：源站已撤下的条文标「已撤下」并保留撤下前采集时点，不静默丢失", async () => {
  const withdrawnId = "statute:civil-code:577";
  const baseCorpus = corpus();
  // 撤下前采集的清单：条文 as_of 是 2026-12-01
  const initialCorpus = {
    ...baseCorpus,
    documents: baseCorpus.documents.map((doc) => (
      doc.stable_id === withdrawnId ? { ...doc, as_of: "2026-12-01" } : doc
    )),
  };
  // 回访时源站已撤下该条文（撤下时点 2026-12-20）
  const withdrawnCorpus = {
    ...initialCorpus,
    documents: initialCorpus.documents.map((doc) => (
      doc.stable_id === withdrawnId
        ? {
          ...doc,
          withdrawn: true,
          withdrawn_at: "2026-12-20",
          source_status: { reachable: false, status: "withdrawn", reason: "源站已撤下该条文" },
        }
        : doc
    )),
  };
  const exported = await exportCitationList(searchLegalText(initialCorpus, { query: "合同", preset: "effective-only" }));
  const target = exported.items.find((item) => item.stable_id === withdrawnId);
  assert.ok(target, "前置：语料应包含将撤下的条文");
  assert.equal(target.provenance.as_of, "2026-12-01");

  const revisited = await revisitCitationList(exported, { corpus: withdrawnCorpus });
  assert.equal(revisited.items.length, exported.total, "撤下条文不得被剔除");
  assert.equal(revisited.counts.withdrawn, 1);
  assert.equal(revisited.withdrawn_count, 1);
  assert.equal(revisited.counts.unreachable, 0, "已撤下不应混同为普通不可达");
  assert.equal(revisited.counts.verified, exported.total - 1);

  const withdrawn = revisited.items.find((item) => item.stable_id === withdrawnId);
  assert.ok(withdrawn, "已撤下条目仍须留在清单内");
  assert.equal(withdrawn.revisit_status, "withdrawn");
  assert.equal(withdrawn.revisit.status, "withdrawn");
  assert.equal(withdrawn.revisit.withdrawn, true);
  assert.ok(withdrawn.revisit.label.includes(WITHDRAWN_LABEL), "清单应标注「已撤下」");
  assert.equal(withdrawn.revisit.reason, "源站已撤下该条文");
  assert.equal(withdrawn.revisit.withdrawn_at, "2026-12-20");
  // 撤下前采集时点：清单 provenance.as_of 原样保留
  assert.equal(withdrawn.provenance.as_of, "2026-12-01");
  assert.equal(withdrawn.collected_at, "2026-12-01");
  assert.equal(withdrawn.revisit.collected_at, "2026-12-01");
  assert.deepEqual(withdrawn.warnings, [WITHDRAWN_LABEL]);
  assert.equal(withdrawn.excerpt, target.excerpt);

  const markdown = renderRevisitList(revisited);
  assert.ok(markdown.includes(WITHDRAWN_LABEL));
  assert.ok(markdown.includes(withdrawnId));
  assert.ok(markdown.includes("2026-12-01"), "渲染产物应保留撤下前采集时点");
});

test("回访回调报告已撤下（源站响应 removed/withdrawn）时也按「已撤下」保留采集时点", async () => {
  const rawItems = [
    {
      stable_id: "statute:old:1",
      title: "已撤下条文",
      provenance: { source: "src.site", stable_id: "statute:old:1", as_of: "2026-11-30" },
      excerpt: "旧条文正文",
    },
    {
      stable_id: "statute:ok:2",
      title: "在册条文",
      provenance: { source: "src.site", stable_id: "statute:ok:2", as_of: "2026-11-30" },
      excerpt: "现行条文正文",
    },
  ];
  const revisited = await revisitCitationList(
    { total: 2, items: rawItems },
    {
      revisit: (item) => (item.stable_id === "statute:old:1"
        ? { status: "removed", reason: "源站已撤下", url: "https://src.test/old" }
        : { text: "现行条文正文", url: "https://src.test/ok" }),
    },
  );
  assert.equal(revisited.total, 2);
  assert.equal(revisited.withdrawn_count, 1);
  assert.equal(revisited.verified_count, 1);
  const old = revisited.items[0];
  assert.equal(old.revisit.status, "withdrawn");
  assert.ok(old.revisit.label.includes(WITHDRAWN_LABEL));
  assert.equal(old.collected_at, "2026-11-30");
  assert.equal(old.revisit.collected_at, "2026-11-30");
  assert.equal(old.url, "https://src.test/old");
});

test("声明 total 与 items 数不符时拒绝回访（不静默丢条）；空清单可行", async () => {
  const exported = await exportCitationList(search());
  const truncated = { ...exported, items: exported.items.slice(0, 1) };
  await assert.rejects(
    () => revisitCitationList(truncated, { corpus: corpus() }),
    (err) => err instanceof CitationValidityError
      && err.code === "INCOMPLETE_CITATION_LIST"
      && err.declared_total === exported.total
      && err.actual === 1,
  );

  await assert.rejects(
    () => revisitCitationList({ nope: true }),
    (err) => err instanceof CitationValidityError && err.code === "INVALID_CITATION_LIST",
  );

  const empty = await revisitCitationList({ total: 0, items: [] });
  assert.equal(empty.total, 0);
  assert.equal(empty.complete, true);
  assert.deepEqual(empty.counts, { total: 0, verified: 0, mismatch: 0, unreachable: 0, withdrawn: 0, unverified: 0 });
  assert.ok(renderRevisitList(empty).includes("共 0 条"));
});

test("回访清单渲染 markdown/text/csv/json 均含链接/状态/采集时点；非法格式报错", async () => {
  const exported = await exportCitationList(search());
  const revisited = await revisitCitationList(exported, { corpus: corpus() });

  const text = renderRevisitList(revisited, "text");
  assert.ok(text.includes("原文链接：") && text.includes("回访状态：") && text.includes("采集时点："));
  assert.ok(text.includes(DISCLAIMER));

  const csv = renderRevisitList(revisited, "csv");
  const lines = csv.split("\r\n");
  assert.equal(lines.length, revisited.items.length + 1);
  for (const column of ["原文链接", "回访状态", "采集时点", "边界声明"]) assert.ok(lines[0].includes(column));
  assert.ok(lines.slice(1).every((line) => line.includes(DISCLAIMER)), "CSV 每行都应带边界声明");

  const json = JSON.parse(renderRevisitList(revisited, "json"));
  assert.equal(json.items.length, revisited.items.length);
  assert.equal(json.schema, SCHEMA);
  assert.equal(json.boundary?.not_legal_advice, true);
  assert.equal(json.boundary?.requires_human_review, true);

  assert.throws(
    () => renderRevisitList(revisited, "docx"),
    (err) => err instanceof CitationValidityError && err.code === "UNSUPPORTED_FORMAT",
  );
});

test("导出清单条目带原文链接，且 link 随渲染产物输出", async () => {
  const exported = await exportCitationList(search());
  const markdown = renderCitationList(exported);
  assert.ok(markdown.includes("原文链接："));
  assert.ok(markdown.includes(`/api/legal-text/documents/${encodeURIComponent(exported.items[0].stable_id)}`));
  const csv = renderCitationList(exported, "csv");
  assert.ok(csv.split("\r\n")[0].includes("原文链接"));
});