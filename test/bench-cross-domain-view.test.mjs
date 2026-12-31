// bench 三域评测进度一表对比（product-blueprints/bench.yaml: us-bench-cross-domain-view）测试
// Run: node --test test/bench-cross-domain-view.test.mjs
//
// 验收场景：
//   acc-bench-cross-1  pipeline_list 批次含 domain 标识 → 取三域最近各一批，按
//                      domain 分组展示 score、n_passed、n_criteria；三域最新进度
//                      同屏可比，字段口径一致
//   acc-bench-cross-2  三域中某域暂无批次（如 gov 还没跑过）→ 渲染对比视图时该域
//                      显示「暂无批次」而非报错或空白，不阻塞其余两域的展示

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { REFUSALS, BenchProposalError } from "../lib/bench-proposal-client.js";
import {
  quarantineBatch,
  revokeBatchQuarantine,
} from "../lib/bench-batch-quarantine.js";
import {
  CROSS_DOMAIN_VIEW_SCHEMA,
  NO_BATCH_TEXT,
  PROGRESS_FIELDS,
  buildCrossDomainView,
  renderCrossDomainTable,
} from "../lib/bench-cross-domain-view.js";
import { crossDomainViewFromPipeline } from "../lib/bench-pipeline-client.js";
import {
  markBatchQuarantinedInStore,
  revokeBatchQuarantineInStore,
} from "../lib/bench-quarantine-store.js";
import { toolCrossDomainView } from "../server/bench-ops-mcp.js";

const FIXTURE = JSON.parse(
  fs.readFileSync(
    new URL("./fixtures/bench/pipeline-list-2026-12-27.json", import.meta.url),
    "utf8",
  ),
);
const LIVE_ROWS = FIXTURE.rows;

const TOKEN = "bench-mcp-token-for-tests-0123456789";
const BASE_ENV = {
  BENCH_MCP_URL: "https://mcp.test/zhiyantai/mcp",
  BENCH_MCP_TOKEN: TOKEN,
  FACET_CREDENTIALS_PATH: "/nonexistent/credentials.json",
  HOME: "/nonexistent-home",
};

