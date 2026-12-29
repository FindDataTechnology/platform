#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// bench 故事场景判据（openspec: bench-story-evidence / bench-batch-provenance-evidence /
// bench-batch-quarantine-evidence / bench-batch-compare-evidence / bench-batch-list-evidence /
// bench-cross-domain-view-evidence / bench-rubric-config-evidence）。
// 证据源：web/public/domains.json 的 bench 条目 + market-catalog.json 的 zhiyantai
// + lib/bench-batch-provenance.js / lib/bench-batch-list.js / lib/bench-batch-compare.js
// + lib/bench-batch-quarantine.js / lib/bench-quarantine-store.js
// + lib/bench-verdict-export.js / lib/bench-verdict-export-store.js
// + lib/bench-rubric-config.js / lib/bench-rubric-config-store.js / lib/bench-pipeline-client.js 的真实执行
// （us-bench-batch-list 两场景、us-bench-batch-provenance 两场景、
// us-bench-batch-quarantine 两场景、us-bench-batch-compare 两场景、
// us-bench-cross-domain-view 两场景、us-bench-verdict-export 两场景、
// us-bench-rubric-config 两场景）。
// 退出码：0=pass｜1=fail（具名）｜2=用法/读不出
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CROSS_VERSION_WARNING, compareBatches } from "../lib/bench-batch-compare.js";
import {
  BATCH_FIELDS,
  BENCH_DOMAINS,
  REQUIRED_BATCH_FIELDS,
  listBatchGroups,
  normalizeBatchRow,
} from "../lib/bench-batch-list.js";
import {
  PROVENANCE_CHANGED_WARNING,
  PROVENANCE_FIELDS,
} from "../lib/bench-batch-provenance.js";
import {
  quarantineBatch,
  summarizeBenchDomains,
} from "../lib/bench-batch-quarantine.js";
import {
  getBatchQuarantineStatus,
  markBatchQuarantinedInStore,
  revokeBatchQuarantineInStore,
  summarizeDomainsFromStore,
} from "../lib/bench-quarantine-store.js";
import {
  REQUIRED_UNIT_FIELDS,
  buildDomainListView,
  buildDomainUnitsView,
} from "../lib/bench-domain-units.js";
import {
  BATCH_VERDICT_EXPORT_SCHEMA,
  OVERALL_AGGREGATION_RULE,
  OVERALL_DENOMINATOR_RULE,
  buildVerdictExport,
  renderVerdictExportJson,
} from "../lib/bench-verdict-export.js";
import {
  readVerdictExportFile,
  writeVerdictExportFile,
} from "../lib/bench-verdict-export-store.js";
import { missingDomainConfigFields } from "../lib/bench-rubric-config.js";
import {
  getDomainEvalConfig,
  setDomainEvalConfig,
} from "../lib/bench-rubric-config-store.js";
import {
  CROSS_DOMAIN_VIEW_SCHEMA,
  NO_BATCH_TEXT,
  PROGRESS_FIELDS,
  renderCrossDomainTable,
} from "../lib/bench-cross-domain-view.js";
import {
  createDomainPrompt,
  crossDomainViewFromPipeline,
  listPipelineBatches,
  pipelineListForDomain,
  runDomainSelfHeal,
} from "../lib/bench-pipeline-client.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-bench-stories.mjs --story <id> --scenario <acc-bench-*>");
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}
const fail = (msg) => { console.error(`FAIL ${story}.${scenario}: ${msg}`); process.exit(1); };

const load = (p) => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
let domains, catalog;
try { domains = load("web/public/domains.json"); catalog = load("market-catalog.json"); }
catch (e) { fail(`readout unreadable (${e?.message ?? e}) — 判不出`); }
const e = (domains.domains ?? []).find((d) => d?.id === "bench");
if (!e) fail("domains.json 缺 bench 条目——故事的钱包对象不在了");
const lb = (catalog.mcpServers ?? []).find((s) => s?.name === "zhiyantai");
const demoSource = ((e.demo ?? {}).expected ?? {}).source ?? "";

const expectEq = (actual, expected, label) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
};

// ── 按域评测配置探针的脚本化 MCP 传输（无真实网络，非真实写面回执） ────────
const RUBRIC_PROBE_ENV = {
  BENCH_MCP_URL: "https://mcp.test/zhiyantai/mcp",
  BENCH_MCP_TOKEN: "bench-mcp-token-for-probe-0123456789",
  FACET_CREDENTIALS_PATH: "/nonexistent/credentials.json",
  HOME: "/nonexistent-home",
};
function rubricProbeResponse(
  status,
  body,
  { headers = {}, contentType = "application/json" } = {},
) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (contentType) map.set("content-type", contentType);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => map.get(String(name).toLowerCase()) ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}
function scriptedRubricMcp(handlers = {}) {
  const toolCalls = [];
  const transport = async (req) => {
    const method = req.body?.method;
    if (method === "initialize") {
      return rubricProbeResponse(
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
        { headers: { "mcp-session-id": "probe-sess-1" } },
      );
    }
    if (method === "notifications/initialized") {
      return rubricProbeResponse(202, "", { contentType: null });
    }
    if (method === "tools/call") {
      const name = req.body.params?.name;
      const args = req.body.params?.arguments ?? {};
      toolCalls.push({ name, args });
      const handler = handlers[name];
      if (!handler) {
        return rubricProbeResponse(200, {
          jsonrpc: "2.0",
          id: req.body.id,
          result: {
            isError: true,
            content: [{ type: "text", text: `unexpected tool call ${name}` }],
          },
        });
      }
      const out = await handler(args);
      if (out && out.__toolError) {
        return rubricProbeResponse(200, {
          jsonrpc: "2.0",
          id: req.body.id,
          result: { isError: true, content: [{ type: "text", text: out.__toolError }] },
        });
      }
      return rubricProbeResponse(200, {
        jsonrpc: "2.0",
        id: req.body.id,
        result: { structuredContent: { result: out } },
      });
    }
    throw new Error(`unexpected MCP method ${method}`);
  };
  return { toolCalls, transport };
}

