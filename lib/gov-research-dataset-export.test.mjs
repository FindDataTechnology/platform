// 研究结论数据包导出（product-blueprints/gov-politics.yaml us-gov-export-dataset）。
// 覆盖两条验收场景：
//   acc-gov-export-1 多条信息流条目 + 若干政体指标整批导出 → 逐条含出处（来源+条目 id+取数时间），
//                    条目数与被引用数一致；
//   acc-gov-export-2 某条引用此刻已不可取 → 标注「取数时有效，现不可达」并保留快照，不静默剔除。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ResearchDatasetExportError,
  REACHABLE_LABEL,
  SCHEMA,
  UNREACHABLE_LABEL,
  defaultCheckReference,
  exportResearchDataset,
  normalizeCitationKind,
  pickCitationProvenance,
  renderResearchDataset,
} from "./gov-research-dataset-export.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("../test/fixtures/gov/research-dataset.json", import.meta.url), "utf8"),
);
const clone = (value) => JSON.parse(JSON.stringify(value));
const FIXED_NOW = "2026-12-27T18:30:00.000Z";

test("acc-gov-export-1：多条条目+政体指标整批导出，逐条含出处三件套，条目数与被引用数一致", async () => {
  const research = clone(FIXTURE);
  const pack = await exportResearchDataset(research, { now: FIXED_NOW });

  assert.equal(pack.schema, SCHEMA);
  assert.equal(pack.research_id, research.research_id);
  assert.equal(pack.title, research.title);
  assert.equal(pack.exported_at, FIXED_NOW);
  assert.equal(pack.referenced_count, research.citation_count);
  assert.equal(pack.total, research.citations.length);
  assert.equal(pack.total, pack.referenced_count, "条目数应与被引用数一致");
  assert.equal(pack.count_matches, true);
  assert.equal(pack.items.length, research.citations.length, "不得丢条");
  assert.equal(pack.counts.total, research.citations.length);
  assert.equal(pack.counts.stream_entries, 3);
  assert.equal(pack.counts.regime_indicators, 2);
  assert.equal(pack.counts.reachable, research.citations.length);
  assert.equal(pack.counts.unreachable, 0);
  assert.equal(pack.unreachable_count, 0);
  assert.deepEqual(pack.sources, ["cn-gov", "cninfo", "news-rss", "v-dem"]);

  research.citations.forEach((citation, i) => {
    const item = pack.items[i];
    assert.equal(item.citation_id, citation.citation_id, "条目顺序与引用一一对应");
    assert.equal(item.kind, citation.kind);
    assert.equal(item.provenance.source, citation.source);
    assert.equal(item.provenance.item_id, citation.item_id);
    assert.equal(item.provenance.fetched_at, citation.fetched_at);
    // 逐条出处三件套非空
    assert.ok(item.provenance.source, `${citation.citation_id} 缺来源`);
    assert.ok(item.provenance.item_id, `${citation.citation_id} 缺条目 id`);
    assert.ok(item.provenance.fetched_at, `${citation.citation_id} 缺取数时间`);
    // 取数时快照原样保留
    assert.deepEqual(item.snapshot, citation.snapshot);
    assert.equal(item.snapshot_retained, true);
    assert.equal(item.source_status.reachable, true);
    assert.equal(item.source_status.status, "reachable");
    assert.equal(item.source_status.label, REACHABLE_LABEL);
    assert.deepEqual(item.warnings, []);
  });

  // json 渲染即数据包本体；markdown 出处清单逐条带出处三件套
  assert.deepEqual(JSON.parse(renderResearchDataset(pack, "json")), pack);
  assert.deepEqual(JSON.parse(renderResearchDataset(pack)), pack);
  const md = renderResearchDataset(pack, "markdown");
  for (const item of pack.items) {
    assert.ok(md.includes(`条目 id：${item.provenance.item_id}`), `markdown 缺条目 ${item.citation_id} 的条目 id`);
    assert.ok(md.includes(`取数时间：${item.provenance.fetched_at}`), `markdown 缺条目 ${item.citation_id} 的取数时间`);
    assert.ok(md.includes(`来源 ${item.provenance.source}`), `markdown 缺条目 ${item.citation_id} 的来源`);
  }
  assert.ok(md.includes(REACHABLE_LABEL));
  assert.ok(md.includes(`共 ${pack.total} 条`));
  assert.ok(md.includes("信息流条目 3 条 / 政体指标 2 条"));
});

