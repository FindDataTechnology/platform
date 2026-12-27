// bench pipeline_list MCP 客户端 + bench_batch_list 工具测试
// Run: node --test test/bench-pipeline-client.test.mjs
//
// 覆盖 us-bench-batch-list 的数据入口（acc-bench-batch-1/2）：
//   • 缺凭据在发请求前拒绝，并点名 BENCH_MCP_TOKEN；
//   • streamable-HTTP 握手（initialize → notifications/initialized → tools/call）
//     带 Bearer 与会话号，SSE 与 JSON 两种响应都能解析；
//   • pipeline_list 真实落盘形状（structuredContent.result）与三域分组贯通；
//   • 非法 domain/limit 在开连接前拒绝；
//   • bench-ops-mcp 的 bench_batch_list 工具返回机读 JSON / 错误信封。

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { REFUSALS, BenchProposalError } from "../lib/bench-proposal-client.js";
import {
  DEFAULT_BENCH_MCP_URL,
  fetchPipelineList,
  listPipelineBatches,
  resolveBenchMcpConfig,
} from "../lib/bench-pipeline-client.js";
import { toolBatchList } from "../server/bench-ops-mcp.js";

const FIXTURE = JSON.parse(
  readFileSync(
    new URL("./fixtures/bench/pipeline-list-2026-12-27.json", import.meta.url),
    "utf8",
  ),
);
const TOKEN = "bench-mcp-token-for-tests-0123456789";
const BASE_ENV = {
  BENCH_MCP_URL: "https://mcp.test/zhiyantai/mcp",
  BENCH_MCP_TOKEN: TOKEN,
  FACET_CREDENTIALS_PATH: "/nonexistent/credentials.json",
  HOME: "/nonexistent-home",
};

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

const THREE_DOMAIN_ROWS = [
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
    domain: "data-ontology",
    created_at: "2026-12-19T08:00:00Z",
  },
  {
    id: 99,
    contract_type: "sale",
    rubric_name: "contract_sale_v2",
    score: 0,
    max_score: 1,
    n_passed: 0,
    n_criteria: 1,
    created_at: "2026-12-22T08:00:00Z",
  },
];

/** Scripted MCP transport: dispatches by JSON-RPC method, records every request. */
function mcpTransport({ rows = THREE_DOMAIN_ROWS, shape = "content", failWith = null } = {}) {
  const sent = [];
  const transport = async (req) => {
    sent.push(req);
    if (failWith) return failWith(req);
    const method = req.body?.method;
    if (method === "initialize") {
      return response(
        200,
        { jsonrpc: "2.0", id: req.body.id, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "zhiyantai", version: "1" } } },
        { headers: { "mcp-session-id": "sess-1" } },
      );
    }
    if (method === "notifications/initialized") {
      return response(202, "", { contentType: null });
    }
    if (method === "tools/call") {
      const result =
        shape === "structured"
          ? { structuredContent: { result: rows } }
          : { content: [{ type: "text", text: JSON.stringify(rows) }] };
      if (shape === "sse") {
        const doc = { jsonrpc: "2.0", id: req.body.id, result };
        return response(200, `event: message\ndata: ${JSON.stringify(doc)}\n\n`, {
          contentType: "text/event-stream",
        });
      }
      return response(200, { jsonrpc: "2.0", id: req.body.id, result });
    }
    throw new Error(`unexpected method ${method}`);
  };
  return { sent, transport };
}

// ── config ───────────────────────────────────────────────────────────────────

test("缺 token 在发请求前拒绝，点名 BENCH_MCP_TOKEN", async () => {
  assert.throws(
    () => resolveBenchMcpConfig({ FACET_CREDENTIALS_PATH: "/nonexistent/x.json", HOME: "/nonexistent-home" }),
    (err) => err instanceof BenchProposalError && err.kind === REFUSALS.CONFIG && /BENCH_MCP_TOKEN/.test(err.message),
  );
  const { sent, transport } = mcpTransport();
  await assert.rejects(
    () => listPipelineBatches({}, { env: { HOME: "/nonexistent-home", FACET_CREDENTIALS_PATH: "/nonexistent/x.json" }, transport }),
    (err) => err.kind === REFUSALS.CONFIG && /BENCH_MCP_TOKEN/.test(err.message),
  );
  assert.equal(sent.length, 0, "a config refusal must not open a connection");
});

