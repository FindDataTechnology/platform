// bench 三域评测批次列表（product-blueprints/bench.yaml: us-bench-batch-list）纯函数测试
// Run: node --test test/bench-batch-list.test.mjs
//
// 验收场景：
//   acc-bench-batch-1  调 pipeline_list → 按时间倒序的批次列表，每条含 id、
//                      contract_type、rubric_name、score、max_score、n_passed、
//                      n_criteria、domain 标识
//   acc-bench-batch-2  按 domain=legal / gov / ontology 筛选 → 三域批次各自分组
//                      可见，字段口径一致
//
// 夹具形状来自 2026-12-27 实读知验台 MCP pipeline_list（6 条 sale 合同批次，
// 无 domain 字段；原样保存在 fixtures/bench/pipeline-list-2026-12-27.json）。
// 目标行为带 domain 的三域夹具在此基础上派生。

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  BATCH_FIELDS,
  BATCH_LIST_SCHEMA,
  BENCH_DOMAINS,
  REQUIRED_BATCH_FIELDS,
  canonicalDomain,
  filterBatchesByDomain,
  listBatchGroups,
  normalizeBatchRow,
  normalizeDomainFilter,
  sortBatchesNewestFirst,
} from "../lib/bench-batch-list.js";

const FIXTURE = JSON.parse(
  readFileSync(
    new URL("./fixtures/bench/pipeline-list-2026-12-27.json", import.meta.url),
    "utf8",
  ),
);
const LIVE_ROWS = FIXTURE.rows;

/** A three-domain sample built on the real pipeline_list row shape. */
function threeDomainRows() {
  return [
    {
      id: 11,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 1,
      max_score: 2,
      n_passed: 1,
      n_criteria: 2,
      domain: "legal",
      created_at: "2026-12-20T08:00:00Z",
    },
    {
      id: 12,
      contract_type: "gov-doc",
      rubric_name: "gov_doc_v1",
      score: 4,
      max_score: 5,
      n_passed: 4,
      n_criteria: 5,
      domain: "gov",
      created_at: "2026-12-21T08:00:00Z",
    },
    {
      id: 13,
      contract_type: "ontology",
      rubric_name: "ontology_v1",
      score: 3,
      max_score: 3,
      n_passed: 3,
      n_criteria: 3,
      // live domain_list key for the 数据本体 domain
      domain: "data-ontology",
      created_at: "2026-12-19T08:00:00Z",
    },
    {
      id: 14,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 0,
      max_score: 2,
      n_passed: 0,
      n_criteria: 2,
      domain: "legal",
      created_at: "2026-12-22T08:00:00Z",
    },
    {
      id: 15,
      contract_type: "ontology",
      rubric_name: "ontology_v2",
      score: 2,
      max_score: 2,
      n_passed: 2,
      n_criteria: 2,
      domain: "ontology",
      created_at: "2026-12-18T08:00:00Z",
    },
  ];
}

// ── acc-bench-batch-1: 反时序列出，字段齐全 ─────────────────────────────────

test("实读 pipeline_list 六条：按时间倒序，字段口径一致，无 domain 不猜域", () => {
  const out = listBatchGroups(LIVE_ROWS);
  assert.equal(out.schema, BATCH_LIST_SCHEMA);
  assert.deepEqual(out.fields, [...BATCH_FIELDS]);
  assert.equal(out.total, 0, "live rows carry no domain, so none are assigned to a group");
  assert.equal(out.unassigned.length, LIVE_ROWS.length);
  assert.deepEqual(
    out.unassigned.map((b) => b.id),
    [6, 5, 4, 3, 2, 1],
    "newest first (id desc / created_at desc)",
  );
  for (const batch of out.unassigned) {
    assert.deepEqual(Object.keys(batch).sort(), [...BATCH_FIELDS].sort());
    for (const field of REQUIRED_BATCH_FIELDS) {
      assert.ok(field in batch, `missing required field ${field}`);
    }
    assert.equal(batch.contract_type, "sale");
    assert.equal(batch.rubric_name, "contract_sale_v2");
    assert.equal(typeof batch.max_score, "number");
    assert.equal(batch.domain, null, "a missing domain is never guessed");
  }
  // Three canonical groups stay visible (empty) so coverage is unambiguous.
  assert.deepEqual(out.groups.map((g) => g.domain), [...BENCH_DOMAINS]);
  assert.deepEqual(out.groups.map((g) => g.count), [0, 0, 0]);
  assert.equal(out.groups.every((g) => g.covered === false), true);
});