test("acc-gov-export-2：某条引用此刻已不可取 → 标注「取数时有效，现不可达」并保留快照，不静默剔除", async () => {
  const research = clone(FIXTURE);
  const broken = research.citations[1];
  const pack = await exportResearchDataset(research, {
    now: FIXED_NOW,
    checkReference: async (citation) =>
      citation.citation_id === broken.citation_id ? { reachable: false, reason: "上游条目已下线" } : true,
  });

  assert.equal(pack.total, research.citations.length, "不可达条目被静默剔除");
  assert.equal(pack.referenced_count, research.citations.length);
  assert.equal(pack.total, pack.referenced_count);
  assert.equal(pack.count_matches, true);
  assert.equal(pack.items.length, research.citations.length);
  assert.equal(pack.unreachable_count, 1);
  assert.equal(pack.counts.unreachable, 1);
  assert.equal(pack.counts.reachable, research.citations.length - 1);

  const item = pack.items.find((x) => x.citation_id === broken.citation_id);
  assert.ok(item, "不可达引用仍在数据包内");
  assert.equal(item.source_status.reachable, false);
  assert.equal(item.source_status.status, "unreachable");
  assert.ok(item.source_status.label.includes(UNREACHABLE_LABEL), `label=${item.source_status.label}`);
  assert.equal(item.source_status.reason, "上游条目已下线");
  assert.deepEqual(item.snapshot, broken.snapshot, "取数时快照必须原样保留");
  assert.equal(item.snapshot_retained, true);
  assert.deepEqual(item.warnings, [UNREACHABLE_LABEL]);
  assert.equal(item.provenance.source, broken.source);
  assert.equal(item.provenance.item_id, broken.item_id);
  assert.equal(item.provenance.fetched_at, broken.fetched_at);

  for (const other of pack.items.filter((x) => x.citation_id !== broken.citation_id)) {
    assert.equal(other.source_status.reachable, true);
    assert.equal(other.source_status.label, REACHABLE_LABEL);
  }

  const md = renderResearchDataset(pack, "markdown");
  assert.ok(md.includes(UNREACHABLE_LABEL), "markdown 未标注「取数时有效，现不可达」");
  assert.ok(md.includes(`条目 id：${broken.item_id}`));
  assert.ok(md.includes("快照：已保留"));
});

test("checkReference 返回 false / 字符串 / 抛错均按不可取处理并保留该条，不丢条", async () => {
  const research = clone(FIXTURE);
  const target = research.citations[0];
  const total = research.citations.length;

  const byFalse = await exportResearchDataset(research, {
    now: FIXED_NOW,
    checkReference: (c) => c.citation_id !== target.citation_id,
  });
  assert.equal(byFalse.items.length, total);
  const falseItem = byFalse.items.find((x) => x.citation_id === target.citation_id);
  assert.equal(falseItem.source_status.reachable, false);
  assert.equal(falseItem.source_status.label, UNREACHABLE_LABEL);
  assert.equal(falseItem.source_status.reason, null);
  assert.deepEqual(falseItem.snapshot, target.snapshot);

  const byString = await exportResearchDataset(research, {
    now: FIXED_NOW,
    checkReference: (c) => (c.citation_id === target.citation_id ? "源站返回 404" : true),
  });
  const stringItem = byString.items.find((x) => x.citation_id === target.citation_id);
  assert.ok(stringItem.source_status.label.includes(UNREACHABLE_LABEL));
  assert.equal(stringItem.source_status.reason, "源站返回 404");

  const byThrow = await exportResearchDataset(research, {
    now: FIXED_NOW,
    checkReference: (c) => {
      if (c.citation_id === target.citation_id) throw new Error("网关超时");
      return true;
    },
  });
  assert.equal(byThrow.items.length, total);
  const thrownItem = byThrow.items.find((x) => x.citation_id === target.citation_id);
  assert.equal(thrownItem.source_status.reachable, false);
  assert.match(String(thrownItem.source_status.reason), /可达性校验失败：网关超时/);
  assert.deepEqual(thrownItem.snapshot, target.snapshot);
});