test("默认 URL 是市场目录登记的 zhiyantai 网关地址，可被 BENCH_MCP_URL 覆盖", () => {
  const cfg = resolveBenchMcpConfig({ BENCH_MCP_TOKEN: "x".repeat(12) });
  assert.equal(cfg.url, DEFAULT_BENCH_MCP_URL);
  assert.equal(cfg.url, "https://mcp.finddatatech.cloud/zhiyantai/mcp");
  const override = resolveBenchMcpConfig({ BENCH_MCP_TOKEN: "x".repeat(12), BENCH_MCP_URL: "https://other.test/mcp" });
  assert.equal(override.url, "https://other.test/mcp");
});

// ── MCP handshake + response parsing ─────────────────────────────────────────

test("pipeline_list 走完整 MCP 握手：Bearer、会话号、limit，SSE 结果解析", async () => {
  const { sent, transport } = mcpTransport({ shape: "sse" });
  const out = await listPipelineBatches({ limit: 7 }, { env: BASE_ENV, transport });

  assert.equal(sent.length, 3);
  for (const req of sent) {
    assert.equal(req.url, BASE_ENV.BENCH_MCP_URL);
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
  }
  assert.equal(sent[0].body.method, "initialize");
  assert.equal(sent[1].body.method, "notifications/initialized");
  assert.equal(sent[1].headers["mcp-session-id"], "sess-1");
  assert.equal(sent[2].body.method, "tools/call");
  assert.equal(sent[2].headers["mcp-session-id"], "sess-1");
  assert.equal(sent[2].body.params.name, "pipeline_list");
  assert.deepEqual(sent[2].body.params.arguments, { limit: 7 });

  assert.deepEqual(out.groups.map((g) => g.domain), ["legal", "gov", "ontology"]);
  assert.deepEqual(out.groups.map((g) => g.count), [1, 1, 1]);
  assert.equal(out.total, 3);
  assert.equal(out.unassigned.length, 1);
  assert.equal(out.unassigned[0].id, 99);
  assert.equal(out.groups[2].batches[0].domain, "ontology", "data-ontology canonicalised");
});

test("真实 pipeline_list 回执形状（structuredContent.result）+ defaultDomain 归属", async () => {
  const { sent, transport } = mcpTransport({ rows: FIXTURE.rows, shape: "structured" });
  const out = await listPipelineBatches({ defaultDomain: "legal" }, { env: BASE_ENV, transport });
  assert.deepEqual(sent[2].body.params.arguments, { limit: 20 });
  assert.equal(out.groups[0].domain, "legal");
  assert.equal(out.groups[0].count, 6);
  assert.deepEqual(out.groups[0].batches.map((b) => b.id), [6, 5, 4, 3, 2, 1]);
  assert.equal(out.groups[0].batches[0].contract_type, "sale");
  assert.equal(out.groups[0].batches[0].rubric_name, "contract_sale_v2");
  assert.equal(out.unassigned.length, 0);

  const raw = await fetchPipelineList({ limit: 20 }, { env: BASE_ENV, transport });
  assert.equal(raw.length, 6);
  assert.equal(raw[0].id, 6);
});

test("按 domain 筛选在客户端贯通（legal / gov / ontology）", async () => {
  const { transport } = mcpTransport();
  for (const [domain, expectedIds] of [
    ["legal", [11]],
    ["gov", [12]],
    ["ontology", [13]],
  ]) {
    const out = await listPipelineBatches({ domain }, { env: BASE_ENV, transport });
    assert.equal(out.domain_filter, domain);
    assert.deepEqual(out.batches.map((b) => b.id), expectedIds);
  }
});

test("非法 domain / limit 在开连接前拒绝", async () => {
  const { sent, transport } = mcpTransport();
  await assert.rejects(
    () => listPipelineBatches({ domain: "finance" }, { env: BASE_ENV, transport }),
    (err) => err instanceof RangeError && /legal \/ gov \/ ontology/.test(err.message),
  );
  await assert.rejects(
    () => listPipelineBatches({ limit: 0 }, { env: BASE_ENV, transport }),
    (err) => err instanceof BenchProposalError && err.kind === REFUSALS.CONFIG,
  );
  await assert.rejects(
    () => listPipelineBatches({ limit: "abc" }, { env: BASE_ENV, transport }),
    (err) => err instanceof BenchProposalError && /limit must be a positive integer/.test(err.message),
  );
  assert.equal(sent.length, 0);
});