test("带 domain 的批次跨域混合输入 → 全局按时间倒序，每行含全部字段", () => {
  const rows = threeDomainRows();
  const out = listBatchGroups(rows);
  assert.deepEqual(
    out.batches.map((b) => b.id),
    [14, 12, 11, 13, 15],
    "2026-12-22 → 21 → 20 → 19 → 18",
  );
  assert.equal(out.total, 5);
  for (const batch of out.batches) {
    assert.deepEqual(Object.keys(batch).sort(), [...BATCH_FIELDS].sort());
    assert.ok(BENCH_DOMAINS.includes(batch.domain));
  }
  const first = out.batches[0];
  assert.equal(first.id, 14);
  assert.equal(first.contract_type, "sale");
  assert.equal(first.rubric_name, "contract_sale_v2");
  assert.equal(first.score, 0, "zero score is preserved, not dropped");
  assert.equal(first.max_score, 2);
  assert.equal(first.n_passed, 0);
  assert.equal(first.n_criteria, 2);
  assert.equal(first.domain, "legal");
});

test("defaultDomain 只作显式归属，不覆盖行内已有 domain", () => {
  const out = listBatchGroups(LIVE_ROWS, { defaultDomain: "legal" });
  assert.equal(out.total, 6);
  assert.equal(out.unassigned.length, 0);
  assert.equal(out.groups[0].domain, "legal");
  assert.equal(out.groups[0].count, 6);
  assert.equal(out.groups[0].covered, true);
  assert.equal(out.groups[0].batches[0].id, 6);
  assert.equal(out.groups[0].latest_id, 6);

  const mixed = listBatchGroups(
    [
      { id: 1, domain: "gov", created_at: "2026-12-01T00:00:00Z" },
      { id: 2, created_at: "2026-12-02T00:00:00Z" },
    ],
    { defaultDomain: "legal" },
  );
  assert.equal(mixed.groups.find((g) => g.domain === "gov").count, 1);
  assert.equal(mixed.groups.find((g) => g.domain === "legal").count, 1);
});

test("时间解析不了不是错误：无日期排在有日期之后，按 id 倒序", () => {
  const rows = [
    { id: 2, domain: "legal", created_at: "not-a-date" },
    { id: 9, domain: "legal", created_at: "2026-12-01T00:00:00Z" },
    { id: 5, domain: "legal", created_at: null },
  ];
  assert.deepEqual(
    sortBatchesNewestFirst(rows.map((r) => normalizeBatchRow(r))).map((r) => r.id),
    [9, 5, 2],
  );
});

// ── acc-bench-batch-2: 三域分组 + 按域筛选 + 字段口径一致 ───────────────────

test("三域各自分组可见：顺序 legal/gov/ontology，字段口径一致，覆盖可算", () => {
  const out = listBatchGroups(threeDomainRows());
  assert.deepEqual(out.groups.map((g) => g.domain), ["legal", "gov", "ontology"]);
  assert.deepEqual(out.groups.map((g) => g.count), [2, 1, 2]);
  assert.deepEqual(out.groups.map((g) => g.covered), [true, true, true]);
  assert.deepEqual(
    out.groups.map((g) => g.label),
    ["法律", "政务", "数据本体"],
  );
  for (const group of out.groups) {
    assert.deepEqual(group.fields, [...BATCH_FIELDS]);
    for (const batch of group.batches) {
      assert.equal(batch.domain, group.domain);
      assert.deepEqual(Object.keys(batch).sort(), [...BATCH_FIELDS].sort());
    }
  }
  // latest_* mirrors the newest-first ordering within the group.
  const legal = out.groups[0];
  assert.equal(legal.latest_id, 14);
  assert.equal(legal.latest_at, "2026-12-22T08:00:00Z");
  assert.deepEqual(
    legal.batches.map((b) => b.id),
    [14, 11],
  );
  assert.deepEqual(out.coverage, {
    total: 5,
    assigned: 5,
    unassigned: 0,
    by_domain: { legal: 2, gov: 1, ontology: 2 },
  });
  assert.equal(out.groups.reduce((n, g) => n + g.count, 0), out.total);
});