test("缺出处字段的引用拒绝导出并点名缺项（不编造出处、不导出残条）", async () => {
  const noItemId = clone(FIXTURE);
  delete noItemId.citations[0].item_id;
  await assert.rejects(
    exportResearchDataset(noItemId, { now: FIXED_NOW }),
    (err) =>
      err instanceof ResearchDatasetExportError &&
      err.code === "PROVENANCE_INCOMPLETE" &&
      err.index === 1 &&
      err.missing.includes("item_id") &&
      /缺出处字段：item_id/.test(err.message),
  );

  const noFetchedAt = clone(FIXTURE);
  delete noFetchedAt.citations[0].fetched_at;
  await assert.rejects(
    exportResearchDataset(noFetchedAt, { now: FIXED_NOW }),
    (err) => err.code === "PROVENANCE_INCOMPLETE" && err.missing.includes("fetched_at"),
  );

  const noSource = clone(FIXTURE);
  delete noSource.citations[0].source;
  await assert.rejects(
    exportResearchDataset(noSource, { now: FIXED_NOW }),
    (err) => err.code === "PROVENANCE_INCOMPLETE" && err.missing.includes("source"),
  );
});

test("政体指标缺 item_id 时按 指标:国家:年 派生确定性条目 id；信息流条目不派生", async () => {
  const research = clone(FIXTURE);
  const indicator = research.citations[3];
  delete indicator.item_id;
  const pack = await exportResearchDataset(research, { now: FIXED_NOW });
  const item = pack.items.find((x) => x.citation_id === indicator.citation_id);
  assert.equal(item.provenance.item_id, "v2x_polyarchy:EXA:2023");

  const stream = clone(FIXTURE);
  delete stream.citations[0].item_id;
  await assert.rejects(
    exportResearchDataset(stream, { now: FIXED_NOW }),
    (err) => err.code === "PROVENANCE_INCOMPLETE" && err.missing.includes("item_id"),
  );
});

test("缺快照或空快照拒绝导出", async () => {
  const missing = clone(FIXTURE);
  delete missing.citations[2].snapshot;
  await assert.rejects(
    exportResearchDataset(missing, { now: FIXED_NOW }),
    (err) => err instanceof ResearchDatasetExportError && err.code === "SNAPSHOT_MISSING" && err.index === 3,
  );
  const empty = clone(FIXTURE);
  empty.citations[2].snapshot = {};
  await assert.rejects(
    exportResearchDataset(empty, { now: FIXED_NOW }),
    (err) => err.code === "SNAPSHOT_MISSING",
  );
});

test("声明被引用数与 citations 数量不符拒绝导出（COUNT_MISMATCH）", async () => {
  const research = clone(FIXTURE);
  research.citation_count = 4;
  await assert.rejects(
    exportResearchDataset(research, { now: FIXED_NOW }),
    (err) =>
      err instanceof ResearchDatasetExportError &&
      err.code === "COUNT_MISMATCH" &&
      err.declared_referenced === 4 &&
      err.actual === 5,
  );
});