/** Three-domain rows built on the real pipeline_list row shape. */
function progressRows() {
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
      // live domain_list key for 数据本体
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

function rowKeys(row) {
  return Object.keys(row).sort();
}

// ── acc-bench-cross-1: 三域最新各一批，同屏可比，字段口径一致 ────────────────

test("acc-bench-cross-1: 取三域最近各一批，按 domain 分组展示 score / n_passed / n_criteria", () => {
  const out = buildCrossDomainView(progressRows());
  assert.equal(out.schema, CROSS_DOMAIN_VIEW_SCHEMA);
  assert.deepEqual(out.fields, [...PROGRESS_FIELDS]);
  assert.deepEqual(
    out.rows.map((row) => row.domain),
    ["legal", "gov", "ontology"],
  );
  assert.deepEqual(
    out.rows.map((row) => row.label),
    ["法律", "政务", "数据本体"],
  );

  const legal = out.domains.legal;
  assert.equal(legal.has_batch, true);
  assert.equal(legal.status, "ready");
  assert.equal(legal.status_text, null);
  assert.equal(legal.batch_id, 14, "newest legal batch (2026-12-22), not id 11");
  assert.equal(legal.score, 0);
  assert.equal(legal.max_score, 2);
  assert.equal(legal.n_passed, 0);
  assert.equal(legal.n_criteria, 2);
  assert.equal(legal.pass_rate, 0);
  assert.equal(legal.score_rate, 0);
  assert.equal(legal.created_at, "2026-12-22T08:00:00Z");

  const gov = out.domains.gov;
  assert.equal(gov.batch_id, 12);
  assert.equal(gov.score, 4);
  assert.equal(gov.max_score, 5);
  assert.equal(gov.n_passed, 4);
  assert.equal(gov.n_criteria, 5);
  assert.equal(gov.pass_rate, 0.8);
  assert.equal(gov.score_rate, 0.8);

  const ontology = out.domains.ontology;
  assert.equal(ontology.batch_id, 13, "data-ontology canonicalised; newer than id 15");
  assert.equal(ontology.score, 3);
  assert.equal(ontology.max_score, 3);
  assert.equal(ontology.n_passed, 3);
  assert.equal(ontology.n_criteria, 3);
  assert.equal(ontology.pass_rate, 1);
  assert.equal(ontology.score_rate, 1);

  for (const row of out.rows) {
    for (const field of PROGRESS_FIELDS) {
      assert.ok(field in row, `${row.domain} missing field ${field}`);
    }
    assert.deepEqual(row.latest_batch.domain, row.domain);
    assert.equal(row.latest_batch.id, row.batch_id);
  }
  assert.deepEqual(out.covered_domains, ["legal", "gov", "ontology"]);
  assert.deepEqual(out.missing_domains, []);
  assert.equal(out.covered_count, 3);
  assert.equal(out.missing_count, 0);
  assert.equal(out.total_domains, 3);
  assert.equal(out.total_rows, 5);
});

test("acc-bench-cross-1: 三域行字段集合完全一致（字段口径一致）", () => {
  const full = buildCrossDomainView(progressRows());
  const missingGov = buildCrossDomainView(
    progressRows().filter((row) => row.domain !== "gov"),
  );
  const empty = buildCrossDomainView([]);

  for (const view of [full, missingGov, empty]) {
    const keys = view.rows.map(rowKeys);
    assert.equal(new Set(keys.map((k) => k.join("|"))).size, 1);
    for (const field of PROGRESS_FIELDS) {
      assert.ok(keys[0].includes(field), `row missing progress field ${field}`);
    }
  }
});

test("acc-bench-cross-2: 某域暂无批次显示「暂无批次」，不报错且不阻塞其余两域", () => {
  const rows = progressRows().filter((row) => row.domain !== "gov");
  const out = buildCrossDomainView(rows);

  const gov = out.domains.gov;
  assert.equal(gov.has_batch, false);
  assert.equal(gov.status, "no_batch");
  assert.equal(gov.status_text, NO_BATCH_TEXT);
  assert.equal(gov.status_text, "暂无批次");
  assert.equal(gov.latest_batch, null);
  for (const field of [
    "batch_id",
    "contract_type",
    "rubric_name",
    "score",
    "max_score",
    "n_passed",
    "n_criteria",
    "pass_rate",
    "score_rate",
    "created_at",
    "model_version",
    "prompt_fingerprint",
  ]) {
    assert.equal(gov[field], null, `missing gov.${field} must stay null`);
  }

  // 其余两域照常展示
  assert.equal(out.domains.legal.has_batch, true);
  assert.equal(out.domains.legal.batch_id, 14);
  assert.equal(out.domains.legal.n_passed, 0);
  assert.equal(out.domains.legal.n_criteria, 2);
  assert.equal(out.domains.ontology.has_batch, true);
  assert.equal(out.domains.ontology.batch_id, 13);
  assert.equal(out.domains.ontology.n_passed, 3);
  assert.equal(out.domains.ontology.n_criteria, 3);

  assert.deepEqual(out.covered_domains, ["legal", "ontology"]);
  assert.deepEqual(out.missing_domains, ["gov"]);
  assert.equal(out.covered_count, 2);
  assert.equal(out.missing_count, 1);

  const table = renderCrossDomainTable(out);
  assert.match(table, /\| 政务 \| 暂无批次 \|/);
  assert.match(table, /\| 法律 \| #14 sale \/ contract_sale_v2 \|/);
  assert.match(table, /\| 数据本体 \| #13 ontology \/ ontology_v1 \|/);
  assert.match(table, /\| 法律 \| .* \| 0\/2 \| 0 \| 2 \| 0% \| 0% \|/);
});

test("acc-bench-cross-2: 三域都无批次与空列表都不报错，全部显示「暂无批次」", () => {
  for (const rows of [LIVE_ROWS, []]) {
    const out = buildCrossDomainView(rows);
    assert.deepEqual(
      out.rows.map((row) => row.status_text),
      ["暂无批次", "暂无批次", "暂无批次"],
    );
    assert.deepEqual(out.missing_domains, ["legal", "gov", "ontology"]);
    assert.deepEqual(out.covered_domains, []);
    assert.equal(out.covered_count, 0);
    assert.equal(out.missing_count, 3);
  }
  const live = buildCrossDomainView(LIVE_ROWS);
  assert.equal(live.total_rows, 6);
  assert.equal(live.unassigned_count, 6, "live rows carry no domain — never guessed");
  assert.deepEqual(
    live.unassigned.map((row) => row.id),
    [6, 5, 4, 3, 2, 1],
  );
  const table = renderCrossDomainTable(live);
  assert.equal(table.match(/暂无批次/g)?.length, 3);
});

// ── 诚实边界：未知域/缺字段/派生比率 ─────────────────────────────────────────

test("未知 domain 与无 domain 行不猜进任何域，留在 unassigned 且不阻塞三域", () => {
  const out = buildCrossDomainView([
    ...progressRows(),
    { id: 90, domain: "finance", score: 9, max_score: 10, n_passed: 9, n_criteria: 10 },
    { id: 91, score: 5, max_score: 10, n_passed: 5, n_criteria: 10 },
  ]);
  assert.equal(out.unassigned_count, 2);
  assert.deepEqual(
    out.unassigned.map((row) => row.id),
    [91, 90],
  );
  assert.equal(out.domains.legal.batch_id, 14);
  assert.equal(out.covered_count, 3);
});

test("字段缺失如实为 null（不补 0），n_criteria=0 时 pass_rate 为 null，比率保留 6 位", () => {
  const out = buildCrossDomainView([
    {
      id: 31,
      domain: "legal",
      score: 1,
      max_score: 3,
      n_passed: 1,
      n_criteria: 3,
    },
    {
      id: 32,
      domain: "gov",
      score: 0,
      max_score: 1,
      n_passed: 0,
      n_criteria: 0,
    },
    { id: 33, domain: "ontology" },
  ]);
  const legal = out.domains.legal;
  assert.equal(legal.pass_rate, 0.333333);
  assert.equal(legal.score_rate, 0.333333);
  assert.equal(legal.model_version, null);
  assert.equal(legal.prompt_fingerprint, null);

  const gov = out.domains.gov;
  assert.equal(gov.pass_rate, null, "0/0 is unknown, not 0 or NaN");
  assert.equal(gov.score_rate, 0);

  const ontology = out.domains.ontology;
  for (const field of ["score", "max_score", "n_passed", "n_criteria", "pass_rate", "score_rate"]) {
    assert.equal(ontology[field], null);
  }
  assert.equal(ontology.has_batch, true, "batch exists even when metrics are missing");
  assert.equal(ontology.status, "ready");
});

test("非数组输入抛出 TypeError（不静默当空列表）", () => {
  assert.throws(
    () => buildCrossDomainView(null),
    (err) => err instanceof TypeError && /expects an array/.test(err.message),
  );
  assert.throws(
    () => buildCrossDomainView({ rows: [] }),
    (err) => err instanceof TypeError,
  );
  assert.throws(
    () => renderCrossDomainTable(null),
    (err) => err instanceof TypeError,
  );
});

// ── 与批次隔离联动（us-bench-batch-quarantine 上游）─────────────────────────

test("隔离的最新批次不进入最新进度（退到次新一批并注明），复核撤销后恢复", () => {
  const ledger = quarantineBatch([], {
    batchId: 14,
    reason: "rubric 配错：批次 14 明显离群",
    at: "2026-12-23T01:00:00Z",
  });
  const out = buildCrossDomainView(progressRows(), { quarantineLedger: ledger });
  const legal = out.domains.legal;
  assert.equal(legal.batch_id, 11, "latest legal #14 is quarantined → fall back to #11");
  assert.equal(legal.score, 1);
  assert.equal(legal.n_passed, 1);
  assert.equal(legal.n_criteria, 2);
  assert.equal(legal.pass_rate, 0.5);
  assert.equal(legal.excluded_quarantined.length, 1);
  assert.equal(legal.excluded_quarantined[0].batch_id, 14);
  assert.equal(legal.excluded_quarantined[0].reason, "rubric 配错：批次 14 明显离群");
  assert.match(legal.note, /法律域最新进度已排除隔离批次 #14/);
  assert.equal(out.excluded_quarantined_count, 1);
  assert.equal(out.domains.gov.batch_id, 12);
  assert.equal(out.domains.ontology.batch_id, 13);

  const reinstated = revokeBatchQuarantine(ledger, {
    batchId: 14,
    reason: "复核：样例集已换回正确版本",
    at: "2026-12-23T02:00:00Z",
  });
  const restored = buildCrossDomainView(progressRows(), {
    quarantineLedger: reinstated,
  });
  assert.equal(restored.domains.legal.batch_id, 14);
  assert.deepEqual(restored.domains.legal.excluded_quarantined, []);
  assert.equal(restored.domains.legal.note, null);
  assert.equal(restored.excluded_quarantined_count, 0);
});

test("某域全部批次被隔离时该域显示「暂无批次」并保留隔离说明，其余两域照常", () => {
  let ledger = quarantineBatch([], { batchId: 14, reason: "离群 A" });
  ledger = quarantineBatch(ledger, { batchId: 11, reason: "离群 B" });
  const out = buildCrossDomainView(progressRows(), { quarantineLedger: ledger });
  const legal = out.domains.legal;
  assert.equal(legal.has_batch, false);
  assert.equal(legal.status, "no_batch");
  assert.equal(legal.status_text, "暂无批次");
  assert.equal(legal.batch_id, null);
  assert.equal(legal.latest_batch, null);
  assert.equal(legal.excluded_quarantined.length, 2);
  assert.match(legal.note, /#14/);
  assert.match(legal.note, /#11/);
  assert.equal(out.domains.gov.batch_id, 12);
  assert.equal(out.domains.ontology.batch_id, 13);
});

// ── pipeline 客户端 + bench-ops MCP 工具 ─────────────────────────────────────

function response(status, body, { headers = {}, contentType = "application/json" } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (contentType) map.set("content-type", contentType);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => map.get(String(name).toLowerCase()) ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function mcpTransport({ rows = progressRows() } = {}) {
  const sent = [];
  const transport = async (req) => {
    sent.push(req);
    const method = req.body?.method;
    if (method === "initialize") {
      return response(
        200,
        {
          jsonrpc: "2.0",
          id: req.body.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            serverInfo: { name: "zhiyantai", version: "1" },
          },
        },
        { headers: { "mcp-session-id": "sess-1" } },
      );
    }
    if (method === "notifications/initialized") {
      return response(202, "", { contentType: null });
    }
    if (method === "tools/call") {
      return response(200, {
        jsonrpc: "2.0",
        id: req.body.id,
        result: { content: [{ type: "text", text: JSON.stringify(rows) }] },
      });
    }
    throw new Error(`unexpected method ${method}`);
  };
  return { sent, transport };
}

test("crossDomainViewFromPipeline 走 MCP 握手取 pipeline_list 并产出三域对比", async () => {
  const { sent, transport } = mcpTransport();
  const out = await crossDomainViewFromPipeline({ limit: 7 }, { env: BASE_ENV, transport });
  assert.equal(sent.length, 3);
  assert.equal(sent[2].body.params.name, "pipeline_list");
  assert.deepEqual(sent[2].body.params.arguments, { limit: 7 });
  assert.deepEqual(
    out.rows.map((row) => row.batch_id),
    [14, 12, 13],
  );
  assert.equal(out.domains.legal.n_criteria, 2);
});

test("bench_cross_domain_view 工具：三域对比 JSON、缺域「暂无批次」、错误信封", async () => {
  const { transport } = mcpTransport();
  const ok = await toolCrossDomainView({}, { env: BASE_ENV, transport });
  assert.equal(ok.isError, undefined);
  const parsed = JSON.parse(ok.content[0].text);
  assert.equal(parsed.schema, CROSS_DOMAIN_VIEW_SCHEMA);
  assert.deepEqual(
    parsed.rows.map((row) => row.domain),
    ["legal", "gov", "ontology"],
  );
  assert.deepEqual(
    parsed.rows.map((row) => row.score),
    [0, 4, 3],
  );
  assert.deepEqual(
    parsed.rows.map((row) => row.n_passed),
    [0, 4, 3],
  );
  assert.deepEqual(
    parsed.rows.map((row) => row.n_criteria),
    [2, 5, 3],
  );

  const { transport: missingGov } = mcpTransport({
    rows: progressRows().filter((row) => row.domain !== "gov"),
  });
  const partial = await toolCrossDomainView(
    { limit: 10 },
    { env: BASE_ENV, transport: missingGov },
  );
  assert.equal(partial.isError, undefined);
  const partialView = JSON.parse(partial.content[0].text);
  assert.equal(partialView.domains.gov.status, "no_batch");
  assert.equal(partialView.domains.gov.status_text, "暂无批次");
  assert.equal(partialView.domains.legal.batch_id, 14);
  assert.equal(partialView.domains.ontology.batch_id, 13);
  assert.deepEqual(partialView.missing_domains, ["gov"]);

  const { sent: sent2, transport: live } = mcpTransport({ rows: LIVE_ROWS });
  const attributed = await toolCrossDomainView(
    { default_domain: "legal" },
    { env: BASE_ENV, transport: live },
  );
  const attributedView = JSON.parse(attributed.content[0].text);
  assert.equal(sent2.length, 3);
  assert.equal(attributedView.domains.legal.batch_id, 6);
  assert.equal(attributedView.domains.legal.n_criteria, 0);
  assert.equal(attributedView.domains.legal.pass_rate, null);
  assert.equal(attributedView.domains.gov.status_text, "暂无批次");

  const { sent: sent3, transport: nope } = mcpTransport();
  const badLimit = await toolCrossDomainView({ limit: 0 }, { env: BASE_ENV, transport: nope });
  assert.equal(badLimit.isError, true);
  assert.match(badLimit.content[0].text, /limit must be a positive integer/);
  assert.equal(sent3.length, 0);

  const noToken = await toolCrossDomainView(
    {},
    {
      env: {
        BENCH_MCP_URL: BASE_ENV.BENCH_MCP_URL,
        HOME: "/nonexistent-home",
        FACET_CREDENTIALS_PATH: "/nonexistent/x.json",
      },
      transport: nope,
    },
  );
  assert.equal(noToken.isError, true);
  assert.match(noToken.content[0].text, /BENCH_MCP_TOKEN/);
  assert.equal(sent3.length, 0);
});

test("bench_cross_domain_view 读取持久化隔离账本：隔离最新批次被跳过并注明，撤销恢复", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-cross-domain-"));
  try {
    const ledgerPath = path.join(tmp, "quarantine.json");
    const { transport } = mcpTransport();
    markBatchQuarantinedInStore(
      { batchId: 14, reason: "离群：rubric 配错", at: "2026-12-23T03:00:00Z" },
      { path: ledgerPath },
    );
    const quarantined = await toolCrossDomainView(
      {},
      { env: BASE_ENV, transport, ledgerPath },
    );
    assert.equal(quarantined.isError, undefined);
    const view = JSON.parse(quarantined.content[0].text);
    assert.equal(view.domains.legal.batch_id, 11);
    assert.equal(view.domains.legal.excluded_quarantined[0].batch_id, 14);
    assert.match(view.domains.legal.note, /离群：rubric 配错/);

    revokeBatchQuarantineInStore(
      { batchId: 14, reason: "复核：样例集已换回", at: "2026-12-23T04:00:00Z" },
      { path: ledgerPath },
    );
    const restored = await toolCrossDomainView(
      {},
      { env: BASE_ENV, transport, ledgerPath },
    );
    const restoredView = JSON.parse(restored.content[0].text);
    assert.equal(restoredView.domains.legal.batch_id, 14);
    assert.equal(restoredView.domains.legal.note, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("pipeline 客户端错误仍按既有类型暴露（凭据缺失 / 非法 limit）", async () => {
  const { sent, transport } = mcpTransport();
  await assert.rejects(
    () =>
      crossDomainViewFromPipeline(
        { limit: "abc" },
        { env: BASE_ENV, transport },
      ),
    (err) => err instanceof BenchProposalError && err.kind === REFUSALS.CONFIG,
  );
  assert.equal(sent.length, 0);
});