test("按 domain=legal / gov / ontology 筛选：只留该域批次，字段口径不变", () => {
  const rows = threeDomainRows();
  const expected = { legal: [14, 11], gov: [12], ontology: [13, 15] };
  for (const domain of ["legal", "gov", "ontology"]) {
    const out = listBatchGroups(rows, { domain });
    assert.equal(out.domain_filter, domain);
    assert.deepEqual(
      out.batches.map((b) => b.id),
      expected[domain],
      `${domain} keeps newest-first order`,
    );
    assert.equal(out.total, expected[domain].length);
    assert.equal(out.unassigned.length, 0);
    assert.deepEqual(out.groups.map((g) => g.domain), ["legal", "gov", "ontology"]);
    const selected = out.groups.find((g) => g.domain === domain);
    assert.equal(selected.count, expected[domain].length);
    for (const other of out.groups.filter((g) => g.domain !== domain)) {
      assert.equal(other.count, 0, "other domains are not mixed into a filtered view");
    }
    for (const batch of out.batches) {
      assert.equal(batch.domain, domain);
      assert.deepEqual(Object.keys(batch).sort(), [...BATCH_FIELDS].sort());
    }
  }
  // The live domain key alias resolves to the story's filter vocabulary.
  assert.deepEqual(
    listBatchGroups(rows, { domain: "data-ontology" }).batches.map((b) => b.id),
    expected.ontology,
  );
  assert.deepEqual(
    filterBatchesByDomain(rows, "gov").map((b) => b.id),
    expected.gov,
  );
  assert.deepEqual(
    filterBatchesByDomain(rows, "ontology").map((b) => b.id),
    expected.ontology,
  );
});

test("未归属行与筛选互不混淆；全部/空筛选语义明确", () => {
  const rows = [
    ...threeDomainRows(),
    { id: 99, contract_type: "sale", rubric_name: "contract_sale_v2", created_at: "2026-12-23T00:00:00Z" },
  ];
  const all = listBatchGroups(rows);
  assert.equal(all.total, 5);
  assert.equal(all.unassigned.length, 1);
  assert.equal(all.unassigned[0].id, 99);
  assert.equal(all.unassigned[0].domain, null);
  assert.equal(all.coverage.total, 6);
  assert.equal(all.coverage.assigned, 5);
  assert.equal(all.coverage.unassigned, 1);
  assert.deepEqual(all.coverage.by_domain, { legal: 2, gov: 1, ontology: 2 });

  const filtered = listBatchGroups(rows, { domain: "legal" });
  assert.equal(filtered.unassigned.length, 0, "unassigned rows do not match a domain filter");
  assert.deepEqual(filtered.batches.map((b) => b.id), [14, 11]);

  assert.equal(normalizeDomainFilter(null), null);
  assert.equal(normalizeDomainFilter("all"), null);
  assert.equal(normalizeDomainFilter(""), null);
  assert.equal(normalizeDomainFilter("data-ontology"), "ontology");
  assert.equal(canonicalDomain("DATA-ONTOLOGY"), "ontology");
  assert.equal(canonicalDomain("finance"), null);
});

test("非法筛选/非法输入 fail-closed，不返回假空表", () => {
  assert.throws(
    () => listBatchGroups(threeDomainRows(), { domain: "finance" }),
    (err) => err instanceof RangeError && /legal \/ gov \/ ontology/.test(err.message),
  );
  assert.throws(() => filterBatchesByDomain(threeDomainRows(), null), RangeError);
  assert.throws(() => listBatchGroups("not-an-array"), TypeError);
  assert.throws(() => normalizeBatchRow(null), TypeError);
  assert.throws(() => normalizeBatchRow([]), TypeError);

  const empty = listBatchGroups([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.groups.length, 3);
  assert.deepEqual(empty.groups.map((g) => g.count), [0, 0, 0]);
  assert.deepEqual(empty.coverage.by_domain, { legal: 0, gov: 0, ontology: 0 });
});