test("非法输入：缺 citations / 空引用 / 非对象条目 / 未知 kind / 非法时间", async () => {
  const cases = [null, {}, { citations: "nope" }, { citations: [] }];
  for (const bad of cases) {
    await assert.rejects(exportResearchDataset(bad, { now: FIXED_NOW }), (err) => err.code === "INVALID_RESEARCH");
  }
  const nullEntry = { citations: [null] };
  await assert.rejects(exportResearchDataset(nullEntry, { now: FIXED_NOW }), (err) => err.code === "INVALID_RESEARCH");

  const badKind = clone(FIXTURE);
  badKind.citations[0].kind = "podcast";
  await assert.rejects(
    exportResearchDataset(badKind, { now: FIXED_NOW }),
    (err) => err.code === "INVALID_RESEARCH" && /kind 不支持/.test(err.message),
  );
  await assert.rejects(
    exportResearchDataset(clone(FIXTURE), { now: "not-a-date" }),
    (err) => err.code === "INVALID_OPTIONS",
  );
});

test("快照与输入隔离：改写导出结果的 snapshot 不影响原引用输入", async () => {
  const research = clone(FIXTURE);
  const pack = await exportResearchDataset(research, { now: FIXED_NOW });
  pack.items[0].snapshot.title = "被改写";
  assert.notEqual(research.citations[0].snapshot.title, "被改写");
});

test("normalizeCitationKind 别名/推断/未知", () => {
  assert.equal(normalizeCitationKind({ kind: "stream-entry" }), "stream_entry");
  assert.equal(normalizeCitationKind({ kind: "Indicator" }), "regime_indicator");
  assert.equal(normalizeCitationKind({ kind: "podcast" }), null);
  assert.equal(normalizeCitationKind({ snapshot: { indicator: "v2x_polyarchy", year: 2023 } }), "regime_indicator");
  assert.equal(normalizeCitationKind({ snapshot: { title: "条目" } }), "stream_entry");
});

test("pickCitationProvenance 接受 provenance 嵌套与常见别名，不拿发布时刻冒充取数时间", () => {
  const p = pickCitationProvenance({
    provenance: { authority: "v-dem", stable_id: "v2x_polyarchy:EXA:2023", retrievedAt: "2026-12-06T12:20:00Z" },
    snapshot: { published_at: "2026-12-04T00:00:00Z" },
  });
  assert.deepEqual(p, {
    source: "v-dem",
    item_id: "v2x_polyarchy:EXA:2023",
    fetched_at: "2026-12-06T12:20:00Z",
  });
  const missingFetch = pickCitationProvenance({
    source: "cn-gov",
    item_id: "x",
    snapshot: { published_at: "2026-12-04T00:00:00Z" },
  });
  assert.equal(missingFetch.fetched_at, null, "快照里的 published_at 不是取数时间");
});

test("defaultCheckReference 尊重上游不可达标记，否则以出处三件套为基线", () => {
  const citation = clone(FIXTURE).citations[0];
  assert.equal(defaultCheckReference(citation).reachable, true);
  assert.equal(
    defaultCheckReference({ ...citation, source_status: { reachable: false, reason: "源站不可达" } }).reachable,
    false,
  );
  assert.equal(defaultCheckReference({ ...citation, source_status: { reachable: false, reason: "源站不可达" } }).reason, "源站不可达");
  const missing = defaultCheckReference({ ...citation, item_id: undefined });
  assert.equal(missing.reachable, false);
  assert.match(missing.reason, /缺少出处字段/);
});

test("renderResearchDataset 拒绝未知格式与缺 items 的数据包", () => {
  assert.throws(
    () => renderResearchDataset({ items: [] }, "pdf"),
    (err) => err instanceof ResearchDatasetExportError && err.code === "UNSUPPORTED_FORMAT",
  );
  assert.throws(
    () => renderResearchDataset({}, "markdown"),
    (err) => err.code === "INVALID_PACKAGE",
  );
});