// ── us-bench-batch-provenance：每个批次带模型版本与提示词指纹 ───────────────
// 夹具形状取自知验台内核真实落盘：criterion_id = "<namespace>/<external_key>::<checker>"，
// verdict = PASS/FAIL；两批同域（legal）同 rubric，仅被测对象得分与口径字段不同。
const PV_MODEL_V1 = "claude-sonnet-4-5-20250929";
const PV_MODEL_V2 = "claude-opus-4-6-20260101";
const PV_PROMPT_A = "1".repeat(64);
const PV_PROMPT_B = "2".repeat(64);
const PV_RUBRIC = {
  rubric_name: "data-checks:qa-pair",
  ruler_kind: "checker-set",
  ruler_key: "data-checks:qa-pair",
  ruler_digest: "c".repeat(64),
};
function pvBatch(overrides = {}) {
  return {
    id: 61,
    domain: "legal",
    scored_at: "2026-12-20T10:00:00Z",
    ...PV_RUBRIC,
    model_version: PV_MODEL_V1,
    prompt_fingerprint: PV_PROMPT_A,
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "PASS" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
    ],
    ...overrides,
  };
}
const PV_RIGHT_CRITERIA = [
  { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
  { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "FAIL" },
  { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "FAIL" },
  { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
];

// ── us-bench-batch-quarantine：异常批次可隔离，不污染领域统计 ────────────────
// 夹具：legal 三批（#16 满分 10/10 明显离群、#14 0/2、#11 1/2）+ gov 一批 +
// data-ontology 与 ontology 各一批；批次行形状同 pipeline_list 行。
const QB_REASON = "rubric 配错：contract_sale_v2 把主体判据配成满分项，批次 16 明显离群";
const QB_REVIEW_REASON = "复核：样例集已换回正确版本，原批次可重新计入";
function qbRows() {
  return [
    {
      id: 16,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 10,
      max_score: 10,
      n_passed: 10,
      n_criteria: 10,
      domain: "legal",
      created_at: "2026-12-23T08:00:00Z",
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

// ── us-bench-batch-compare：两批评测结果可对照 ─────────────────────────────
// 夹具形状取自知验台内核真实落盘：criterion_id = "<namespace>/<external_key>::<checker>"，
// verdict = PASS/FAIL；两批同域（legal）不同时间点。
const CMP_DIGEST_V1 = "a".repeat(64);
const CMP_DIGEST_V2 = "b".repeat(64);
const CMP_CROSS_LEFT = {
  id: 41,
  domain: "legal",
  scored_at: "2026-12-20T10:00:00Z",
  rubric_name: "data-checks:qa-pair",
  ruler_kind: "checker-set",
  ruler_key: "data-checks:qa-pair",
  ruler_digest: CMP_DIGEST_V1,
  criteria_results: [
    { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
    { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "PASS" },
    { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "PASS" },
    { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
  ],
};
const CMP_CROSS_RIGHT = {
  ...CMP_CROSS_LEFT,
  id: 42,
  scored_at: "2026-12-22T10:00:00Z",
  ruler_digest: CMP_DIGEST_V2,
  criteria_results: [
    { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
    { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "FAIL" },
    { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "FAIL" },
    { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
  ],
};
// 两批同 rubric 同域：总分与得分分布完全相同（pass 5/8、mean 0.625、分桶一致），
// 但 unit-a 跌、unit-b 涨——只有逐单元对照能看出结构差异。
const CMP_SAME_LEFT = {
  id: 51,
  domain: "legal",
  scored_at: "2026-12-20T10:00:00Z",
  rubric_name: "data-checks:qa-pair",
  ruler_kind: "checker-set",
  ruler_key: "data-checks:qa-pair",
  ruler_digest: CMP_DIGEST_V1,
  criteria_results: [
    { criterion_id: "legal/unit-a::c1", title: "c1", verdict: "PASS" },
    { criterion_id: "legal/unit-a::c2", title: "c2", verdict: "PASS" },
    { criterion_id: "legal/unit-b::c1", title: "c1", verdict: "PASS" },
    { criterion_id: "legal/unit-b::c2", title: "c2", verdict: "FAIL" },
    { criterion_id: "legal/unit-c::c1", title: "c1", verdict: "PASS" },
    { criterion_id: "legal/unit-c::c2", title: "c2", verdict: "PASS" },
    { criterion_id: "legal/unit-d::c1", title: "c1", verdict: "FAIL" },
    { criterion_id: "legal/unit-d::c2", title: "c2", verdict: "FAIL" },
  ],
};
const CMP_SAME_RIGHT = {
  ...CMP_SAME_LEFT,
  id: 52,
  scored_at: "2026-12-23T10:00:00Z",
  criteria_results: [
    { criterion_id: "legal/unit-a::c1", title: "c1", verdict: "PASS" },
    { criterion_id: "legal/unit-a::c2", title: "c2", verdict: "FAIL" },
    { criterion_id: "legal/unit-b::c1", title: "c1", verdict: "PASS" },
    { criterion_id: "legal/unit-b::c2", title: "c2", verdict: "PASS" },
    { criterion_id: "legal/unit-c::c1", title: "c1", verdict: "PASS" },
    { criterion_id: "legal/unit-c::c2", title: "c2", verdict: "PASS" },
    { criterion_id: "legal/unit-d::c1", title: "c1", verdict: "FAIL" },
    { criterion_id: "legal/unit-d::c2", title: "c2", verdict: "FAIL" },
  ],
};

// ── us-bench-batch-list：三域评测批次列表 ─────────────────────────────────────
// 实读回执：test/fixtures/bench/pipeline-list-2026-12-27.json（captured_at
// 2026-12-27T15:36:37.053Z，6 条 sale 批次，无 domain 字段）。
// 三域行在实读行形状上补 domain 字段（data-ontology 为 ontology 活键）。
const BL_THREE_DOMAIN_ROWS = [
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

const CHECKS = {
  "us-bench-cross-domain-view.acc-bench-cross-1": async () => {
    // 判词（pipeline_list 三域批次行含 domain → 取每域最近一批，按 domain 分组
    // 展示 score / n_passed / n_criteria；三域同屏可比、字段口径一致）：
    // 经真实客户端 crossDomainViewFromPipeline 走完整 MCP 握手（脚本化传输，不联网）。
    // 夹具：BL_THREE_DOMAIN_ROWS（2026-12-27 实读 pipeline_list 行形状 + domain 标识）。
    if (!lb) fail("market-catalog 缺 zhiyantai 条目（law-bench MCP 不在册）");
    for (const row of BL_THREE_DOMAIN_ROWS) {
      if (typeof row.domain !== "string" || !row.domain.trim()) {
        fail(`批次 #${row.id} 缺 domain 标识（acc-bench-cross-1 Given）`);
      }
    }
    const { toolCalls, transport } = scriptedRubricMcp({
      pipeline_list: () => BL_THREE_DOMAIN_ROWS,
    });
    const view = await crossDomainViewFromPipeline(
      { limit: 20 },
      { env: RUBRIC_PROBE_ENV, transport, quarantineLedger: [] },
    );
    expectEq(toolCalls.map((c) => c.name), ["pipeline_list"], "实际调用 pipeline_list");
    expectEq(toolCalls[0].args, { limit: 20 }, "pipeline_list 入参");
    expectEq(view.schema, CROSS_DOMAIN_VIEW_SCHEMA, "对比视图 schema");
    expectEq(view.fields, [...PROGRESS_FIELDS], "视图字段口径");
    expectEq(
      view.rows.map((r) => r.domain),
      ["legal", "gov", "ontology"],
      "三域分组顺序",
    );
    expectEq(view.rows.map((r) => r.label), ["法律", "政务", "数据本体"], "三域标签");
    expectEq(view.covered_domains, ["legal", "gov", "ontology"], "三域均覆盖");
    expectEq(view.missing_domains, [], "无缺域");

    // 每域取最近一批（created_at 倒序）：legal #14（不是 #11）、gov #12、
    // ontology #13（data-ontology 活键归一 ontology，且比 #15 新）。
    expectEq(
      view.rows.map((r) => ({
        domain: r.domain,
        batch_id: r.batch_id,
        score: r.score,
        max_score: r.max_score,
        n_passed: r.n_passed,
        n_criteria: r.n_criteria,
        pass_rate: r.pass_rate,
        score_rate: r.score_rate,
        created_at: r.created_at,
      })),
      [
        {
          domain: "legal",
          batch_id: 14,
          score: 0,
          max_score: 2,
          n_passed: 0,
          n_criteria: 2,
          pass_rate: 0,
          score_rate: 0,
          created_at: "2026-12-22T08:00:00Z",
        },
        {
          domain: "gov",
          batch_id: 12,
          score: 4,
          max_score: 5,
          n_passed: 4,
          n_criteria: 5,
          pass_rate: 0.8,
          score_rate: 0.8,
          created_at: "2026-12-21T08:00:00Z",
        },
        {
          domain: "ontology",
          batch_id: 13,
          score: 3,
          max_score: 3,
          n_passed: 3,
          n_criteria: 3,
          pass_rate: 1,
          score_rate: 1,
          created_at: "2026-12-19T08:00:00Z",
        },
      ],
      "三域最新一批的 score / n_passed / n_criteria 与派生比率",
    );
    const keySets = view.rows.map((row) => Object.keys(row).sort().join("|"));
    expectEq(new Set(keySets).size, 1, "三域行字段集合完全一致");
    for (const row of view.rows) {
      for (const field of PROGRESS_FIELDS) {
        if (!(field in row)) fail(`${row.domain} 行缺字段 ${field}`);
      }
      if (row.has_batch !== true || row.status !== "ready" || row.status_text !== null) {
        fail(`${row.domain} 行应为 ready 且有批次`);
      }
      if (row.latest_batch?.id !== row.batch_id) {
        fail(`${row.domain} latest_batch 与 batch_id 不一致`);
      }
      if (row.latest_batch?.domain !== row.domain) {
        fail(`${row.domain} latest_batch.domain 不一致`);
      }
    }
    const table = renderCrossDomainTable(view);
    expectEq(table.split("\n").length, 5, "对比表表头 + 分隔 + 三域三行");
    for (const needle of [
      "| 法律 | #14 sale / contract_sale_v2 | 0/2 | 0 | 2 | 0% | 0% | 2026-12-22T08:00:00Z |",
      "| 政务 | #12 gov-doc / gov_doc_v1 | 4/5 | 4 | 5 | 80% | 80% | 2026-12-21T08:00:00Z |",
      "| 数据本体 | #13 ontology / ontology_v1 | 3/3 | 3 | 3 | 100% | 100% | 2026-12-19T08:00:00Z |",
    ]) {
      if (!table.includes(needle)) fail(`对比表缺行：${needle}`);
    }
    if (table.includes(NO_BATCH_TEXT)) fail("三域均有批次时不应出现「暂无批次」");
    return "pipeline_list 三域批次行（含 domain）经真实客户端 MCP 握手 → 取三域最近各一批" +
      "（legal #14 / gov #12 / ontology #13），按 domain 分组同屏展示 score / n_passed / " +
      "n_criteria 与派生通过率/得分率，三域行字段集与 PROGRESS_FIELDS 完全一致" +
      "（脚本化 MCP + 三域行夹具）";
  },
  "us-bench-cross-domain-view.acc-bench-cross-2": async () => {
    // 判词（三域中某域暂无批次 → 渲染对比视图时该域显示「暂无批次」，
    // 不报错、不空白、不阻塞其余两域展示；2026-12-27 实读回执 6 条无 domain
    // 时三域全部如实「暂无批次」，行留在 unassigned 不猜域）。
    const { toolCalls, transport } = scriptedRubricMcp({
      pipeline_list: () => BL_THREE_DOMAIN_ROWS.filter((row) => row.domain !== "gov"),
    });
    const view = await crossDomainViewFromPipeline(
      { limit: 20 },
      { env: RUBRIC_PROBE_ENV, transport, quarantineLedger: [] },
    );
    expectEq(
      toolCalls.map((c) => c.name),
      ["pipeline_list"],
      "缺域时仍只调 pipeline_list 一次",
    );
    const gov = view.domains.gov;
    expectEq(
      {
        has_batch: gov.has_batch,
        status: gov.status,
        status_text: gov.status_text,
        batch_id: gov.batch_id,
        score: gov.score,
        max_score: gov.max_score,
        n_passed: gov.n_passed,
        n_criteria: gov.n_criteria,
        pass_rate: gov.pass_rate,
        score_rate: gov.score_rate,
        latest_batch: gov.latest_batch,
      },
      {
        has_batch: false,
        status: "no_batch",
        status_text: "暂无批次",
        batch_id: null,
        score: null,
        max_score: null,
        n_passed: null,
        n_criteria: null,
        pass_rate: null,
        score_rate: null,
        latest_batch: null,
      },
      "缺域 gov 显示「暂无批次」且指标为 null",
    );
    expectEq(gov.status_text, NO_BATCH_TEXT, "缺域文案常量");
    expectEq(view.missing_domains, ["gov"], "明确标出缺域");
    expectEq(view.covered_domains, ["legal", "ontology"], "其余两域仍覆盖");
    expectEq(
      view.rows.map((r) => [r.domain, r.has_batch, r.batch_id, r.n_passed, r.n_criteria]),
      [
        ["legal", true, 14, 0, 2],
        ["gov", false, null, null, null],
        ["ontology", true, 13, 3, 3],
      ],
      "缺域不阻塞其余两域展示",
    );
    const table = renderCrossDomainTable(view);
    for (const needle of [
      "| 政务 | 暂无批次 | - | - | - | - | - | - |",
      "| 法律 | #14 sale / contract_sale_v2 | 0/2 | 0 | 2 | 0% | 0% |",
      "| 数据本体 | #13 ontology / ontology_v1 | 3/3 | 3 | 3 | 100% | 100% |",
    ]) {
      if (!table.includes(needle)) fail(`对比表缺行：${needle}`);
    }

    // 实读 2026-12-27 pipeline_list 回执 6 条无 domain：三域全部如实「暂无批次」，
    // 6 条留在 unassigned，不猜域、不报错、不空白。
    let live;
    try {
      live = load("test/fixtures/bench/pipeline-list-2026-12-27.json");
    } catch (err) {
      fail(`2026-12-27 实读 pipeline_list 回执夹具读不出（${err?.message ?? err}）`);
    }
    const liveMcp = scriptedRubricMcp({ pipeline_list: () => live.rows });
    const liveView = await crossDomainViewFromPipeline(
      { limit: 20 },
      { env: RUBRIC_PROBE_ENV, transport: liveMcp.transport, quarantineLedger: [] },
    );
    expectEq(
      liveView.rows.map((r) => r.status_text),
      ["暂无批次", "暂无批次", "暂无批次"],
      "实读无 domain 回执三域均如实暂无批次",
    );
    expectEq(liveView.unassigned_count, 6, "实读 6 条无 domain 留在 unassigned 不猜域");
    expectEq(liveView.missing_domains, ["legal", "gov", "ontology"], "三域均标缺");
    if (renderCrossDomainTable(liveView).match(/暂无批次/g)?.length !== 3) {
      fail("实读回执渲染表应三行都显示「暂无批次」");
    }
    return "缺域（gov）显示「暂无批次」且指标为 null，不报错不空白、其余两域 legal #14 与 " +
      "ontology #13 照常展示；2026-12-27 实读 pipeline_list 6 条无 domain 时三域全部如实" +
      "「暂无批次」、6 条留在 unassigned 不猜域（脚本化 MCP + 实读回执夹具）";
  },
  "us-bench-batch-list.acc-bench-batch-1": async () => {
    // 判词（2026-12-27 实读知验台 MCP pipeline_list 6 条 + 实读行形状派生的三域行；
    // 经本仓真实客户端 listPipelineBatches 走完整 MCP 握手，脚本化传输，不联网）：
    // 调 pipeline_list → 批次按时间倒序；每条含 id / contract_type / rubric_name /
    // score / max_score / n_passed / n_criteria / domain 字段口径一致；实读回执
    // 行无 domain 时如实为 null（不猜域、不入组），带 domain 的行归一为三域标识。
    if (!lb) fail("market-catalog 缺 zhiyantai 条目（law-bench MCP 不在册）");
    let live;
    try {
      live = load("test/fixtures/bench/pipeline-list-2026-12-27.json");
    } catch (err) {
      fail(`2026-12-27 实读 pipeline_list 回执夹具读不出（${err?.message ?? err}）`);
    }
    if (live?._meta?.tool !== "pipeline_list") fail("回执夹具 _meta.tool 应为 pipeline_list");
    if (!live?._meta?.captured_at) fail("回执夹具缺带日期的 captured_at");
    if (!String(live?._meta?.endpoint ?? "").includes("zhiyantai")) {
      fail(`回执端点不指向知验台：${live?._meta?.endpoint}`);
    }
    expectEq(
      [...REQUIRED_BATCH_FIELDS],
      ["id", "contract_type", "rubric_name", "score", "max_score", "n_passed", "n_criteria", "domain"],
      "验收场景要求的 8 个字段口径",
    );
    if (!Array.isArray(live.rows) || live.rows.length !== 6) {
      fail(`实读 pipeline_list 应 6 条，实际 ${live?.rows?.length}`);
    }

    const { toolCalls, transport } = scriptedRubricMcp({
      pipeline_list: () => live.rows,
    });
    const out = await listPipelineBatches({ limit: 20 }, { env: RUBRIC_PROBE_ENV, transport });
    expectEq(toolCalls.map((c) => c.name), ["pipeline_list"], "实际调用 pipeline_list");
    expectEq(toolCalls[0].args, { limit: 20 }, "pipeline_list 入参");
    expectEq(out.unassigned.map((b) => b.id), [6, 5, 4, 3, 2, 1], "实读 6 条按时间倒序");
    for (const batch of out.unassigned) {
      expectEq(Object.keys(batch).sort(), [...BATCH_FIELDS].sort(), `批次 #${batch.id} 字段口径`);
      for (const field of REQUIRED_BATCH_FIELDS) {
        if (!(field in batch)) fail(`批次 #${batch.id} 缺字段 ${field}`);
      }
      expectEq(batch.domain, null, `批次 #${batch.id} 实读行无 domain 不猜域`);
      expectEq(batch.contract_type, "sale", `批次 #${batch.id} contract_type`);
      expectEq(batch.rubric_name, "contract_sale_v2", `批次 #${batch.id} rubric_name`);
    }
    const liveSix = out.unassigned[0];
    expectEq(
      {
        score: liveSix.score,
        max_score: liveSix.max_score,
        n_passed: liveSix.n_passed,
        n_criteria: liveSix.n_criteria,
      },
      { score: 0, max_score: 1, n_passed: 0, n_criteria: 0 },
      "最新批次 #6 分数/判据字段原样保留",
    );
    const liveFive = out.unassigned[1];
    expectEq(
      {
        score: liveFive.score,
        max_score: liveFive.max_score,
        n_passed: liveFive.n_passed,
        n_criteria: liveFive.n_criteria,
      },
      { score: 1, max_score: 1, n_passed: 2, n_criteria: 2 },
      "批次 #5 分数/判据字段原样保留",
    );
    expectEq(out.total, 0, "实读行无 domain 不进入任何域分组");
    expectEq(out.groups.map((g) => g.domain), [...BENCH_DOMAINS], "三域分组始终可见");
    expectEq(out.groups.map((g) => g.count), [0, 0, 0], "实读回执下三域计数为 0");
    expectEq(out.unassigned.length, 6, "6 条全部显式归入 unassigned");

    // 带 domain 的三域行（实读行形状派生）：每批含 canonical domain，仍按时间倒序。
    const threeMcp = scriptedRubricMcp({ pipeline_list: () => BL_THREE_DOMAIN_ROWS });
    const three = await listPipelineBatches(
      { limit: 20 },
      { env: RUBRIC_PROBE_ENV, transport: threeMcp.transport },
    );
    expectEq(
      threeMcp.toolCalls.map((c) => c.name),
      ["pipeline_list"],
      "三域行同样经 pipeline_list 取数",
    );
    expectEq(three.batches.map((b) => b.id), [14, 12, 11, 13, 15], "三域行按 created_at 倒序");
    for (const batch of three.batches) {
      expectEq(Object.keys(batch).sort(), [...BATCH_FIELDS].sort(), `三域批次 #${batch.id} 字段口径`);
      if (!BENCH_DOMAINS.includes(batch.domain)) {
        fail(`三域批次 #${batch.id} domain=${batch.domain}（应归一为 legal / gov / ontology）`);
      }
    }
    const newest = three.batches[0];
    expectEq(
      {
        id: newest.id,
        contract_type: newest.contract_type,
        rubric_name: newest.rubric_name,
        score: newest.score,
        max_score: newest.max_score,
        n_passed: newest.n_passed,
        n_criteria: newest.n_criteria,
        domain: newest.domain,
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
      },
      "最新三域批次字段齐全",
    );
    expectEq(three.batches.find((b) => b.id === 13)?.domain, "ontology", "data-ontology 归一为 ontology");
    return `2026-12-27 实读 pipeline_list 6 条经真实客户端按 created_at 倒序返回（#6→#1），` +
      "每条含 8 个验收字段（实读行无 domain 如实 null、6 条进 unassigned 不猜域）；" +
      "带 domain 的三域行按时间倒序且 domain 归一 legal / gov / ontology（脚本化 MCP + 实读回执夹具）";
  },
  "us-bench-batch-list.acc-bench-batch-2": async () => {
    // 判词（三域行夹具含 domain 字段，经真实客户端 listPipelineBatches 走脚本化 MCP）：
    // 按 domain=legal / gov / ontology 筛选时三域各自分组可见、字段口径一致；
    // data-ontology 活键归一 ontology；非法筛选在发起 MCP 调用前拒绝。
    const { toolCalls, transport } = scriptedRubricMcp({
      pipeline_list: () => BL_THREE_DOMAIN_ROWS,
    });
    const all = await listPipelineBatches({ limit: 20 }, { env: RUBRIC_PROBE_ENV, transport });
    expectEq(all.groups.map((g) => g.domain), ["legal", "gov", "ontology"], "三域分组顺序");
    expectEq(all.groups.map((g) => g.label), ["法律", "政务", "数据本体"], "三域分组标签");
    expectEq(all.groups.map((g) => g.count), [2, 1, 2], "三域各自批次数");
    expectEq(all.groups.map((g) => g.covered), [true, true, true], "三域均有批次覆盖");
    for (const group of all.groups) {
      expectEq(group.fields, [...BATCH_FIELDS], `${group.domain} 分组字段口径`);
      for (const batch of group.batches) {
        expectEq(batch.domain, group.domain, `批次 #${batch.id} 归属 ${group.domain}`);
        expectEq(
          Object.keys(batch).sort(),
          [...BATCH_FIELDS].sort(),
          `批次 #${batch.id} 字段集与三域一致`,
        );
      }
    }
    const legalGroup = all.groups[0];
    expectEq(legalGroup.batches.map((b) => b.id), [14, 11], "legal 组内时间倒序");
    expectEq(legalGroup.latest_id, 14, "legal 最新批次");
    expectEq(legalGroup.latest_at, "2026-12-22T08:00:00Z", "legal 最新时间");
    expectEq(all.groups[1].batches.map((b) => b.id), [12], "gov 分组");
    expectEq(all.groups[2].batches.map((b) => b.id), [13, 15], "ontology 分组（含 data-ontology 别名行）");
    expectEq(
      all.coverage,
      { total: 5, assigned: 5, unassigned: 0, by_domain: { legal: 2, gov: 1, ontology: 2 } },
      "三域覆盖计数",
    );
    expectEq(all.unassigned.length, 0, "三域行无 unassigned");

    const EXPECTED_IDS = { legal: [14, 11], gov: [12], ontology: [13, 15] };
    for (const domain of ["legal", "gov", "ontology"]) {
      const out = await listPipelineBatches(
        { domain, limit: 20 },
        { env: RUBRIC_PROBE_ENV, transport },
      );
      expectEq(out.domain_filter, domain, `${domain} 筛选生效`);
      expectEq(out.batches.map((b) => b.id), EXPECTED_IDS[domain], `${domain} 只留本域批次`);
      expectEq(
        out.groups.map((g) => g.domain),
        ["legal", "gov", "ontology"],
        `${domain} 筛选后三域分组仍可见`,
      );
      const selected = out.groups.find((g) => g.domain === domain);
      expectEq(selected.count, EXPECTED_IDS[domain].length, `${domain} 分组计数`);
      for (const other of out.groups.filter((g) => g.domain !== domain)) {
        expectEq(other.count, 0, `${domain} 筛选不混入 ${other.domain} 批次`);
        expectEq(other.fields, [...BATCH_FIELDS], `${other.domain} 空分组字段口径仍一致`);
      }
      for (const batch of out.batches) {
        expectEq(batch.domain, domain, `批次 #${batch.id} 属 ${domain}`);
        expectEq(
          Object.keys(batch).sort(),
          [...BATCH_FIELDS].sort(),
          `批次 #${batch.id} 字段集与三域一致`,
        );
      }
      expectEq(out.unassigned.length, 0, `${domain} 筛选不含 unassigned`);
    }

    const alias = await listPipelineBatches(
      { domain: "data-ontology" },
      { env: RUBRIC_PROBE_ENV, transport },
    );
    expectEq(alias.domain_filter, "ontology", "活键 data-ontology 归一 ontology");
    expectEq(alias.batches.map((b) => b.id), [13, 15], "活键筛选命中 ontology 批次");

    const callsBefore = toolCalls.length;
    let refused = false;
    try {
      await listPipelineBatches({ domain: "finance" }, { env: RUBRIC_PROBE_ENV, transport });
    } catch (err) {
      refused = err instanceof RangeError && /legal \/ gov \/ ontology/.test(String(err.message));
    }
    if (!refused) fail("非法 domain 筛选未拒绝（fail-closed）");
    expectEq(toolCalls.length, callsBefore, "非法 domain 在发起 MCP 调用前拒绝");

    return `三域分组各见（legal 2 / gov 1 / ontology 2，字段集一致）；按 legal / gov / ontology 筛选各只留本域且其他域为 0，` +
      "data-ontology 归一 ontology；非法 domain 在发起 MCP 调用前拒绝（脚本化 MCP + 三域行夹具）";
  },
  "us-bench-batch-compare.acc-bench-cmp-1": () => {
    const out = compareBatches(CMP_CROSS_LEFT, CMP_CROSS_RIGHT);
    expectEq(out.domain, { left: "legal", right: "legal", same: true }, "同域对照");
    expectEq(out.rubric_versions.same, false, "rubric 版本应判不同");
    expectEq(out.rubric_versions.left.digest, CMP_DIGEST_V1, "左批 ruler_digest");
    expectEq(out.rubric_versions.right.digest, CMP_DIGEST_V2, "右批 ruler_digest");
    expectEq(out.rubric_versions.left.label, "data-checks:qa-pair", "左批 rubric 标签");
    expectEq(out.comparable, false, "跨版本 comparable 应为 false");
    expectEq(out.warning, CROSS_VERSION_WARNING, "跨版本提示语");
    expectEq(out.warning, "跨版本，分数不可直接比", "跨版本固定提示语");
    expectEq(out.unit_changes, null, "跨版本不出逐单元涨跌");
    expectEq(out.score_distribution.left.n_units, 2, "左批单元数");
    expectEq(out.score_distribution.right.n_units, 2, "右批单元数");
    expectEq(out.score_distribution.buckets.length, 6, "得分分布分桶数");
    expectEq(out.score_distribution.left.mean_ratio, 0.75, "左批均分率");
    expectEq(out.score_distribution.right.mean_ratio, 0.25, "右批均分率");
    expectEq(out.score_distribution.left.verdict_counts, { pass: 3, fail: 1, invalid: 0, other: 0 }, "左批判定计数");
    expectEq(out.score_distribution.right.verdict_counts, { pass: 1, fail: 3, invalid: 0, other: 0 }, "右批判定计数");
    const full = out.score_distribution.buckets.find((b) => b.label === "1");
    const zero = out.score_distribution.buckets.find((b) => b.label === "0");
    expectEq({ left: full.left, right: full.right, delta: full.delta }, { left: 1, right: 0, delta: -1 }, "满桶对照");
    expectEq({ left: zero.left, right: zero.right, delta: zero.delta }, { left: 0, right: 1, delta: 1 }, "零桶对照");
    return "同域跨版本两批返回 rubric 版本与 6 桶得分分布对照，并标注「跨版本，分数不可直接比」且不给逐单元涨跌";
  },
  "us-bench-batch-compare.acc-bench-cmp-2": () => {
    const out = compareBatches(CMP_SAME_LEFT, CMP_SAME_RIGHT);
    expectEq(out.domain, { left: "legal", right: "legal", same: true }, "同域对照");
    expectEq(out.rubric_versions.same, true, "rubric 版本应判相同");
    expectEq(out.comparable, true, "同版本 comparable 应为 true");
    expectEq(out.warning, null, "同版本不应有警告");
    expectEq(out.score_distribution.left.mean_ratio, 0.625, "左批均分率");
    expectEq(out.score_distribution.right.mean_ratio, 0.625, "右批均分率");
    expectEq(out.score_distribution.delta.mean_ratio, 0, "单一总分差为 0（总分相同）");
    expectEq(out.score_distribution.left.verdict_counts.pass, 5, "左批 pass 数");
    expectEq(out.score_distribution.right.verdict_counts.pass, 5, "右批 pass 数");
    if (!Array.isArray(out.unit_changes) || out.unit_changes.length !== 4) {
      fail(`逐单元对照应列出 4 个单元，实际 ${JSON.stringify(out.unit_changes)}`);
    }
    const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));
    const pick = (unit) => {
      const row = byUnit.get(unit);
      if (!row) fail(`逐单元对照缺单元 ${unit}`);
      return { delta_score: row.delta_score, delta_ratio: row.delta_ratio, direction: row.direction };
    };
    expectEq(pick("legal/unit-a"), { delta_score: -1, delta_ratio: -0.5, direction: "down" }, "unit-a 变化");
    expectEq(pick("legal/unit-b"), { delta_score: 1, delta_ratio: 0.5, direction: "up" }, "unit-b 变化");
    expectEq(pick("legal/unit-c"), { delta_score: 0, delta_ratio: 0, direction: "same" }, "unit-c 变化");
    expectEq(pick("legal/unit-d"), { delta_score: 0, delta_ratio: 0, direction: "same" }, "unit-d 变化");
    expectEq(out.unit_change_summary, { up: 1, down: 1, same: 2, added: 0, removed: 0, total: 4 }, "变化方向汇总");
    return "同版本两批总分与分布相同（mean 0.625、pass 5/8）仍逐单元列出 unit-a 跌 -0.5 / unit-b 涨 +0.5 / 2 单元持平";
  },
  "us-bench-mcp-batch.acc-bench-mcp-1": () => {
    if (!lb) fail("market-catalog 缺 zhiyantai 条目（批量读的通道不在了）");
    if (!/知验台|zhiyantai/.test(demoSource)) fail(`demo 出处不指向知验台 MCP：${demoSource}`);
    // 批次声明的字段面：pipeline_list 的出处与批次语义在 demo.steps 里可见
    const steps = JSON.stringify(e.demo?.steps ?? []);
    if (!/pipeline_list|batch|批次/.test(steps)) fail("demo.steps 没有批次读取的语句");
    return `zhiyantai 在册且 demo 含批次读取语句（${demoSource}）`;
  },
  "us-bench-mcp-batch.acc-bench-mcp-2": () => {
    const auth = lb?.configTemplate?.headers?.Authorization ?? "";
    if (!auth) fail("law-bench 未声明 Authorization（鉴权门证据锚不在了）");
    return "zhiyantai 声明 Authorization（匿名必拒的证据锚在）";
  },
  "us-bench-same-address.acc-bench-addr-1": () => {
    if (e?.entry?.kind !== "web") fail(`entry.kind=${e?.entry?.kind}（应 web）`);
    if (e?.status?.kind !== "available") fail(`status.kind=${e?.status?.kind}（应 available）`);
    if (!String(e?.entry?.url ?? "").includes("zhiyantai.finddatatech.cloud")) fail(`入口不在知验台：${e?.entry?.url}`);
    return "评测结果与应用入口同址（知验台 web）且可用";
  },
  "us-bench-same-address.acc-bench-addr-2": () => {
    const ev = e?.evidence ?? {};
    if (ev.public_ok !== false) fail(`evidence.public_ok=${ev.public_ok}（应 false：公开面不可取数要如实记录）`);
    if (!ev.checked_at) fail("evidence.checked_at 为空（诚实记录必须带核验时刻）");
    return `public_ok=false 如实记录（checked_at ${String(ev.checked_at).slice(0, 10)}）`;
  },
  "us-bench-batch-provenance.acc-bench-pv-1": () => {
    for (const field of PROVENANCE_FIELDS) {
      if (!BATCH_FIELDS.includes(field)) fail(`批次字段口径缺 ${field}`);
    }
    const row = pvBatch({
      id: 61,
      prompt_fingerprint: `sha256:${PV_PROMPT_A.toUpperCase()}`,
    });
    const normalized = normalizeBatchRow(row);
    expectEq(normalized.model_version, PV_MODEL_V1, "批次元信息 model_version");
    expectEq(
      normalized.prompt_fingerprint,
      PV_PROMPT_A,
      "批次元信息 prompt_fingerprint（去 sha256: 前缀并归一为小写）",
    );
    const listed = listBatchGroups([row]);
    expectEq(listed.batches.length, 1, "批次列表条数");
    expectEq(listed.batches[0].model_version, PV_MODEL_V1, "列表批次 model_version");
    expectEq(listed.batches[0].prompt_fingerprint, PV_PROMPT_A, "列表批次 prompt_fingerprint");

    const left = pvBatch();
    const right = pvBatch({
      id: 62,
      scored_at: "2026-12-22T10:00:00Z",
      criteria_results: PV_RIGHT_CRITERIA,
    });
    const out = compareBatches(left, right);
    expectEq(out.provenance.status, "same", "同口径 provenance.status");
    expectEq(out.provenance.same, true, "同口径 provenance.same");
    expectEq(out.provenance.difference_source, "subject", "同口径差异归属");
    expectEq(out.requires_confirmation, false, "同口径不需显式确认");
    expectEq(out.warning, null, "同口径无口径警告");
    expectEq(out.batches.left.provenance.model_version, PV_MODEL_V1, "对照左批 model_version");
    expectEq(out.batches.left.provenance.prompt_fingerprint, PV_PROMPT_A, "对照左批 prompt_fingerprint");
    expectEq(out.batches.right.provenance.model_version, PV_MODEL_V1, "对照右批 model_version");
    expectEq(out.batches.right.provenance.prompt_fingerprint, PV_PROMPT_A, "对照右批 prompt_fingerprint");
    if (!Array.isArray(out.unit_changes) || out.unit_changes.length !== 2) {
      fail(`同口径应逐单元给出差异（期望 2 个单元，实际 ${JSON.stringify(out.unit_changes)}）`);
    }
    const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));
    expectEq(byUnit.get("legal/clause-a")?.direction, "down", "clause-a 变化方向");
    expectEq(byUnit.get("legal/clause-b")?.direction, "down", "clause-b 变化方向");
    return `批次元信息含 model_version+prompt_fingerprint（${PV_MODEL_V1} / ${PV_PROMPT_A.slice(0, 12)}…）；同指纹两批 difference_source=subject，逐单元差异 2 项`;
  },
  "us-bench-batch-provenance.acc-bench-pv-2": () => {
    const left = pvBatch();
    const right = pvBatch({
      id: 62,
      prompt_fingerprint: PV_PROMPT_B,
      criteria_results: PV_RIGHT_CRITERIA,
    });
    const out = compareBatches(left, right);
    if (!String(out.warning ?? "").startsWith(PROVENANCE_CHANGED_WARNING)) {
      fail(`对比结果未前置「口径已变」：warning=${JSON.stringify(out.warning)}`);
    }
    expectEq(out.warning, PROVENANCE_CHANGED_WARNING, "口径已变提示语");
    expectEq(out.requires_confirmation, true, "要求显式确认");
    expectEq(out.provenance_confirmed, false, "未确认标记");
    expectEq(out.provenance.status, "changed", "provenance.status");
    expectEq(out.provenance.changed_fields, ["prompt_fingerprint"], "changed_fields");
    expectEq(out.comparable, false, "未确认前 comparable=false");
    expectEq(out.unit_changes, null, "未确认前 unit_changes=null");
    expectEq(out.unit_change_summary, null, "未确认前 unit_change_summary=null");
    expectEq(out.score_distribution.delta, null, "未确认前 score_distribution.delta=null");
    if (!out.score_distribution.buckets.every((b) => b.delta === null)) {
      fail("未确认前分桶 delta 必须全为 null（不静默出差异数）");
    }
    if (!out.withheld?.fields?.includes("unit_changes")) fail("withheld.fields 缺 unit_changes");
    expectEq(out.withheld?.confirm_with, "confirm_provenance_change", "显式确认参数名");

    const confirmed = compareBatches(left, right, { confirmProvenanceChange: true });
    expectEq(confirmed.warning, PROVENANCE_CHANGED_WARNING, "确认后「口径已变」提示仍保留");
    expectEq(confirmed.provenance_confirmed, true, "确认标记");
    expectEq(confirmed.comparable, true, "确认后 comparable=true");
    if (!Array.isArray(confirmed.unit_changes) || confirmed.unit_changes.length !== 2) {
      fail("显式确认后应释放逐单元差异数");
    }
    if (!confirmed.score_distribution?.delta) fail("显式确认后应释放 score_distribution.delta");

    const modelChanged = compareBatches(left, pvBatch({ id: 63, model_version: PV_MODEL_V2 }));
    expectEq(modelChanged.provenance.changed_fields, ["model_version"], "model_version 变化字段");
    expectEq(modelChanged.requires_confirmation, true, "model_version 变化也要求确认");
    expectEq(modelChanged.unit_changes, null, "model_version 变化未确认不出差异数");
    return `指纹不同批次直接对比前置「口径已变」+ requires_confirmation=true 且差异数 withheld（unit_changes/delta/分桶 delta 均 null）；显式确认后释放差异数且提示保留；model_version 单变同样过门`;
  },
  "us-bench-batch-quarantine.acc-bench-q-1": () => {
    const rows = qbRows();
    const baseline = summarizeBenchDomains(rows, []);
    expectEq(baseline.domains.legal.batch_count, 3, "隔离前该域批次数");
    expectEq(baseline.domains.legal.pass_rate, 0.785714, "隔离前该域通过率");
    expectEq(baseline.domains.legal.mean_score_ratio, 0.5, "隔离前该域均分率");

    // 隔离必须附理由：缺理由直接拒绝。
    let reasonRefused = false;
    try {
      quarantineBatch([], { batchId: 16 });
    } catch (err) {
      reasonRefused = err.code === "REASON_REQUIRED";
    }
    if (!reasonRefused) fail("隔离缺理由未被拒（隔离必须附理由）");

    const dir = mkdtempSync(path.join(os.tmpdir(), "bench-quarantine-probe-"));
    try {
      const opts = { path: path.join(dir, "bench-batch-quarantine.json") };
      const marked = markBatchQuarantinedInStore(
        {
          batchId: 16,
          domain: "legal",
          reason: QB_REASON,
          actor: "eval-lead",
          at: "2026-12-29T08:00:00Z",
        },
        opts,
      );
      expectEq(marked.event.action, "quarantine", "隔离事件");
      expectEq(marked.status.status, "quarantined", "隔离状态");
      expectEq(marked.status.quarantine_reason, QB_REASON, "隔离理由");

      // 批次本身与隔离理由跨调用可查（从落盘账本重新读取）。
      const stored = getBatchQuarantineStatus(16, opts);
      expectEq(stored.quarantined, true, "落盘后可查隔离状态");
      expectEq(stored.quarantine_reason, QB_REASON, "落盘后可查隔离理由");

      const after = summarizeDomainsFromStore(rows, opts);
      expectEq(after.schema, "bench-domain-summary/v1", "领域汇总 schema");
      expectEq(after.domains.legal.batch_count, 2, "隔离后该域汇总批次数不再含离群批");
      expectEq(after.domains.legal.n_passed, 1, "隔离后该域汇总通过数");
      expectEq(after.domains.legal.n_criteria, 4, "隔离后该域汇总判据数");
      expectEq(after.domains.legal.pass_rate, 0.25, "隔离后该域汇总通过率");
      expectEq(after.domains.legal.mean_score_ratio, 0.25, "隔离后该域汇总均分率");
      expectEq(after.domains.legal.excluded_count, 1, "该域排除批次数");
      expectEq(after.domains.legal.excluded_batch_ids, [16], "该域排除批次 id");
      expectEq(after.domains.legal.quarantined[0]?.batch?.id, 16, "排除明细保留批次本体");
      expectEq(after.domains.legal.quarantined[0]?.batch?.score, 10, "排除明细保留原始得分");
      expectEq(after.domains.legal.quarantined[0]?.reason, QB_REASON, "排除明细保留隔离理由");
      const note = String(after.domains.legal.note ?? "");
      if (!note.includes("已排除隔离批次 #16")) fail(`隔离汇总未注明排除批次：note=${JSON.stringify(note)}`);
      if (!note.includes(QB_REASON)) fail(`隔离汇总未注明隔离理由：note=${JSON.stringify(note)}`);
      expectEq(after.domains.gov, baseline.domains.gov, "其他域不受隔离影响");
      expectEq(after.totals.excluded_count, 1, "总排除批次数");
      expectEq(after.quarantine.active_count, 1, "隔离账本活跃数");
      return `离群批次 #16 附理由隔离后，legal 域汇总批次数 3→2、通过率 0.785714→0.25，排除明细与汇总 note 保留批次本体和理由（落盘账本可查）；其他域不受影响`;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-bench-batch-quarantine.acc-bench-q-2": () => {
    const rows = qbRows();
    const baseline = summarizeBenchDomains(rows, []);
    const dir = mkdtempSync(path.join(os.tmpdir(), "bench-quarantine-revoke-probe-"));
    try {
      const opts = { path: path.join(dir, "bench-batch-quarantine.json") };
      markBatchQuarantinedInStore(
        {
          batchId: 16,
          domain: "legal",
          reason: QB_REASON,
          actor: "eval-lead",
          at: "2026-12-29T08:00:00Z",
        },
        opts,
      );
      expectEq(
        summarizeDomainsFromStore(rows, opts).domains.legal.excluded_count,
        1,
        "撤销前该域汇总排除该批",
      );

      // 撤销非静默：缺复核理由必须拒绝，且账本状态不变。
      let revokeRefused = false;
      try {
        revokeBatchQuarantineInStore({ batchId: 16 }, opts);
      } catch (err) {
        revokeRefused = err.code === "REASON_REQUIRED";
      }
      if (!revokeRefused) fail("撤销隔离缺理由未被拒（撤销必须非静默）");
      expectEq(getBatchQuarantineStatus(16, opts).status, "quarantined", "缺理由撤销被拒后仍隔离");

      const revoked = revokeBatchQuarantineInStore(
        {
          batchId: 16,
          reason: QB_REVIEW_REASON,
          actor: "reviewer",
          at: "2026-12-29T09:00:00Z",
        },
        opts,
      );
      expectEq(revoked.event.action, "revoke", "撤销事件");
      expectEq(revoked.status.status, "reinstated", "撤销后状态");
      expectEq(revoked.ledger.events.length, 2, "账本保留原隔离+撤销两条事件");
      expectEq(
        revoked.status.events.map((ev) => ev.action),
        ["quarantine", "revoke"],
        "账本事件序列",
      );
      expectEq(revoked.status.quarantine_reason, QB_REASON, "原隔离理由保留");
      expectEq(revoked.status.revocation_reason, QB_REVIEW_REASON, "撤销理由入账");

      const stored = getBatchQuarantineStatus(16, opts);
      expectEq(stored.quarantined, false, "落盘后可查已撤销");
      expectEq(stored.quarantine_reason, QB_REASON, "落盘后保留原隔离理由");
      expectEq(stored.revocation_reason, QB_REVIEW_REASON, "落盘后可查撤销理由");

      const restored = summarizeDomainsFromStore(rows, opts);
      expectEq(restored.domains.legal.batch_count, baseline.domains.legal.batch_count, "汇总批次数恢复含该批");
      expectEq(restored.domains.legal.pass_rate, baseline.domains.legal.pass_rate, "汇总通过率恢复");
      expectEq(restored.domains.legal.excluded_count, 0, "不再排除该批");
      expectEq(restored.domains.legal.included_batch_ids, [16, 14, 11], "汇总恢复含该批 id");
      expectEq(restored.domains.legal.reinstated[0]?.batch?.id, 16, "恢复明细保留原批");
      expectEq(
        restored.domains.legal.reinstated[0]?.revocation_reason,
        QB_REVIEW_REASON,
        "恢复明细含撤销理由",
      );
      const note = String(restored.domains.legal.note ?? "");
      if (!note.includes("已恢复经复核撤销隔离的批次 #16")) {
        fail(`撤销后汇总未注明恢复批次：note=${JSON.stringify(note)}`);
      }
      if (!note.includes(QB_REVIEW_REASON)) {
        fail(`撤销后汇总未注明撤销理由：note=${JSON.stringify(note)}`);
      }
      expectEq(restored.quarantine.active_count, 0, "撤销后活跃隔离数");
      expectEq(restored.quarantine.reinstated_count, 1, "撤销后恢复批次数");
      expectEq(restored.quarantine.event_count, 2, "撤销非静默：账本保留两条事件");
      return `复核撤销隔离需附理由（缺理由拒绝且状态不变），撤销事件入账（账本 2 条事件：quarantine→revoke），legal 域汇总通过率恢复 0.785714 且 note 注明恢复与原隔离理由`;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-bench-domain-units.acc-bench-units-1": () => {
    let domainList;
    let legal;
    try {
      domainList = load("test/fixtures/bench/domain-list-2026-12-28.json");
      legal = load("test/fixtures/bench/domain-units-legal-2026-12-28.json");
    } catch (err) {
      fail(`domain_list / domain_units 回执夹具读不出（${err?.message ?? err}）`);
    }
    const listView = buildDomainListView(domainList.rows);
    for (const domain of ["legal", "gov", "ontology"]) {
      if (!listView.available_domains.includes(domain)) {
        fail(`domain_list 缺评测域 ${domain}（available=${listView.available_domains.join(",")}）`);
      }
    }
    const unitsView = buildDomainUnitsView(legal.rows, {
      domain: "legal",
      domainKey: "legal",
    });
    if (unitsView.units.length === 0) fail("domain_units(domain=legal) 返回空列表");
    for (const [i, row] of unitsView.units.entries()) {
      for (const field of REQUIRED_UNIT_FIELDS) {
        if (!(field in row)) fail(`domain_units(legal) 第 ${i + 1} 条缺字段 ${field}`);
      }
    }
    const ontologyKey = listView.eval_domains.find((entry) => entry.domain === "ontology")?.domain_key;
    return `domain_list 含 legal/gov/ontology（ontology 活键 ${ontologyKey}）；domain_units(domain=legal) 返回 ${unitsView.units.length} 条，每条含 ${REQUIRED_UNIT_FIELDS.join("/")}（2026-12-28 真实回执夹具）`;
  },
  "us-bench-domain-units.acc-bench-units-2": () => {
    if (!lb) fail("market-catalog 缺 zhiyantai 条目（鉴权门证据锚不在了）");
    const auth = lb?.configTemplate?.headers?.Authorization ?? "";
    if (!auth) fail("zhiyantai 未声明 Authorization（网关鉴权门证据锚不在了）");
    if (e?.access !== "auth") fail(`bench access=${e?.access}（应 auth：需登录）`);
    const ev = e?.evidence ?? {};
    if (ev.public_ok !== false) fail(`evidence.public_ok=${ev.public_ok}（应 false：匿名不返回评测数据）`);
    return "未登录或凭据失效被网关鉴权拒绝（zhiyantai 声明 Authorization，bench access=auth 且 evidence.public_ok=false）";
  },
  "us-bench-verdict-export.acc-bench-ve-1": () => {
    const detail = {
      id: 41,
      domain: "legal",
      subject_kind: "pack",
      subject_key: "contract-sale",
      subject_version: "v4",
      rubric_name: "contract_sale_v2",
      ruler_kind: "checker-set",
      ruler_key: "data-checks:qa-pair",
      ruler_digest: "d".repeat(64),
      ruling_domain_path: "legal",
      gate: "all-pass",
      outcome: "fail",
      provisional: false,
      completed_at: "2026-12-29T04:00:00Z",
      criteria_results: [
        {
          criterion_id: "legal/clause-a::body-nonempty",
          title: "body-nonempty",
          verdict: "PASS",
          reasoning: "正文存在",
        },
        {
          criterion_id: "legal/clause-a::party-present",
          title: "party-present",
          verdict: "PASS",
          reasoning: "主体齐全",
        },
        {
          criterion_id: "legal/clause-b::body-nonempty",
          title: "body-nonempty",
          verdict: "PASS",
          reasoning: "正文存在",
        },
        {
          criterion_id: "legal/clause-b::party-present",
          title: "party-present",
          verdict: "FAIL",
          reasoning: "缺签约主体",
        },
      ],
    };
    const dir = mkdtempSync(path.join(os.tmpdir(), "bench-verdict-export-probe-"));
    try {
      const doc = buildVerdictExport(detail, { exportedAt: "2026-12-29T05:00:00Z" });
      expectEq(doc.schema, BATCH_VERDICT_EXPORT_SCHEMA, "导出 schema");
      expectEq(doc.exported_at, "2026-12-29T05:00:00Z", "导出时间");
      expectEq(doc.batch.id, 41, "批次 id");
      expectEq(doc.batch.domain, "legal", "批次领域");
      expectEq(doc.items.length, 4, "逐条判定条数");
      expectEq(
        doc.items.map((item) => item.verdict),
        ["pass", "pass", "pass", "fail"],
        "逐条判定归一化结果",
      );
      expectEq(doc.items[3].reasoning, "缺签约主体", "逐条判定理由");
      expectEq(doc.overall.verdict, "fail", "总判定与逐条聚合一致（含 FAIL → fail）");
      expectEq(doc.overall.verdict_source, "aggregated_from_items", "总判定来源为逐条聚合");
      expectEq(
        doc.overall.counts,
        { pass: 3, fail: 1, invalid: 0, other: 0 },
        "逐条计数",
      );
      expectEq(doc.overall.n_passed, 3, "通过条数");
      expectEq(doc.overall.n_criteria, 4, "通过率分母");
      expectEq(doc.overall.pass_rate, 0.75, "通过率");
      expectEq(doc.overall.matches_reported, true, "与报告总判定一致");
      expectEq(doc.overall.denominator_rule, OVERALL_DENOMINATOR_RULE, "分母规则写入产物");
      expectEq(
        doc.overall.aggregation_rule,
        OVERALL_AGGREGATION_RULE,
        "聚合规则写入产物",
      );

      // 机读文件落盘后读回，逐条与总判定保持完整
      const target = path.join(dir, "batch-41-verdict.json");
      writeVerdictExportFile(doc, target);
      const parsed = readVerdictExportFile(target);
      expectEq(parsed.schema, BATCH_VERDICT_EXPORT_SCHEMA, "落盘文件 schema");
      expectEq(parsed.items.length, 4, "落盘文件逐条判定条数");
      expectEq(parsed.overall.verdict, "fail", "落盘文件总判定");
      expectEq(parsed.overall.pass_rate, 0.75, "落盘文件通过率");
      expectEq(
        JSON.parse(renderVerdictExportJson(doc)).items[3].criterion_id,
        "legal/clause-b::party-present",
        "JSON 渲染保留末条判定",
      );
      return `已完成批次 41 导出 ${doc.schema}：items 4 条（3 pass / 1 fail）落盘可读回，overall.verdict=fail、pass_rate=0.75 与逐条聚合规则一致`;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  "us-bench-verdict-export.acc-bench-ve-2": () => {
    const qReason = "样例集错版：该判据不在本次评测口径内";
    const detail = {
      id: 42,
      domain: "legal",
      outcome: "pass",
      criteria_results: [
        { criterion_id: "c1", title: "正文字段", verdict: "PASS" },
        { criterion_id: "c2", title: "主体字段", verdict: "PASS" },
        {
          criterion_id: "c3",
          title: "错版判据",
          verdict: "FAIL",
          reasoning: "样例集错版导致的误判",
          quarantined: true,
          quarantine_reason: qReason,
          quarantined_at: "2026-12-29T04:30:00Z",
          actor: "eval-lead",
        },
      ],
    };
    const doc = buildVerdictExport(detail);
    expectEq(doc.overall.n_items_total, 3, "批次总条目数");
    expectEq(doc.overall.n_items_included, 2, "计入判定的条目数");
    expectEq(doc.overall.n_quarantined, 1, "隔离条目数");
    expectEq(doc.quarantined.count, 1, "隔离节条数");
    expectEq(doc.quarantined.excluded_from_denominator, true, "隔离节排除分母声明");
    expectEq(doc.quarantined.items[0]?.criterion_id, "c3", "隔离条目身份");
    expectEq(doc.quarantined.items[0]?.reason, qReason, "隔离原因注明");
    expectEq(doc.quarantined.items[0]?.verdict_raw, "FAIL", "隔离条目保留原始判定");
    expectEq(
      doc.items.map((item) => item.criterion_id),
      ["c1", "c2"],
      "隔离条目不混入 items",
    );
    expectEq(
      doc.overall.counts,
      { pass: 2, fail: 0, invalid: 0, other: 0 },
      "隔离条目不混入计数",
    );
    expectEq(doc.overall.n_criteria, 2, "隔离条目不进通过率分母");
    expectEq(doc.overall.pass_rate, 1, "通过率仅按未隔离条目计算");
    expectEq(doc.overall.verdict, "pass", "总判定仅按未隔离条目聚合");

    // 缺隔离原因 fail closed，不静默导出无理由的隔离
    let refusedReason = false;
    try {
      buildVerdictExport({
        id: 42,
        criteria_results: [
          { criterion_id: "c1", verdict: "PASS" },
          { criterion_id: "c2", verdict: "FAIL", quarantined: true },
        ],
      });
    } catch (err) {
      refusedReason = err?.code === "QUARANTINE_REASON_REQUIRED";
    }
    expectEq(refusedReason, true, "隔离条目缺原因拒绝导出");

    // 批次级隔离账本（us-bench-batch-quarantine 上游）整批条目进隔离节
    const ledger = quarantineBatch([], {
      batchId: 43,
      reason: "离群批次：rubric 配错",
      at: "2026-12-29T04:40:00Z",
      actor: "steward",
    });
    const batchDoc = buildVerdictExport(
      {
        id: 43,
        domain: "legal",
        outcome: "fail",
        criteria_results: [
          { criterion_id: "c1", verdict: "PASS" },
          { criterion_id: "c2", verdict: "FAIL" },
        ],
      },
      { quarantineLedger: ledger },
    );
    expectEq(batchDoc.items.length, 0, "批次级隔离后 items 为空");
    expectEq(batchDoc.quarantined.count, 2, "批次级隔离全部条目单列");
    expectEq(
      batchDoc.quarantined.items.every(
        (item) =>
          item.reason === "离群批次：rubric 配错" && item.quarantine_scope === "batch",
      ),
      true,
      "批次级隔离注明原因与范围",
    );
    expectEq(batchDoc.overall.n_criteria, 0, "批次级隔离不进分母");
    expectEq(batchDoc.overall.verdict, "inconclusive", "无有效判定时总判定 inconclusive");
    expectEq(
      batchDoc.batch_quarantine.status,
      "quarantined",
      "批次隔离状态透出",
    );
    return `隔离条目 c3 单列 quarantined 节并注明原因「${qReason}」，items 仅 2 条、分母=2、pass_rate=1、overall=pass；缺原因拒绝导出；批次级隔离账本整批隔离（n_criteria=0 → inconclusive）`;
  },
  "us-bench-rubric-config.acc-bench-rubric-1": async () => {
    // 判词（2026-12-28 只读注解 + 合成契约样例；prompt_create /
    // self_heal_pipeline_run 经脚本化 MCP 传输驱动本仓真实域级客户端 +
    // 真实临时配置 store，非真实线上写面回执，蓝图故事保持 draft）：
    // 注解登记 prompt_create / prompt_delete / prompt_get / self_heal_pipeline_run；
    // 某域经 prompt_create 创建 prompt 并绑定到本域配置，再跑 self_heal_pipeline_run →
    // 入参取该域配置的 rubric / temperature / contract_type，回执归一化出
    // run_id / score / n_passed / n_criteria 且带该域 prompt_name。
    const annotations = load("market-annotations.json");
    const entry = annotations?.entries?.zhiyantai;
    if (!entry) fail("market-annotations 缺 zhiyantai 条目");
    const tools = entry?.annotation?.tools ?? {};
    for (const t of ["prompt_create", "prompt_delete", "prompt_get", "self_heal_pipeline_run"]) {
      if (!tools[t]?.canonical?.brief) fail(`market-annotations 缺 zhiyantai.${t} 工具注解`);
    }
    if (!entry?.annotation?.provenance?.updatedAt) {
      fail("zhiyantai 注解缺 provenance.updatedAt（出处锚不在了）");
    }
    let fixture;
    try {
      fixture = load("test/fixtures/bench/domain-rubric-config-2026-12-28.json");
    } catch (err) {
      fail(`按域评分配置契约样例读不出（${err?.message ?? err}）`);
    }
    if (
      fixture?._fixture?.kind !== "synthetic-contract-shape" ||
      fixture?._fixture?.not_a_receipt !== true
    ) {
      fail("按域评分配置样例必须显式标注合成契约形状（非真实写面回执）");
    }
    const legalInput = fixture.configs.legal;
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "bench-rubric-probe-"));
    try {
      const storeOpts = {
        path: path.join(tmpDir, "domain-config.json"),
        at: "2026-12-28T00:00:00Z",
      };
      // 先配置 rubric / temperature / contract_type；prompt 交由 prompt_create 创建后绑定。
      setDomainEvalConfig(
        {
          domain: "legal",
          rubric_name: legalInput.rubric_name,
          temperature: legalInput.temperature,
          contract_type: legalInput.prompt.contract_type,
        },
        storeOpts,
      );
      setDomainEvalConfig(
        {
          domain: "ontology",
          rubric_name: "dataset-entity-declaration",
          prompt: "ontology_p1",
          temperature: 0,
          contract_type: "dataset",
        },
        storeOpts,
      );
      const ontologyBefore = JSON.stringify(
        getDomainEvalConfig("ontology", { path: storeOpts.path }),
      );
      const prompts = new Map();
      const { toolCalls, transport } = scriptedRubricMcp({
        prompt_create: (args) => {
          const record = {
            id: 9001,
            ...args,
            source: "local",
            created_at: "2026-12-28T00:00:00+00:00",
          };
          prompts.set(record.name, record);
          return record;
        },
        prompt_get: (args) => {
          const record = prompts.get(args.name);
          if (!record) {
            return {
              __toolError: `Error calling tool 'prompt_get': Prompt not found: '${args.name}'`,
            };
          }
          return record;
        },
        self_heal_pipeline_run: () => fixture.self_heal_result,
      });
      const opts = { ...storeOpts, env: RUBRIC_PROBE_ENV, transport };

      const created = await createDomainPrompt(
        {
          domain: "legal",
          name: legalInput.prompt.name,
          contract_type: legalInput.prompt.contract_type,
          purpose: legalInput.prompt.purpose,
          content: legalInput.prompt.content,
        },
        opts,
      );
      expectEq(
        toolCalls.map((c) => c.name),
        ["prompt_create"],
        "创建 prompt 应调用 prompt_create 一次",
      );
      if (created.config.domain !== "legal" || created.config.prompt_name !== legalInput.prompt.name) {
        fail(`prompt_create 未把 prompt 绑定到 legal 域配置：${JSON.stringify(created.config.prompt_name)}`);
      }
      if (created.config.configured !== true) {
        fail("legal 域配置在 prompt_create 绑定后应已配齐");
      }
      const legalStored = getDomainEvalConfig("legal", { path: storeOpts.path });
      if (legalStored.prompt_name !== legalInput.prompt.name) {
        fail("legal 配置落盘后未读到 prompt_name");
      }
      if (missingDomainConfigFields(legalStored).length !== 0) {
        fail(`legal 配置落盘后仍缺字段：${missingDomainConfigFields(legalStored).join(", ")}`);
      }
      if (
        JSON.stringify(getDomainEvalConfig("ontology", { path: storeOpts.path })) !== ontologyBefore
      ) {
        fail("创建 legal prompt 误改了 ontology 配置");
      }

      const beforeRun = toolCalls.length;
      const receipt = await runDomainSelfHeal("legal", { max_iterations: 1 }, opts);
      const runCalls = toolCalls.slice(beforeRun);
      expectEq(
        runCalls.map((c) => c.name),
        ["prompt_get", "self_heal_pipeline_run"],
        "self-heal 先 prompt_get 确认本域 prompt 再跑流水线",
      );
      expectEq(
        runCalls[1].args,
        {
          contract_type: legalInput.prompt.contract_type,
          rubric: legalInput.rubric_name,
          temperature: legalInput.temperature,
          max_iterations: 1,
        },
        "self_heal_pipeline_run 入参取本域 rubric / temperature / contract_type",
      );
      for (const field of ["run_id", "score", "n_passed", "n_criteria"]) {
        if (receipt[field] === null || receipt[field] === undefined) {
          fail(`self_heal 回执缺 ${field}`);
        }
      }
      if (receipt.run_id !== 9101) fail(`run_id 应为 9101，实为 ${receipt.run_id}`);
      if (receipt.score !== 4 || receipt.n_passed !== 4 || receipt.n_criteria !== 5) {
        fail(
          `回执分数/判据数不符：score=${receipt.score} n_passed=${receipt.n_passed} n_criteria=${receipt.n_criteria}`,
        );
      }
      if (receipt.rubric_name !== legalInput.rubric_name) fail("回执 rubric_name 与本域配置不一致");
      if (receipt.prompt_name !== legalInput.prompt.name) fail("回执 prompt_name 与本域配置不一致");
      if (receipt.temperature !== legalInput.temperature) fail("回执 temperature 与本域配置不一致");
      if (receipt.domain !== "legal") fail(`回执 domain=${receipt.domain}（应 legal）`);

      // 冲突覆盖在发请求前拒绝（不产生额外 MCP 调用）。
      const callsBeforeConflict = toolCalls.length;
      let refused = false;
      try {
        await runDomainSelfHeal("legal", { rubric: "other_rubric" }, opts);
      } catch (err) {
        refused = /rubric is fixed by config/.test(String(err?.message ?? err));
      }
      if (!refused) fail("冲突的 rubric 覆盖未在发请求前拒绝");
      if (toolCalls.length !== callsBeforeConflict) fail("冲突覆盖被拒前发出了 MCP 请求");

      return `注解登记 prompt_create/delete/get+self_heal_pipeline_run（updatedAt ${entry.annotation.provenance.updatedAt}）；` +
        `legal 经 prompt_create 建 ${created.config.prompt_name} 并绑定本域，` +
        `self_heal_pipeline_run 入参 rubric=${legalInput.rubric_name} temperature=${legalInput.temperature} → ` +
        `run_id=${receipt.run_id} score=${receipt.score} n_passed=${receipt.n_passed} n_criteria=${receipt.n_criteria}；` +
        "ontology 配置未被改动，冲突覆盖在发请求前拒绝（脚本化 MCP + 合成契约样例，非真实线上写面回执，蓝图保持 draft）";
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  },
  "us-bench-rubric-config.acc-bench-rubric-2": async () => {
    // 判词（2026-12-28 只读 ruler_list / pipeline_list 回执 + 合成批次样例；
    // pipeline_list 经脚本化 MCP 传输驱动本仓真实域级客户端 + 真实临时配置 store，
    // 非真实写面回执）：legal 与 ontology 分别配置不同 rubric_name → 对各域跑
    // pipeline_list → 返回批次 rubric_name 均等于该域配置，域间不串配置；
    // 显式本域但 rubric 不一致列 mismatched，两域同 rubric 标 isolation_ok=false。
    let fixture;
    let live;
    try {
      fixture = load("test/fixtures/bench/domain-rubric-config-2026-12-28.json");
      live = load("test/fixtures/bench/ruler-list-by-domain-2026-12-28.json");
    } catch (err) {
      fail(`按域配置/只读回执夹具读不出（${err?.message ?? err}）`);
    }
    if (fixture?._fixture?.not_a_receipt !== true) fail("批次样例必须显式标注非真实回执");
    if (live?._fixture?.kind !== "live-read-receipt") fail("ruler/pipeline 夹具应为 2026-12-28 只读回执");
    for (const [canon, rubric] of [
      ["legal", "contract_sale_v2"],
      ["ontology", "dataset-entity-declaration"],
    ]) {
      const rows = live?.results?.[canon]?.ruler_list ?? [];
      if (!rows.some((r) => r.name === rubric)) {
        fail(`${canon} 实读 ruler_list 缺 rubric ${rubric}`);
      }
    }
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "bench-rubric-probe-"));
    try {
      const storeOpts = {
        path: path.join(tmpDir, "domain-config.json"),
        at: "2026-12-28T00:00:00Z",
      };
      setDomainEvalConfig(fixture.configs.legal, storeOpts);
      setDomainEvalConfig(fixture.configs.ontology, storeOpts);
      const { toolCalls, transport } = scriptedRubricMcp({
        pipeline_list: () => fixture.pipeline_rows,
      });
      const opts = { ...storeOpts, env: RUBRIC_PROBE_ENV, transport };

      const legal = await pipelineListForDomain("legal", { limit: 20 }, opts);
      const ontology = await pipelineListForDomain("ontology", { limit: 10 }, opts);
      expectEq(
        toolCalls.map((c) => c.name),
        ["pipeline_list", "pipeline_list"],
        "两域各调一次 pipeline_list",
      );
      expectEq(toolCalls[0].args, { limit: 20 }, "legal pipeline_list 入参");
      expectEq(toolCalls[1].args, { limit: 10 }, "ontology pipeline_list 入参");

      if (legal.domain !== "legal" || legal.configured_rubric_name !== "contract_sale_v2") {
        fail(`legal 视图 rubric=${legal.configured_rubric_name}（应 contract_sale_v2）`);
      }
      if (legal.count !== 2) fail(`legal 批次应为 2，实为 ${legal.count}`);
      expectEq(legal.batches.map((b) => b.id), [9301, 9302], "legal 批次 id");
      for (const b of legal.batches) {
        if (b.rubric_name !== legal.configured_rubric_name) {
          fail(`legal 批次 ${b.id} rubric=${b.rubric_name}`);
        }
      }
      if (legal.mismatched_count !== 1) {
        fail(`legal 显式本域错 rubric 应列 mismatched=1，实为 ${legal.mismatched_count}`);
      }
      if (legal.isolation_ok !== true) fail("legal 与 ontology 配不同 rubric_name 应判隔离");

      if (
        ontology.domain !== "ontology" ||
        ontology.configured_rubric_name !== "dataset-entity-declaration"
      ) {
        fail(`ontology 视图 rubric=${ontology.configured_rubric_name}（应 dataset-entity-declaration）`);
      }
      if (ontology.count !== 1) fail(`ontology 批次应为 1，实为 ${ontology.count}`);
      expectEq(ontology.batches.map((b) => b.id), [9304], "ontology 批次 id");
      for (const b of ontology.batches) {
        if (b.rubric_name !== ontology.configured_rubric_name) {
          fail(`ontology 批次 ${b.id} rubric=${b.rubric_name}`);
        }
      }
      if (ontology.batches.some((b) => b.rubric_name === legal.configured_rubric_name)) {
        fail("ontology 批次混入 legal 配置的 rubric");
      }
      if (ontology.isolation_ok !== true) fail("ontology 应判域间隔离");

      // 两域配置同一 rubric_name：经真实 store 改 legal 后如实标 shared_rubric_with / isolation_ok=false。
      setDomainEvalConfig(
        { domain: "legal", rubric_name: fixture.configs.ontology.rubric_name },
        storeOpts,
      );
      const shared = await pipelineListForDomain("legal", { limit: 20 }, opts);
      if (shared.isolation_ok !== false || !shared.shared_rubric_with.includes("ontology")) {
        fail("两域同 rubric_name 未如实标 shared_rubric_with / isolation_ok=false");
      }

      // 2026-12-28 实读 pipeline_list（6 条均无 domain 字段）：只按 rubric_name 归属。
      setDomainEvalConfig(
        { domain: "legal", rubric_name: fixture.configs.legal.rubric_name },
        storeOpts,
      );
      const liveMcp = scriptedRubricMcp({ pipeline_list: () => live.results.pipeline_list });
      const liveOpts = { ...storeOpts, env: RUBRIC_PROBE_ENV, transport: liveMcp.transport };
      const liveLegal = await pipelineListForDomain("legal", { limit: 20 }, liveOpts);
      const liveOntology = await pipelineListForDomain("ontology", { limit: 20 }, liveOpts);
      if (liveLegal.count !== 6) fail(`live pipeline_list legal 应命中 6 条，实为 ${liveLegal.count}`);
      if (liveOntology.count !== 0) {
        fail(`live pipeline_list ontology 不得串入 legal 批次，实为 ${liveOntology.count}`);
      }

      return `legal(rubric=${fixture.configs.legal.rubric_name}) ${legal.count} 条 / ontology(rubric=${fixture.configs.ontology.rubric_name}) ${ontology.count} 条，` +
        `批次 rubric_name 均等于各域配置；显式错 rubric 列 mismatched=${legal.mismatched_count}，` +
        "同 rubric 负例 isolation_ok=false；2026-12-28 只读 pipeline_list 6 条仅归 legal、ontology 0 条" +
        "（真实客户端 + 真实临时配置 store + 脚本化 MCP，合成批次样例 + 只读回执，非真实写面回执）";
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail(`unknown story/scenario pair — 判据未定义（不是 pass）`);
console.log(`pass ${story}.${scenario}: ${await check()}`);