// ── refusals ─────────────────────────────────────────────────────────────────

test("MCP 401 归类 auth，且消息里绝不泄露 token", async () => {
  const { transport } = mcpTransport({ failWith: () => response(401, "unauthorized") });
  await assert.rejects(
    () => listPipelineBatches({}, { env: BASE_ENV, transport }),
    (err) => {
      assert.equal(err instanceof BenchProposalError, true);
      assert.equal(err.kind, REFUSALS.AUTH);
      assert.equal(err.message.includes(TOKEN), false);
      return true;
    },
  );
});

test("工具 isError 与空/怪形状都不伪装成空列表", async () => {
  const { transport: toolError } = mcpTransport({
    failWith: (req) =>
      req.body?.method === "tools/call"
        ? response(200, { jsonrpc: "2.0", id: req.body.id, result: { isError: true, content: [{ type: "text", text: "pipeline down" }] } })
        : req.body?.method === "initialize"
          ? response(200, { jsonrpc: "2.0", id: req.body.id, result: {} }, { headers: { "mcp-session-id": "s" } })
          : response(202, "", { contentType: null }),
  });
  await assert.rejects(
    () => listPipelineBatches({}, { env: BASE_ENV, transport: toolError }),
    (err) => err instanceof BenchProposalError && /pipeline down/.test(err.message),
  );

  const { transport: weird } = mcpTransport({ rows: { nope: true } });
  await assert.rejects(
    () => listPipelineBatches({}, { env: BASE_ENV, transport: weird }),
    (err) => err instanceof BenchProposalError && /not a list of batches/.test(err.message),
  );
});

// ── bench-ops-mcp tool ───────────────────────────────────────────────────────

test("bench_batch_list 工具返回机读 JSON，并按 domain 分组/筛选", async () => {
  const { transport } = mcpTransport();
  const out = await toolBatchList({}, { env: BASE_ENV, transport });
  assert.equal(out.isError, undefined);
  const parsed = JSON.parse(out.content[0].text);
  assert.deepEqual(parsed.groups.map((g) => g.count), [1, 1, 1]);

  const filtered = await toolBatchList({ domain: "gov" }, { env: BASE_ENV, transport });
  const body = JSON.parse(filtered.content[0].text);
  assert.equal(body.domain_filter, "gov");
  assert.deepEqual(body.batches.map((b) => b.id), [12]);
});

test("bench_batch_list 的错误是结构化信封（坏 domain / 缺凭据）", async () => {
  const { sent, transport } = mcpTransport();
  const bad = await toolBatchList({ domain: "finance" }, { env: BASE_ENV, transport });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /unknown bench domain filter/);
  assert.equal(sent.length, 0);

  const noToken = await toolBatchList(
    {},
    { env: { BENCH_MCP_URL: BASE_ENV.BENCH_MCP_URL, HOME: "/nonexistent-home", FACET_CREDENTIALS_PATH: "/nonexistent/x.json" }, transport },
  );
  assert.equal(noToken.isError, true);
  assert.match(noToken.content[0].text, /BENCH_MCP_TOKEN/);
});
test("bench_batch_list 保留行内口径字段（模型版本 + 提示词指纹），缺失如实为 null", async () => {
  const rows = [
    {
      ...THREE_DOMAIN_ROWS[0],
      id: 21,
      model_version: "claude-sonnet-4-5-20250929",
      prompt_fingerprint: `sha256:${"9".repeat(64)}`,
    },
    { ...THREE_DOMAIN_ROWS[1], id: 22 },
  ];
  const { transport } = mcpTransport({ rows });
  const out = await toolBatchList({}, { env: BASE_ENV, transport });
  assert.equal(out.isError, undefined);
  const parsed = JSON.parse(out.content[0].text);
  assert.equal(parsed.batches.length, 2);
  const withProvenance = parsed.batches.find((b) => b.id === 21);
  const withoutProvenance = parsed.batches.find((b) => b.id === 22);
  assert.equal(withProvenance.model_version, "claude-sonnet-4-5-20250929");
  assert.equal(withProvenance.prompt_fingerprint, "9".repeat(64));
  assert.equal(withoutProvenance.model_version, null);
  assert.equal(withoutProvenance.prompt_fingerprint, null);
  assert.ok(parsed.fields.includes("model_version"));
  assert.ok(parsed.fields.includes("prompt_fingerprint"));
});
