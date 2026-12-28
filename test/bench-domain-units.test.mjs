// bench 按领域查看领域单元与指标覆盖（product-blueprints/bench.yaml:
// us-bench-domain-units）纯函数 + MCP 客户端 + bench-ops-mcp 工具测试
// Run: node --test test/bench-domain-units.test.mjs
//
// 验收场景：
//   acc-bench-units-1  domain_list 返回可用域清单（含 legal / gov / ontology）→
//                      以 bench 面身份调 domain_units(domain=legal) → 返回该域的
//                      声明列表，每条至少含 external_key、kind、tier、keys、
//                      display_columns
//   acc-bench-units-2  未登录或凭据失效 → 按网关鉴权拒绝，不返回评测数据
//
// 夹具来自 2026-12-28 实读知验台 MCP（domain_list / domain_units(legal, limit=50) /
// domain_units(data-ontology, kind=entity) / domain_context 三域），原样保存：
//   test/fixtures/bench/domain-list-2026-12-28.json
//   test/fixtures/bench/domain-units-legal-2026-12-28.json
//   test/fixtures/bench/domain-units-ontology-entities-2026-12-28.json
//   test/fixtures/bench/domain-context-2026-12-28.json

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { REFUSALS, BenchProposalError } from "../lib/bench-proposal-client.js";
import {
  DOMAIN_LIST_SCHEMA,
  DOMAIN_UNITS_SCHEMA,
  REQUIRED_UNIT_FIELDS,
  UNIT_FIELDS,
  buildDomainListView,
  buildDomainUnitsView,
  normalizeDomainEntry,
  normalizeDomainUnit,
  normalizeUnitDomain,
  parseDeclarationKeysFromPreview,
  resolveDomainEntry,
} from "../lib/bench-domain-units.js";
import {
  domainListViewFromMcp,
  domainUnitsViewFromMcp,
  fetchDomainList,
  fetchDomainUnits,
} from "../lib/bench-pipeline-client.js";
import {
  toolDomainList,
  toolDomainUnits,
} from "../server/bench-ops-mcp.js";

const loadFixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/bench/${name}`, import.meta.url), "utf8"),
  );

const DOMAIN_LIST = loadFixture("domain-list-2026-12-28.json");
const LEGAL_UNITS = loadFixture("domain-units-legal-2026-12-28.json");
const ONTOLOGY_UNITS = loadFixture(
  "domain-units-ontology-entities-2026-12-28.json",
);
const CONTEXTS = loadFixture("domain-context-2026-12-28.json").contexts;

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

/** Scripted MCP transport: dispatches by JSON-RPC method + tool name. */
function mcpTransport({
  domainList = DOMAIN_LIST.rows,
  unitsByDomain = {
    legal: LEGAL_UNITS.rows,
    gov: [],
    "data-ontology": ONTOLOGY_UNITS.rows,
  },
  contexts = CONTEXTS,
  failTools = {},
  failWith = null,
} = {}) {
  const sent = [];
  const transport = async (req) => {
    sent.push(req);
    if (failWith) return failWith(req);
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
      const name = req.body.params.name;
      const args = req.body.params.arguments ?? {};
      if (failTools[name] === "http401") return response(401, "unauthorized");
      if (failTools[name] === "http500") return response(500, "boom");
      if (failTools[name] === "toolError") {
        return response(200, {
          jsonrpc: "2.0",
          id: req.body.id,
          result: {
            isError: true,
            content: [{ type: "text", text: `${name} down` }],
          },
        });
      }
      let payload;
      if (name === "domain_list") payload = domainList;
      else if (name === "domain_units") payload = unitsByDomain[args.domain] ?? [];
      else if (name === "domain_context") payload = contexts[args.domain] ?? {};
      else throw new Error(`unexpected tool ${name}`);
      const result =
        name === "domain_context"
          ? { structuredContent: payload }
          : { structuredContent: { result: payload } };
      return response(200, { jsonrpc: "2.0", id: req.body.id, result });
    }
    throw new Error(`unexpected method ${method}`);
  };
  return { sent, transport };
}

// ── acc-bench-units-1: domain_list 可用域清单 ──────────────────────────────

test("acc-bench-units-1: 实读 domain_list 含 legal / gov / ontology（本体活键 data-ontology），非评测域保留不猜", () => {
  const view = buildDomainListView(DOMAIN_LIST.rows);
  assert.equal(view.schema, DOMAIN_LIST_SCHEMA);
  assert.equal(view.count, 10);
  assert.deepEqual(view.available_domains, ["legal", "gov", "ontology"]);
  assert.deepEqual(view.missing_domains, []);
  assert.equal(view.covered_count, 3);
  assert.equal(view.total_domains, 3);

  const byDomain = Object.fromEntries(view.eval_domains.map((d) => [d.domain, d]));
  assert.deepEqual(
    {
      legal: [byDomain.legal.domain_key, byDomain.legal.name, byDomain.legal.available],
      gov: [byDomain.gov.domain_key, byDomain.gov.name, byDomain.gov.available],
      ontology: [
        byDomain.ontology.domain_key,
        byDomain.ontology.name,
        byDomain.ontology.available,
      ],
    },
    {
      legal: ["legal", "法律域", true],
      gov: ["gov", "政务公开", true],
      ontology: ["data-ontology", "数据本体域", true],
    },
  );
  assert.deepEqual(
    view.eval_domains.map((d) => d.label),
    ["法律", "政务", "数据本体"],
  );

  // 非评测域仍在清单里，canonical=null，不混进三域。
  const erp = view.domains.find((d) => d.key === "erp");
  assert.equal(erp.canonical, null);
  assert.equal(erp.is_eval, false);
  assert.equal(erp.label, "ERP 板块");
  assert.ok(view.domains.some((d) => d.key === "video-metrics" && d.canonical === null));
  for (const entry of view.domains) {
    assert.deepEqual(
      Object.keys(entry).sort(),
      ["canonical", "is_eval", "key", "label", "name", "parent_key", "path"].sort(),
    );
  }
});

test("domain_list 缺域时如实列 missing_domains，绝不猜成可用", () => {
  const view = buildDomainListView(
    DOMAIN_LIST.rows.filter((entry) => entry.key !== "data-ontology"),
  );
  assert.deepEqual(view.available_domains, ["legal", "gov"]);
  assert.deepEqual(view.missing_domains, ["ontology"]);
  const ontology = view.eval_domains.find((d) => d.domain === "ontology");
  assert.equal(ontology.available, false);
  assert.equal(ontology.domain_key, null);
  assert.equal(resolveDomainEntry(DOMAIN_LIST.rows, "ontology").key, "data-ontology");
  assert.equal(resolveDomainEntry(DOMAIN_LIST.rows, "data-ontology").key, "data-ontology");
  assert.equal(resolveDomainEntry(DOMAIN_LIST.rows, "finance"), null);
});

// ── acc-bench-units-1: domain_units(domain=legal) 实体/单元声明 ─────────────

test("acc-bench-units-1: 实读 domain_units(legal, limit=50) → 每条含 external_key / kind / tier / keys / display_columns", () => {
  const view = buildDomainUnitsView(LEGAL_UNITS.rows, {
    domain: "legal",
    domainKey: "legal",
    context: CONTEXTS.legal,
  });
  assert.equal(view.schema, DOMAIN_UNITS_SCHEMA);
  assert.equal(view.domain, "legal");
  assert.equal(view.domain_key, "legal");
  assert.equal(view.label, "法律");
  assert.deepEqual(view.fields, [...UNIT_FIELDS]);
  assert.deepEqual(view.required_fields, [...REQUIRED_UNIT_FIELDS]);
  assert.equal(view.count, 50);
  assert.equal(view.units.length, 50);

  for (const unit of view.units) {
    assert.deepEqual(Object.keys(unit).sort(), [...UNIT_FIELDS].sort());
    for (const field of REQUIRED_UNIT_FIELDS) {
      assert.ok(field in unit, `missing required field ${field}`);
    }
    assert.equal(typeof unit.external_key, "string");
    assert.ok(unit.external_key.length > 0);
    assert.equal(typeof unit.kind, "string");
    assert.equal(unit.tier, "raw");
    assert.equal(unit.domain, "legal");
    // 活 legal 行没有 keys / display_columns 声明：如实 null，不臆造。
    assert.equal(unit.keys, null);
    assert.equal(unit.display_columns, null);
    assert.equal(typeof unit.preview, "string");
    assert.ok(Number.isFinite(Date.parse(unit.updated_at)));
  }

  const coverage = view.coverage;
  assert.equal(coverage.returned, 50);
  assert.equal(
    Object.values(coverage.by_kind).reduce((sum, n) => sum + n, 0),
    50,
  );
  assert.deepEqual(coverage.by_tier, { raw: 50 });
  assert.equal(coverage.entity_count, 0);
  assert.equal(coverage.with_keys, 0);
  assert.equal(coverage.with_display_columns, 0);
  assert.equal(coverage.missing_keys, 50);
  assert.equal(coverage.missing_display_columns, 50);
  assert.equal(coverage.missing_required.keys, 50);
  assert.equal(coverage.missing_required.display_columns, 50);
  assert.equal(coverage.missing_required.external_key, 0);
  assert.equal(coverage.missing_required.kind, 0);
  assert.equal(coverage.missing_required.tier, 0);
  // domain_context 给出全域计数：单页 50 / 全域 5237 → truncated 如实为 true。
  assert.equal(coverage.domain_total, 5237);
  assert.equal(coverage.domain_by_kind.clause, 4986);
  assert.equal(coverage.truncated, true);
  assert.equal(coverage.scope, "returned_page");
  assert.equal(coverage.pending_proposals, 0);
  assert.equal(view.context.unit_total, 5237);

  assert.deepEqual(
    view.gaps.map((g) => g.field).sort(),
    ["display_columns", "keys"],
  );
  const keysGap = view.gaps.find((g) => g.field === "keys");
  assert.equal(keysGap.count, 50);
  assert.equal(keysGap.sample.length, 10);
  assert.equal(keysGap.sample[0], view.units[0].external_key);
});

test("acc-bench-units-1: data-ontology 实体声明从 preview 原文解析 keys / display_columns，不臆造", () => {
  const view = buildDomainUnitsView(ONTOLOGY_UNITS.rows, {
    domain: "ontology",
    domainKey: "data-ontology",
    context: CONTEXTS["data-ontology"],
  });
  assert.equal(view.domain, "ontology");
  assert.equal(view.domain_key, "data-ontology");
  assert.equal(view.label, "数据本体");
  assert.equal(view.count, 2);

  const [first, second] = view.units;
  assert.equal(first.external_key, "securities_industry_monitor");
  assert.equal(first.kind, "entity");
  assert.equal(first.tier, "silver");
  assert.deepEqual(first.keys, ["code", "metric", "period"]);
  assert.deepEqual(first.display_columns, ["code", "name", "metric", "period"]);
  assert.equal(second.external_key, "securities_company_financials");
  assert.equal(second.kind, "entity");
  assert.equal(second.tier, "silver");
  assert.deepEqual(second.keys, ["code", "item", "period"]);
  assert.deepEqual(second.display_columns, ["name", "label"]);

  assert.equal(view.coverage.entity_count, 2);
  assert.equal(view.coverage.with_keys, 2);
  assert.equal(view.coverage.with_display_columns, 2);
  assert.equal(view.coverage.missing_keys, 0);
  assert.equal(view.coverage.missing_display_columns, 0);
  assert.equal(view.coverage.domain_total, 3);
  assert.equal(view.coverage.truncated, true);
  assert.deepEqual(view.coverage.by_kind, { entity: 2 });
  assert.deepEqual(view.coverage.by_tier, { silver: 2 });
  assert.deepEqual(view.gaps, []);
});

test("显式 keys / display_columns 原样归一化；无声明标记的 preview 不解析出假值", () => {
  const explicit = normalizeDomainUnit(
    {
      external_key: "x",
      kind: "entity",
      tier: "silver",
      keys: ["a", "b"],
      display_columns: "c, d",
      preview: "没有声明标记的普通文本",
      updated_at: "2026-12-28T00:00:00Z",
    },
    { domain: "data-ontology" },
  );
  assert.deepEqual(explicit.keys, ["a", "b"]);
  assert.deepEqual(explicit.display_columns, ["c", "d"]);
  assert.equal(explicit.domain, "ontology");

  assert.deepEqual(parseDeclarationKeysFromPreview("普通条款文本"), {
    keys: null,
    display_columns: null,
  });
  assert.deepEqual(parseDeclarationKeysFromPreview("主键 (code, metric)；显示列 code, name。"), {
    keys: ["code", "metric"],
    display_columns: ["code", "name"],
  });
});

// ── 过滤 / 边界 / fail-closed ─────────────────────────────────────────────────

test("kind / query 过滤与 coverage 口径；无 context 时 domain_total 为 null 且 scope=returned_page", () => {
  const alignments = buildDomainUnitsView(LEGAL_UNITS.rows, {
    domain: "legal",
    kind: "standard-alignment",
  });
  assert.equal(alignments.count, 50);
  assert.equal(
    alignments.units.every((unit) => unit.kind === "standard-alignment"),
    true,
  );
  assert.equal(alignments.coverage.domain_total, null);
  assert.equal(alignments.coverage.truncated, null);
  assert.equal(alignments.coverage.scope, "returned_page");
  assert.equal(alignments.filters.kind, "standard-alignment");
  const noClauses = buildDomainUnitsView(LEGAL_UNITS.rows, {
    domain: "legal",
    kind: "clause",
  });
  assert.equal(noClauses.count, 0, "filtered page has no clauses even though the domain total does");

  const queried = buildDomainUnitsView(LEGAL_UNITS.rows, {
    domain: "legal",
    query: "行政许可法",
  });
  assert.ok(queried.count > 0);
  for (const unit of queried.units) {
    assert.match(
      `${unit.external_key} ${unit.preview}`.toLowerCase(),
      /行政许可法/,
    );
  }

  const empty = buildDomainUnitsView([], { domain: "gov" });
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.coverage.by_kind, {});
  assert.deepEqual(empty.gaps, []);
  assert.equal(empty.coverage.missing_keys, 0);
});

test("未知域 / 非法输入 fail-closed（不返回假空表）", () => {
  assert.equal(normalizeUnitDomain("legal"), "legal");
  assert.equal(normalizeUnitDomain("DATA-ONTOLOGY"), "ontology");
  assert.throws(
    () => normalizeUnitDomain("finance"),
    (err) => err instanceof RangeError && /legal \/ gov \/ ontology/.test(err.message),
  );
  assert.throws(() => normalizeUnitDomain(null), RangeError);
  assert.throws(() => buildDomainUnitsView(LEGAL_UNITS.rows, { domain: "erp" }), RangeError);
  assert.throws(() => buildDomainUnitsView("not-an-array", { domain: "legal" }), TypeError);
  assert.throws(() => buildDomainListView(null), TypeError);
  assert.throws(() => normalizeDomainEntry(null), TypeError);
  assert.throws(() => normalizeDomainUnit(null), TypeError);
  assert.throws(() => normalizeDomainUnit([]), TypeError);
});

// ── MCP 客户端：domain_list → domain_units（+ domain_context）───────────────

test("domainListViewFromMcp 走 MCP 握手读 domain_list（3 步：initialize → initialized → tools/call）", async () => {
  const { sent, transport } = mcpTransport();
  const view = await domainListViewFromMcp({ env: BASE_ENV, transport });
  assert.equal(sent.length, 3);
  assert.equal(sent[0].body.method, "initialize");
  assert.equal(sent[1].body.method, "notifications/initialized");
  assert.equal(sent[2].body.method, "tools/call");
  assert.equal(sent[2].body.params.name, "domain_list");
  assert.deepEqual(sent[2].body.params.arguments, {});
  for (const req of sent) {
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
  }
  assert.deepEqual(view.available_domains, ["legal", "gov", "ontology"]);
  assert.equal(view.domains.length, 10);
});

test("acc-bench-units-1: domainUnitsViewFromMcp(domain=legal) → domain_list → domain_units(legal, limit=50) → domain_context", async () => {
  const { sent, transport } = mcpTransport();
  const view = await domainUnitsViewFromMcp(
    { domain: "legal", limit: 50 },
    { env: BASE_ENV, transport },
  );
  assert.equal(sent.length, 9, "3 MCP sessions × 3 requests");
  assert.deepEqual(
    sent.filter((req) => req.body?.method === "tools/call").map((req) => req.body.params.name),
    ["domain_list", "domain_units", "domain_context"],
  );
  const calls = sent.filter((req) => req.body?.method === "tools/call");
  assert.deepEqual(calls[0].body.params.arguments, {});
  assert.deepEqual(calls[1].body.params.arguments, { domain: "legal", limit: 50 });
  assert.deepEqual(calls[2].body.params.arguments, { domain: "legal" });

  assert.equal(view.domain, "legal");
  assert.equal(view.count, 50);
  assert.equal(view.coverage.domain_total, 5237);
  assert.equal(view.context_error, null);
  assert.deepEqual(view.domain_list.available_domains, ["legal", "gov", "ontology"]);
  for (const unit of view.units) {
    for (const field of REQUIRED_UNIT_FIELDS) {
      assert.ok(field in unit, `missing ${field}`);
    }
  }
});

test("domainUnitsViewFromMcp 默认 limit=50，kind/query/include_deleted 透传上游", async () => {
  const { sent, transport } = mcpTransport({
    unitsByDomain: { legal: LEGAL_UNITS.rows.filter((u) => u.kind === "clause") },
  });
  const view = await domainUnitsViewFromMcp(
    {
      domain: "legal",
      kind: "clause",
      query: "处罚",
      includeDeleted: true,
    },
    { env: BASE_ENV, transport, includeContext: false },
  );
  const calls = sent.filter((req) => req.body?.method === "tools/call");
  assert.equal(calls.length, 2, "includeContext:false skips domain_context");
  assert.deepEqual(calls[1].body.params.arguments, {
    domain: "legal",
    limit: 50,
    kind: "clause",
    query: "处罚",
    include_deleted: true,
  });
  assert.equal(view.context, null);
  assert.equal(view.coverage.domain_total, null);
});

test("ontology 别名经 domain_list 解析成活键 data-ontology 再调 domain_units", async () => {
  const { sent, transport } = mcpTransport();
  const view = await domainUnitsViewFromMcp(
    { domain: "ontology" },
    { env: BASE_ENV, transport },
  );
  const call = sent.find(
    (req) =>
      req.body?.method === "tools/call" && req.body.params.name === "domain_units",
  );
  assert.deepEqual(call.body.params.arguments, {
    domain: "data-ontology",
    limit: 50,
  });
  assert.equal(view.domain, "ontology");
  assert.equal(view.domain_key, "data-ontology");
  assert.equal(view.count, 2);
  assert.deepEqual(view.units[0].keys, ["code", "metric", "period"]);
  assert.deepEqual(view.units[0].display_columns, ["code", "name", "metric", "period"]);
  assert.equal(view.coverage.domain_total, 3);
});

test("domain_context 失败不丢单元：context_error 如实记录，coverage 退回 returned_page 口径", async () => {
  const { transport } = mcpTransport({ failTools: { domain_context: "http500" } });
  const view = await domainUnitsViewFromMcp(
    { domain: "legal" },
    { env: BASE_ENV, transport },
  );
  assert.equal(view.count, 50);
  assert.equal(view.context, null);
  assert.equal(view.coverage.domain_total, null);
  assert.equal(view.coverage.truncated, null);
  assert.equal(view.coverage.scope, "returned_page");
  assert.match(view.context_error, /server/);
  assert.match(view.context_error, /500/);
});

test("domain_units 工具报错按 BenchProposalError(server) 抛出；domain_list 缺域拒绝且不再调 domain_units", async () => {
  const { transport: down } = mcpTransport({ failTools: { domain_units: "toolError" } });
  await assert.rejects(
    () => domainUnitsViewFromMcp({ domain: "legal" }, { env: BASE_ENV, transport: down }),
    (err) =>
      err instanceof BenchProposalError &&
      err.kind === REFUSALS.SERVER &&
      /domain_units down/.test(err.message),
  );

  const { sent, transport } = mcpTransport({
    domainList: DOMAIN_LIST.rows.filter((entry) => entry.key !== "data-ontology"),
  });
  await assert.rejects(
    () => domainUnitsViewFromMcp({ domain: "ontology" }, { env: BASE_ENV, transport }),
    (err) =>
      err instanceof BenchProposalError &&
      err.kind === REFUSALS.SERVER &&
      /does not contain benchmark domain ontology/.test(err.message),
  );
  assert.equal(
    sent.filter((req) => req.body?.method === "tools/call").length,
    1,
    "only domain_list was called; no domain_units request after a missing domain",
  );
});

test("fetchDomainUnits 返回原始行；非法 domain / limit 在发请求前拒绝", async () => {
  const { transport } = mcpTransport();
  const rows = await fetchDomainUnits(
    { domain: "legal", limit: 10 },
    { env: BASE_ENV, transport },
  );
  assert.equal(rows.length, 50);
  assert.equal(rows[0].external_key, LEGAL_UNITS.rows[0].external_key);

  const { sent, transport: untouched } = mcpTransport();
  await assert.rejects(
    () => domainUnitsViewFromMcp({ domain: "finance" }, { env: BASE_ENV, transport: untouched }),
    (err) => err instanceof RangeError && /legal \/ gov \/ ontology/.test(err.message),
  );
  for (const badLimit of [0, 501, "abc", 1.5]) {
    await assert.rejects(
      () =>
        domainUnitsViewFromMcp(
          { domain: "legal", limit: badLimit },
          { env: BASE_ENV, transport: untouched },
        ),
      (err) =>
        err instanceof BenchProposalError &&
        err.kind === REFUSALS.CONFIG &&
        /limit must be an integer between 1 and 500/.test(err.message),
    );
  }
  assert.equal(sent.length, 0, "invalid requests must not open a connection");
});

// ── acc-bench-units-2: 未登录 / 凭据失效 → 网关鉴权拒绝，不返回评测数据 ──────

test("acc-bench-units-2: 缺凭据在发请求前拒绝（点名 BENCH_MCP_TOKEN），不返回评测数据", async () => {
  const { sent, transport } = mcpTransport();
  const noCredEnv = {
    BENCH_MCP_URL: BASE_ENV.BENCH_MCP_URL,
    HOME: "/nonexistent-home",
    FACET_CREDENTIALS_PATH: "/nonexistent/credentials.json",
  };
  await assert.rejects(
    () => domainUnitsViewFromMcp({ domain: "legal" }, { env: noCredEnv, transport }),
    (err) =>
      err instanceof BenchProposalError &&
      err.kind === REFUSALS.CONFIG &&
      /BENCH_MCP_TOKEN/.test(err.message),
  );
  await assert.rejects(
    () => domainListViewFromMcp({ env: noCredEnv, transport }),
    (err) => err instanceof BenchProposalError && err.kind === REFUSALS.CONFIG,
  );
  await assert.rejects(
    () => fetchDomainList({ env: noCredEnv, transport }),
    (err) => err instanceof BenchProposalError && err.kind === REFUSALS.CONFIG,
  );
  assert.equal(sent.length, 0, "a missing credential must not open a connection");
});

test("acc-bench-units-2: 401/403 归 auth 且不泄露 token；网关拒绝时无任何评测数据返回", async () => {
  for (const status of [401, 403]) {
    const { sent, transport } = mcpTransport({
      failWith: () => response(status, "unauthorized"),
    });
    await assert.rejects(
      () => domainUnitsViewFromMcp({ domain: "legal" }, { env: BASE_ENV, transport }),
      (err) => {
        assert.equal(err instanceof BenchProposalError, true);
        assert.equal(err.kind, REFUSALS.AUTH);
        assert.match(err.message, new RegExp(String(status)));
        assert.equal(err.message.includes(TOKEN), false);
        assert.equal(err.message.includes("external_key"), false);
        return true;
      },
    );
    assert.ok(sent.length >= 1);
  }

  // 握手成功后 tools/call 才 403：仍只报鉴权拒绝，不回落成空列表。
  const { transport: callForbidden } = mcpTransport({
    failWith: (req) => {
      if (req.body?.method === "initialize") {
        return response(
          200,
          { jsonrpc: "2.0", id: req.body.id, result: { protocolVersion: "2025-03-26" } },
          { headers: { "mcp-session-id": "sess-1" } },
        );
      }
      if (req.body?.method === "notifications/initialized") {
        return response(202, "", { contentType: null });
      }
      return response(403, "forbidden");
    },
  });
  await assert.rejects(
    () => domainUnitsViewFromMcp({ domain: "legal" }, { env: BASE_ENV, transport: callForbidden }),
    (err) => err instanceof BenchProposalError && err.kind === REFUSALS.AUTH,
  );
});

// ── bench-ops-mcp 工具面 ─────────────────────────────────────────────────────

test("bench_domain_list / bench_domain_units 工具返回机读 JSON，错误为结构化信封", async () => {
  const { transport } = mcpTransport();

  const listOut = await toolDomainList({}, { env: BASE_ENV, transport });
  assert.equal(listOut.isError, undefined);
  const listView = JSON.parse(listOut.content[0].text);
  assert.equal(listView.schema, DOMAIN_LIST_SCHEMA);
  assert.deepEqual(listView.available_domains, ["legal", "gov", "ontology"]);

  const legalOut = await toolDomainUnits({ domain: "legal" }, { env: BASE_ENV, transport });
  assert.equal(legalOut.isError, undefined);
  const legalView = JSON.parse(legalOut.content[0].text);
  assert.equal(legalView.schema, DOMAIN_UNITS_SCHEMA);
  assert.equal(legalView.count, 50);
  assert.equal(legalView.coverage.domain_total, 5237);
  for (const field of REQUIRED_UNIT_FIELDS) {
    assert.ok(field in legalView.units[0], `tool output missing ${field}`);
  }

  const ontOut = await toolDomainUnits({ domain: "ontology" }, { env: BASE_ENV, transport });
  const ontView = JSON.parse(ontOut.content[0].text);
  assert.equal(ontView.domain_key, "data-ontology");
  assert.deepEqual(ontView.units[0].keys, ["code", "metric", "period"]);
  assert.deepEqual(ontView.units[0].display_columns, ["code", "name", "metric", "period"]);

  const { sent: untouched, transport: t2 } = mcpTransport();
  const badDomain = await toolDomainUnits({ domain: "finance" }, { env: BASE_ENV, transport: t2 });
  assert.equal(badDomain.isError, true);
  assert.match(badDomain.content[0].text, /unknown bench domain/);
  const badLimit = await toolDomainUnits(
    { domain: "legal", limit: 0 },
    { env: BASE_ENV, transport: t2 },
  );
  assert.equal(badLimit.isError, true);
  assert.match(badLimit.content[0].text, /limit must be an integer between 1 and 500/);
  assert.equal(untouched.length, 0);

  const denied = await toolDomainUnits(
    { domain: "legal" },
    { env: BASE_ENV, transport: mcpTransport({ failTools: { domain_list: "http401" } }).transport },
  );
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /^auth/);
  assert.equal(denied.content[0].text.includes("external_key"), false);

  const noToken = await toolDomainList(
    {},
    {
      env: {
        BENCH_MCP_URL: BASE_ENV.BENCH_MCP_URL,
        HOME: "/nonexistent-home",
        FACET_CREDENTIALS_PATH: "/nonexistent/credentials.json",
      },
      transport: untouched,
    },
  );
  assert.equal(noToken.isError, true);
  assert.match(noToken.content[0].text, /BENCH_MCP_TOKEN/);
});