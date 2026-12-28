// 按域管理评测配置（us-bench-rubric-config）测试
// Run: node --test test/bench-rubric-config.test.mjs
//
// 覆盖蓝图场景 acc-bench-rubric-1 / acc-bench-rubric-2：
//   • 法 / 政 / 本体三域各自保存 rubric_name / prompt / temperature，
//     改一域不误伤另一域；
//   • 某域创建 prompt（prompt_create）→ 跑 self_heal_pipeline_run：
//     调用参数取该域配置的 rubric + temperature，返回
//     run_id / score / n_passed / n_criteria，并带 prompt_name；
//   • 两域配置不同 rubric_name → 各域 pipeline_list 只返回
//     rubric_name 与本域配置一致的批次，域间不串配置；
//   • 配置缺失/不完整/覆盖冲突在发请求前拒绝；prompt_get/prompt_delete
//     与 corrupt store fail-closed；
//   • MCP 工具面 bench_domain_config_set/get、bench_domain_prompt_*、
//     bench_domain_self_heal_run、bench_domain_pipeline_list；
//   • 2026-12-28 实读只读回执（ruler_list / prompt_list / pipeline_list）
//     字段形状核对（写面回执为合成契约样例，非真实调用回执）。

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { REFUSALS, BenchProposalError } from "../lib/bench-proposal-client.js";
import {
  DOMAIN_SELF_HEAL_SCHEMA,
  buildDomainPipelineListView,
  buildSelfHealRunArgs,
  domainConfigView,
  emptyDomainConfig,
  mergeDomainEvalConfig,
  missingDomainConfigFields,
  normalizeConfigDomain,
  normalizeDomainConfigInput,
  normalizeDomainConfigStoreDoc,
  normalizeDomainSelfHealReceipt,
} from "../lib/bench-rubric-config.js";
import {
  BENCH_DOMAIN_CONFIG_ENV,
  bindDomainPromptInStore,
  clearDomainPromptBindingInStore,
  getDomainEvalConfig,
  listDomainEvalConfigs,
  readDomainConfigDoc,
  resolveDomainConfigPath,
  setDomainEvalConfig,
} from "../lib/bench-rubric-config-store.js";
import {
  createDomainPrompt,
  deleteDomainPrompt,
  fetchPromptList,
  getDomainPrompt,
  pipelineListForDomain,
  runDomainSelfHeal,
} from "../lib/bench-pipeline-client.js";
import {
  toolDomainConfigGet,
  toolDomainConfigSet,
  toolDomainPipelineList,
  toolDomainPromptCreate,
  toolDomainPromptDelete,
  toolDomainPromptGet,
  toolDomainSelfHealRun,
} from "../server/bench-ops-mcp.js";

const CONTRACT_FIXTURE = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/bench/domain-rubric-config-2026-12-28.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const LIVE_READ_FIXTURE = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/bench/ruler-list-by-domain-2026-12-28.json",
      import.meta.url,
    ),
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

function tempConfigPath() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bench-domain-config-test-"));
  return {
    dir,
    file: path.join(dir, "domain-config.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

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

/**
 * Scripted zhiyantai MCP transport. Handlers are keyed by tool name and receive
 * the tool arguments; every JSON-RPC request is recorded in `sent`.
 */
function scriptedMcp(handlers = {}) {
  const sent = [];
  const toolCalls = [];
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
      const name = req.body.params?.name;
      const args = req.body.params?.arguments ?? {};
      toolCalls.push({ name, args });
      const handler = handlers[name];
      if (!handler) {
        return response(200, {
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
        return response(200, {
          jsonrpc: "2.0",
          id: req.body.id,
          result: { isError: true, content: [{ type: "text", text: out.__toolError }] },
        });
      }
      return response(200, {
        jsonrpc: "2.0",
        id: req.body.id,
        result: { structuredContent: { result: out } },
      });
    }
    throw new Error(`unexpected method ${method}`);
  };
  return { sent, toolCalls, transport };
}

function scriptedPromptHandlers({ existingPrompt = CONTRACT_FIXTURE.prompt_record } = {}) {
  const prompts = new Map();
  if (existingPrompt) prompts.set(existingPrompt.name, existingPrompt);
  return {
    prompt_get: (args) => {
      const record = prompts.get(args.name);
      if (!record) {
        return { __toolError: `Error calling tool 'prompt_get': Prompt not found: '${args.name}'` };
      }
      return record;
    },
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
    prompt_delete: (args) => {
      const found = [...prompts.values()].find((p) => p.id === args.prompt_id);
      if (found) prompts.delete(found.name);
      return { deleted: true, prompt_id: args.prompt_id };
    },
    prompt_list: () => [],
  };
}

// ── pure config rules ─────────────────────────────────────────────────────────

test("domain 规范化：legal / gov / ontology，data-ontology 别名可用，未知域拒绝", () => {
  assert.equal(normalizeConfigDomain("legal"), "legal");
  assert.equal(normalizeConfigDomain("gov"), "gov");
  assert.equal(normalizeConfigDomain("ontology"), "ontology");
  assert.equal(normalizeConfigDomain("data-ontology"), "ontology");
  assert.throws(() => normalizeConfigDomain("unknown"), RangeError);
});

test("配置输入校验：rubric / prompt / temperature 不合法在写盘前拒绝", () => {
  assert.throws(
    () => normalizeDomainConfigInput({ domain: "legal", rubric_name: "  " }),
    /rubric_name/,
  );
  assert.throws(
    () => normalizeDomainConfigInput({ domain: "legal", temperature: 2.5 }),
    /temperature/,
  );
  assert.throws(
    () => normalizeDomainConfigInput({ domain: "legal", temperature: -0.1 }),
    /temperature/,
  );
  assert.throws(
    () => normalizeDomainConfigInput({ domain: "legal", temperature: "hot" }),
    /temperature/,
  );
  assert.throws(
    () => normalizeDomainConfigInput({ domain: "legal", prompt: { content: "x" } }),
    /prompt.name/,
  );
  assert.throws(
    () => normalizeDomainConfigInput({ domain: "legal" }),
    /at least one/,
  );
  const patch = normalizeDomainConfigInput({
    domain: "legal",
    rubric_name: " contract_sale_v2 ",
    prompt: {
      name: "legal_p1",
      contract_type: "sale",
      purpose: "drafting",
      content: "正文",
    },
    temperature: 0,
  });
  assert.equal(patch.domain, "legal");
  assert.equal(patch.rubric_name, "contract_sale_v2");
  assert.equal(patch.prompt_name, "legal_p1");
  assert.equal(patch.prompt_content, "正文");
  assert.equal(patch.prompt_contract_type, "sale");
  assert.equal(patch.contract_type, "sale", "prompt.contract_type fills contract_type");
  assert.equal(patch.temperature, 0, "temperature 0 is a valid configured value");
});

test("store 文档校验 fail-closed：未知槽、错域、坏 schema 均抛错", () => {
  assert.throws(
    () => normalizeDomainConfigStoreDoc({ schema: "wrong/v9", domains: {} }),
    /unsupported/,
  );
  assert.throws(
    () => normalizeDomainConfigStoreDoc({ domains: { mars: {} } }),
    /unknown bench domain/,
  );
  assert.throws(
    () => normalizeDomainConfigStoreDoc({ domains: { legal: { domain: "gov" } } }),
    /mismatched domain/,
  );
  const empty = normalizeDomainConfigStoreDoc(null);
  assert.deepEqual(empty.domains, {});
  const view = domainConfigView(null);
  assert.equal(view.configured, false);
  assert.deepEqual(view.missing_fields, [
    "rubric_name",
    "prompt_name",
    "temperature",
    "contract_type",
  ]);
});

test("merge 只改本域字段，temperature 0 保留，缺字段列出 missing", () => {
  const base = mergeDomainEvalConfig(emptyDomainConfig("legal"), {
    domain: "legal",
    rubric_name: "contract_sale_v2",
    updated_at: "t1",
  });
  assert.equal(base.rubric_name, "contract_sale_v2");
  assert.equal(base.temperature, null);
  assert.ok(missingDomainConfigFields(base).includes("temperature"));
  const withPrompt = mergeDomainEvalConfig(base, {
    domain: "legal",
    prompt_name: "legal_p1",
    prompt_content: "正文",
    prompt_contract_type: "sale",
    contract_type: "sale",
    temperature: 0,
    updated_at: "t2",
  });
  assert.equal(withPrompt.temperature, 0);
  assert.equal(missingDomainConfigFields(withPrompt).length, 0);
  const onlyTemp = mergeDomainEvalConfig(withPrompt, {
    domain: "legal",
    temperature: 0.4,
    updated_at: "t3",
  });
  assert.equal(onlyTemp.temperature, 0.4);
  assert.equal(onlyTemp.rubric_name, "contract_sale_v2");
  assert.equal(onlyTemp.prompt_name, "legal_p1");
  assert.throws(
    () => mergeDomainEvalConfig(withPrompt, { domain: "gov", temperature: 0.1 }),
    /cannot merge/,
  );
});

// ── store isolation ───────────────────────────────────────────────────────────

test("按域配置落盘隔离：改 legal 不动 ontology / gov，列表三域各自独立", () => {
  const tmp = tempConfigPath();
  try {
    const opts = { path: tmp.file, at: "2026-12-28T00:00:00Z" };
    const legal = setDomainEvalConfig(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: {
          name: "legal_p1",
          contract_type: "sale",
          purpose: "drafting",
          content: "法律域正文",
        },
        temperature: 0.2,
      },
      opts,
    );
    assert.equal(legal.view.configured, true);
    assert.equal(legal.view.domain, "legal");
    assert.equal(legal.view.rubric_name, "contract_sale_v2");
    assert.equal(legal.view.temperature, 0.2);
    assert.equal(legal.view.shared_rubric_with.length, 0);

    const ontology = setDomainEvalConfig(
      {
        domain: "data-ontology",
        rubric_name: "dataset-entity-declaration",
        prompt: "ontology_p1",
        temperature: 0,
        contract_type: "dataset",
      },
      opts,
    );
    assert.equal(ontology.view.domain, "ontology");
    assert.equal(ontology.view.domain_key, "data-ontology");
    assert.equal(ontology.view.rubric_name, "dataset-entity-declaration");

    // Update legal temp/rubric only — ontology slot must stay byte-for-byte equal.
    const ontologyBefore = JSON.stringify(getDomainEvalConfig("ontology", { path: tmp.file }));
    setDomainEvalConfig(
      { domain: "legal", rubric_name: "contract_sale_v2", temperature: 0.7 },
      opts,
    );
    const ontologyAfter = JSON.stringify(getDomainEvalConfig("ontology", { path: tmp.file }));
    assert.equal(ontologyAfter, ontologyBefore, "改 legal 不得误伤 ontology");

    const listed = listDomainEvalConfigs({ path: tmp.file });
    assert.equal(listed.count, 2);
    assert.deepEqual(listed.configured_domains, ["legal", "ontology"]);
    assert.equal(listed.by_domain.legal.temperature, 0.7);
    assert.equal(listed.by_domain.legal.prompt_name, "legal_p1");
    assert.equal(listed.by_domain.ontology.prompt_name, "ontology_p1");
    assert.equal(listed.by_domain.gov.configured, false);
    assert.equal(listed.by_domain.gov.rubric_name, null);

    // Store file shape is explicit and reloadable.
    const doc = readDomainConfigDoc({ path: tmp.file });
    assert.equal(doc.schema, "bench-domain-config-store/v1");
    assert.deepEqual(Object.keys(doc.domains).sort(), ["legal", "ontology"]);
  } finally {
    tmp.cleanup();
  }
});

test("两域配置同一 rubric_name：各域视图标 shared_rubric_with", () => {
  const tmp = tempConfigPath();
  try {
    const opts = { path: tmp.file };
    setDomainEvalConfig({ domain: "legal", rubric_name: "shared_rubric" }, opts);
    setDomainEvalConfig({ domain: "ontology", rubric_name: "shared_rubric" }, opts);
    const listed = listDomainEvalConfigs({ path: tmp.file });
    assert.deepEqual(listed.by_domain.legal.shared_rubric_with, ["ontology"]);
    assert.deepEqual(listed.by_domain.ontology.shared_rubric_with, ["legal"]);
  } finally {
    tmp.cleanup();
  }
});

test("损坏 store fail-closed，缺文件是真空 store，env 路径生效", () => {
  const tmp = tempConfigPath();
  try {
    assert.equal(readDomainConfigDoc({ path: tmp.file }).schema, "bench-domain-config-store/v1");
    writeFileSync(tmp.file, "{not json", "utf8");
    assert.throws(() => readDomainConfigDoc({ path: tmp.file }), /not valid JSON/);
    writeFileSync(tmp.file, JSON.stringify({ domains: { legal: { temperature: 99 } } }), "utf8");
    assert.throws(() => readDomainConfigDoc({ path: tmp.file }), /invalid/);
    assert.equal(
      resolveDomainConfigPath({ env: { [BENCH_DOMAIN_CONFIG_ENV]: tmp.file } }),
      path.resolve(tmp.file),
    );
    assert.equal(
      resolveDomainConfigPath({ env: { HOME: "/tmp/fake-home" } }),
      path.join("/tmp/fake-home", ".facet", "bench-domain-config.json"),
    );
  } finally {
    tmp.cleanup();
  }
});

test("prompt 绑定与解除只作用于指定域", () => {
  const tmp = tempConfigPath();
  try {
    const opts = { path: tmp.file };
    setDomainEvalConfig(
      { domain: "legal", rubric_name: "contract_sale_v2", temperature: 0.2, contract_type: "sale" },
      opts,
    );
    setDomainEvalConfig(
      {
        domain: "ontology",
        rubric_name: "dataset-entity-declaration",
        prompt: "ontology_p1",
        temperature: 0,
        contract_type: "dataset",
      },
      opts,
    );
    bindDomainPromptInStore("legal", CONTRACT_FIXTURE.prompt_record, opts);
    const legal = getDomainEvalConfig("legal", { path: tmp.file });
    assert.equal(legal.prompt_name, "legal_drafting_probe_v1");
    assert.equal(legal.prompt_content, CONTRACT_FIXTURE.prompt_record.content);
    assert.equal(legal.rubric_name, "contract_sale_v2");
    assert.equal(getDomainEvalConfig("ontology", { path: tmp.file }).prompt_name, "ontology_p1");

    clearDomainPromptBindingInStore("legal", opts);
    const cleared = getDomainEvalConfig("legal", { path: tmp.file });
    assert.equal(cleared.prompt_name, null);
    assert.equal(cleared.rubric_name, "contract_sale_v2", "clearing prompt keeps rubric/temperature");
    assert.equal(getDomainEvalConfig("ontology", { path: tmp.file }).prompt_name, "ontology_p1");
  } finally {
    tmp.cleanup();
  }
});

// ── run args + receipt normalisation ──────────────────────────────────────────

test("buildSelfHealRunArgs：配置未配齐拒绝并点名缺字段；rubric/temperature 以配置为准", () => {
  const incomplete = mergeDomainEvalConfig(emptyDomainConfig("legal"), {
    domain: "legal",
    rubric_name: "contract_sale_v2",
  });
  assert.throws(
    () => buildSelfHealRunArgs(incomplete),
    /domain legal eval config incomplete: missing prompt_name, temperature, contract_type/,
  );
  const config = mergeDomainEvalConfig(incomplete, {
    domain: "legal",
    prompt_name: "legal_p1",
    prompt_content: "正文",
    contract_type: "sale",
    temperature: 0.2,
  });
  const args = buildSelfHealRunArgs(config, {
    tags: { scenario: "probe", stance: "buyer" },
    stance: "buyer",
    task_desc: "起草买卖合同",
    max_iterations: 1,
    custom_clause_ids: [12, 15],
  });
  assert.deepEqual(args, {
    contract_type: "sale",
    rubric: "contract_sale_v2",
    temperature: 0.2,
    tags: { scenario: "probe", stance: "buyer" },
    stance: "buyer",
    task_desc: "起草买卖合同",
    max_iterations: 1,
    custom_clause_ids: [12, 15],
  });
  assert.throws(
    () => buildSelfHealRunArgs(config, { rubric: "other_rubric" }),
    /rubric is fixed by config/,
  );
  assert.throws(
    () => buildSelfHealRunArgs(config, { temperature: 0.9 }),
    /temperature is fixed by config/,
  );
  assert.throws(
    () => buildSelfHealRunArgs(config, { contract_type: "lease" }),
    /contract_type is fixed by config/,
  );
  const zeroTemp = mergeDomainEvalConfig(config, { domain: "legal", temperature: 0 });
  assert.equal(buildSelfHealRunArgs(zeroTemp).temperature, 0);
});

test("self_heal 回执归一化：pipeline_run_id → run_id，保留 score/n_passed/n_criteria", () => {
  const config = normalizeDomainConfigInput({
    domain: "legal",
    rubric_name: "contract_sale_v2",
    prompt: CONTRACT_FIXTURE.configs.legal.prompt,
    temperature: 0.2,
  });
  const full = mergeDomainEvalConfig(emptyDomainConfig("legal"), config);
  const receipt = normalizeDomainSelfHealReceipt(CONTRACT_FIXTURE.self_heal_result, {
    domain: "legal",
    config: full,
  });
  assert.equal(receipt.schema, DOMAIN_SELF_HEAL_SCHEMA);
  assert.equal(receipt.run_id, 9101);
  assert.equal(receipt.pipeline_run_id, 9101);
  assert.equal(receipt.eval_run_id, 9201);
  assert.equal(receipt.domain, "legal");
  assert.equal(receipt.rubric_name, "contract_sale_v2");
  assert.equal(receipt.prompt_name, "legal_drafting_probe_v1");
  assert.equal(receipt.temperature, 0.2);
  assert.equal(receipt.score, 4);
  assert.equal(receipt.max_score, 5);
  assert.equal(receipt.n_passed, 4);
  assert.equal(receipt.n_criteria, 5);
  assert.equal(receipt.all_pass, false);
  assert.equal(receipt.iteration, 2);

  assert.throws(
    () => normalizeDomainSelfHealReceipt({ score: 1 }, { domain: "legal", config: full }),
    /missing run_id/,
  );
});

// ── acc-bench-rubric-2: per-domain pipeline_list filtering ────────────────────

test("acc-bench-rubric-2：legal / ontology 各取本域 rubric 批次，互不串配置", () => {
  const rows = CONTRACT_FIXTURE.pipeline_rows;
  const legalConfig = mergeDomainEvalConfig(
    emptyDomainConfig("legal"),
    normalizeDomainConfigInput({
      domain: "legal",
      rubric_name: "contract_sale_v2",
      prompt: CONTRACT_FIXTURE.configs.legal.prompt,
      temperature: 0.2,
    }),
  );
  const ontologyConfig = mergeDomainEvalConfig(
    emptyDomainConfig("ontology"),
    normalizeDomainConfigInput({
      domain: "ontology",
      rubric_name: "dataset-entity-declaration",
      prompt: CONTRACT_FIXTURE.configs.ontology.prompt,
      temperature: 0,
    }),
  );
  const siblings = [legalConfig, ontologyConfig];

  const legal = buildDomainPipelineListView(rows, legalConfig, { siblingConfigs: siblings });
  assert.equal(legal.domain, "legal");
  assert.equal(legal.configured_rubric_name, "contract_sale_v2");
  assert.equal(legal.count, 2);
  assert.deepEqual(legal.batches.map((b) => b.id), [9301, 9302]);
  for (const batch of legal.batches) {
    assert.equal(batch.rubric_name, "contract_sale_v2");
    assert.equal(batch.domain, "legal");
  }
  assert.equal(legal.mismatched_count, 1);
  assert.equal(legal.mismatched[0].id, 9305);
  assert.equal(legal.mismatched[0].mismatch, "rubric_name_mismatch");
  assert.equal(legal.mismatched[0].expected_rubric_name, "contract_sale_v2");
  assert.equal(legal.excluded_other_domain_count, 2);
  assert.deepEqual(legal.shared_rubric_with, []);
  assert.equal(legal.isolation_ok, true);

  const ontology = buildDomainPipelineListView(rows, ontologyConfig, {
    siblingConfigs: siblings,
  });
  assert.equal(ontology.count, 1);
  assert.deepEqual(ontology.batches.map((b) => b.id), [9304]);
  assert.equal(ontology.batches[0].rubric_name, "dataset-entity-declaration");
  assert.equal(ontology.batches.every((b) => b.domain === "ontology"), true);
  assert.equal(ontology.batches.some((b) => b.rubric_name === "contract_sale_v2"), false);
  assert.equal(ontology.mismatched_count, 0);
  assert.equal(ontology.isolation_ok, true);

  // Same rubric in two domains → not isolated, explicitly flagged.
  const shared = buildDomainPipelineListView(
    rows,
    { ...legalConfig, rubric_name: "dataset-entity-declaration" },
    { siblingConfigs: siblings },
  );
  assert.deepEqual(shared.shared_rubric_with, ["ontology"]);
  assert.equal(shared.isolation_ok, false);
  assert.match(shared.note, /无法凭 rubric_name 区分/);

  // Empty rubric → refuse.
  assert.throws(
    () =>
      buildDomainPipelineListView(rows, { ...legalConfig, rubric_name: null }),
    /has no rubric_name configured/,
  );
});

// ── client flows over scripted MCP ────────────────────────────────────────────

test("acc-bench-rubric-1：某域创建 prompt（prompt_create）→ 配置绑定到该域", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    setDomainEvalConfig(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        temperature: 0.2,
        contract_type: "sale",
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
    const handlers = scriptedPromptHandlers({ existingPrompt: null });
    const { toolCalls, transport } = scriptedMcp(handlers);
    const out = await createDomainPrompt(
      {
        domain: "legal",
        name: "legal_drafting_probe_v1",
        contract_type: "sale",
        purpose: "drafting",
        content: "按法律域口径起草买卖合同草案正文。",
        description: "法律域测试提示词",
      },
      { ...storeOpts, env: BASE_ENV, transport },
    );
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].name, "prompt_create");
    assert.deepEqual(toolCalls[0].args, {
      name: "legal_drafting_probe_v1",
      contract_type: "sale",
      purpose: "drafting",
      content: "按法律域口径起草买卖合同草案正文。",
      description: "法律域测试提示词",
    });
    assert.equal(out.created, true);
    assert.equal(out.prompt.id, 9001);
    assert.equal(out.config.domain, "legal");
    assert.equal(out.config.configured, true);
    assert.equal(out.config.prompt_name, "legal_drafting_probe_v1");
    assert.equal(getDomainEvalConfig("legal", { path: tmp.file }).prompt_name, "legal_drafting_probe_v1");
    assert.equal(
      getDomainEvalConfig("ontology", { path: tmp.file }).prompt_name,
      "ontology_p1",
      "创建 legal prompt 不得改动 ontology 配置",
    );
  } finally {
    tmp.cleanup();
  }
});

test("acc-bench-rubric-1：self_heal_pipeline_run 用本域 rubric/temperature，返回 run_id/score/n_passed/n_criteria", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    setDomainEvalConfig(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: CONTRACT_FIXTURE.configs.legal.prompt,
        temperature: 0.2,
      },
      storeOpts,
    );
    const { toolCalls, transport } = scriptedMcp({
      ...scriptedPromptHandlers(),
      self_heal_pipeline_run: (args) => {
        assert.equal(args.rubric, "contract_sale_v2");
        assert.equal(args.temperature, 0.2);
        return CONTRACT_FIXTURE.self_heal_result;
      },
    });
    const receipt = await runDomainSelfHeal(
      "legal",
      { task_desc: "起草一份买卖合同", tags: { stance: "buyer" } },
      { ...storeOpts, env: BASE_ENV, transport },
    );
    assert.deepEqual(
      toolCalls.map((c) => c.name),
      ["prompt_get", "self_heal_pipeline_run"],
      "先 prompt_get 确认本域 prompt 存在，再跑自愈流水线",
    );
    assert.deepEqual(toolCalls[0].args, { name: "legal_drafting_probe_v1" });
    assert.deepEqual(toolCalls[1].args, {
      contract_type: "sale",
      rubric: "contract_sale_v2",
      temperature: 0.2,
      task_desc: "起草一份买卖合同",
      tags: { stance: "buyer" },
    });
    assert.equal(receipt.schema, DOMAIN_SELF_HEAL_SCHEMA);
    assert.equal(receipt.run_id, 9101);
    assert.equal(receipt.score, 4);
    assert.equal(receipt.n_passed, 4);
    assert.equal(receipt.n_criteria, 5);
    assert.equal(receipt.rubric_name, "contract_sale_v2");
    assert.equal(receipt.prompt_name, "legal_drafting_probe_v1");
    assert.equal(receipt.temperature, 0.2);
    assert.equal(receipt.domain, "legal");
    assert.equal(receipt.prompt_verified, true);
    assert.equal(receipt.prompt_created, false);
  } finally {
    tmp.cleanup();
  }
});

test("acc-bench-rubric-1：本域 prompt 缺失且配置带正文时经 prompt_create 补齐后再跑流水线", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    setDomainEvalConfig(
      {
        domain: "gov",
        rubric_name: "gov-document-quality",
        prompt: CONTRACT_FIXTURE.configs.gov.prompt,
        temperature: 0.1,
      },
      storeOpts,
    );
    const { toolCalls, transport } = scriptedMcp({
      ...scriptedPromptHandlers({ existingPrompt: null }),
      self_heal_pipeline_run: () => CONTRACT_FIXTURE.self_heal_result,
    });
    const receipt = await runDomainSelfHeal(
      "gov",
      { max_iterations: 1 },
      { ...storeOpts, env: BASE_ENV, transport },
    );
    assert.deepEqual(
      toolCalls.map((c) => c.name),
      ["prompt_get", "prompt_create", "self_heal_pipeline_run"],
    );
    assert.equal(toolCalls[1].args.name, "gov_drafting_probe_v1");
    assert.equal(toolCalls[2].args.rubric, "gov-document-quality");
    assert.equal(toolCalls[2].args.temperature, 0.1);
    assert.equal(toolCalls[2].args.max_iterations, 1);
    assert.equal(receipt.prompt_created, true);
    assert.equal(receipt.prompt_verified, true);
    assert.equal(getDomainEvalConfig("gov", { path: tmp.file }).prompt_content, CONTRACT_FIXTURE.configs.gov.prompt.content);
  } finally {
    tmp.cleanup();
  }
});

test("配置缺失 / 不完整 / 覆盖冲突 / 缺凭据：发请求前拒绝", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    const { sent, transport } = scriptedMcp({});

    // No config at all.
    await assert.rejects(
      () => runDomainSelfHeal("legal", {}, { ...storeOpts, env: BASE_ENV, transport }),
      (err) => err instanceof BenchProposalError && err.kind === REFUSALS.CONFIG && /not set/.test(err.message),
    );
    assert.equal(sent.length, 0);

    // Incomplete config (no prompt / temperature / contract_type).
    setDomainEvalConfig({ domain: "legal", rubric_name: "contract_sale_v2" }, storeOpts);
    await assert.rejects(
      () => runDomainSelfHeal("legal", {}, { ...storeOpts, env: BASE_ENV, transport }),
      (err) => err.kind === REFUSALS.CONFIG && /incomplete/.test(err.message),
    );
    assert.equal(sent.length, 0);

    // Complete config, conflicting override refused before network.
    setDomainEvalConfig(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: CONTRACT_FIXTURE.configs.legal.prompt,
        temperature: 0.2,
      },
      storeOpts,
    );
    await assert.rejects(
      () => runDomainSelfHeal("legal", { rubric: "other_rubric" }, { ...storeOpts, env: BASE_ENV, transport }),
      (err) => err.kind === REFUSALS.CONFIG && /rubric is fixed by config/.test(err.message),
    );
    assert.equal(sent.length, 0);

    // Missing MCP token refused before opening a connection.
    await assert.rejects(
      () =>
        runDomainSelfHeal(
          "legal",
          {},
          {
            ...storeOpts,
            env: { HOME: "/nonexistent-home", FACET_CREDENTIALS_PATH: "/nonexistent/x.json" },
            transport,
          },
        ),
      (err) => err.kind === REFUSALS.CONFIG && /BENCH_MCP_TOKEN/.test(err.message),
    );
    assert.equal(sent.length, 0);
  } finally {
    tmp.cleanup();
  }
});

test("prompt_get / prompt_delete 按域读取与删除，解除绑定只清本域", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    setDomainEvalConfig(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: CONTRACT_FIXTURE.configs.legal.prompt,
        temperature: 0.2,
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
    const { toolCalls, transport } = scriptedMcp(scriptedPromptHandlers());
    const got = await getDomainPrompt("legal", {
      ...storeOpts,
      env: BASE_ENV,
      transport,
    });
    assert.equal(got.domain, "legal");
    assert.equal(got.prompt_name, "legal_drafting_probe_v1");
    assert.equal(got.prompt.id, 9001);

    const del = await deleteDomainPrompt("legal", {
      ...storeOpts,
      env: BASE_ENV,
      transport,
    });
    assert.equal(del.deleted, true);
    assert.equal(del.prompt_id, 9001);
    assert.deepEqual(
      toolCalls.map((c) => c.name),
      ["prompt_get", "prompt_get", "prompt_delete"],
    );
    assert.deepEqual(toolCalls[2].args, { prompt_id: 9001 });
    const cleared = getDomainEvalConfig("legal", { path: tmp.file });
    assert.equal(cleared.prompt_name, null);
    assert.equal(cleared.rubric_name, "contract_sale_v2");
    assert.equal(
      getDomainEvalConfig("ontology", { path: tmp.file }).prompt_name,
      "ontology_p1",
      "删 legal prompt 不得清掉 ontology 绑定",
    );

    await assert.rejects(
      () => getDomainPrompt("ontology", { ...storeOpts, env: BASE_ENV, transport }),
      (err) => err.kind === REFUSALS.SERVER && /not found/i.test(err.message),
    );
  } finally {
    tmp.cleanup();
  }
});

test("prompt_list 按域映射活键（ontology → data-ontology）", async () => {
  const { toolCalls, transport } = scriptedMcp({ prompt_list: () => [] });
  await fetchPromptList({ domain: "ontology" }, { env: BASE_ENV, transport });
  assert.deepEqual(toolCalls[0], { name: "prompt_list", args: { domain: "data-ontology" } });
  const all = await fetchPromptList({}, { env: BASE_ENV, transport });
  assert.deepEqual(all, []);
  assert.deepEqual(toolCalls[1], { name: "prompt_list", args: {} });
});

test("acc-bench-rubric-2：pipelineListForDomain 各域只返回本域 rubric_name 的批次", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    setDomainEvalConfig(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: CONTRACT_FIXTURE.configs.legal.prompt,
        temperature: 0.2,
      },
      storeOpts,
    );
    setDomainEvalConfig(
      {
        domain: "ontology",
        rubric_name: "dataset-entity-declaration",
        prompt: CONTRACT_FIXTURE.configs.ontology.prompt,
        temperature: 0,
      },
      storeOpts,
    );
    const { toolCalls, transport } = scriptedMcp({
      pipeline_list: () => CONTRACT_FIXTURE.pipeline_rows,
    });
    const legal = await pipelineListForDomain(
      "legal",
      { limit: 20 },
      { ...storeOpts, env: BASE_ENV, transport },
    );
    assert.equal(legal.domain, "legal");
    assert.equal(legal.configured_rubric_name, "contract_sale_v2");
    assert.equal(legal.count, 2);
    assert.deepEqual(legal.batches.map((b) => b.id), [9301, 9302]);
    assert.equal(legal.batches.every((b) => b.rubric_name === "contract_sale_v2"), true);
    assert.equal(legal.mismatched_count, 1);
    assert.equal(legal.isolation_ok, true);

    const ontology = await pipelineListForDomain(
      "ontology",
      { limit: 10 },
      { ...storeOpts, env: BASE_ENV, transport },
    );
    assert.equal(ontology.count, 1);
    assert.deepEqual(ontology.batches.map((b) => b.id), [9304]);
    assert.equal(ontology.batches.every((b) => b.rubric_name === "dataset-entity-declaration"), true);
    assert.equal(ontology.batches.some((b) => b.rubric_name === "contract_sale_v2"), false);
    assert.equal(ontology.isolation_ok, true);
    assert.deepEqual(
      toolCalls.map((c) => c.name),
      ["pipeline_list", "pipeline_list"],
    );
    assert.deepEqual(toolCalls[1].args, { limit: 10 });
  } finally {
    tmp.cleanup();
  }
});

test("pipelineListForDomain 缺 rubric_name 配置在调 pipeline_list 前拒绝", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { path: tmp.file };
    setDomainEvalConfig({ domain: "gov", temperature: 0.1 }, storeOpts);
    const { sent, transport } = scriptedMcp({});
    await assert.rejects(
      () =>
        pipelineListForDomain("gov", {}, {
          ...storeOpts,
          env: BASE_ENV,
          transport,
        }),
      (err) => err.kind === REFUSALS.CONFIG && /no rubric_name configured/.test(err.message),
    );
    assert.equal(sent.length, 0);
  } finally {
    tmp.cleanup();
  }
});

// ── real read-only fixture shape (2026-12-28) ─────────────────────────────────

test("2026-12-28 实读回执：法/政/本体各有自己的 ruler_list；live pipeline_list 行只按 rubric_name 归属", () => {
  assert.equal(LIVE_READ_FIXTURE._fixture.kind, "live-read-receipt");
  const legalRubrics = LIVE_READ_FIXTURE.results.legal.ruler_list;
  const govRubrics = LIVE_READ_FIXTURE.results.gov.ruler_list;
  const ontologyRubrics = LIVE_READ_FIXTURE.results.ontology.ruler_list;
  assert.ok(legalRubrics.some((r) => r.name === "contract_sale_v2" && r.domain_id === 1));
  assert.ok(govRubrics.some((r) => r.name === "gov-document-quality"));
  assert.ok(
    ontologyRubrics.some((r) => r.name === "dataset-entity-declaration" && r.domain_id === 4),
  );
  assert.equal(ontologyRubrics.some((r) => r.name === "contract_sale_v2"), false);
  assert.deepEqual(LIVE_READ_FIXTURE.results.legal.prompt_list, []);
  assert.deepEqual(LIVE_READ_FIXTURE.results.ontology.prompt_list, []);

  const rows = LIVE_READ_FIXTURE.results.pipeline_list;
  assert.equal(rows.length, 6);
  assert.equal(rows.every((row) => row.rubric_name === "contract_sale_v2"), true);
  assert.equal(rows.every((row) => row.domain === undefined), true, "live rows carry no domain field");

  const legalConfig = {
    domain: "legal",
    rubric_name: "contract_sale_v2",
  };
  const ontologyConfig = {
    domain: "ontology",
    rubric_name: "dataset-entity-declaration",
  };
  const legal = buildDomainPipelineListView(rows, legalConfig, {
    siblingConfigs: [legalConfig, ontologyConfig],
  });
  assert.equal(legal.count, 6);
  assert.equal(legal.batches.every((b) => b.rubric_name === "contract_sale_v2"), true);
  assert.equal(legal.isolation_ok, true);

  const ontology = buildDomainPipelineListView(rows, ontologyConfig, {
    siblingConfigs: [legalConfig, ontologyConfig],
  });
  assert.equal(ontology.count, 0, "ontology config must not leak legal's sale batches");
  assert.equal(ontology.excluded_other_rubric_count, 6);
  assert.equal(ontology.isolation_ok, true);
});

test("合成契约样例显式标注非回执（不把样例当真实写面回执）", () => {
  assert.equal(CONTRACT_FIXTURE._fixture.kind, "synthetic-contract-shape");
  assert.equal(CONTRACT_FIXTURE._fixture.not_a_receipt, true);
  assert.equal(LIVE_READ_FIXTURE._fixture.not_a_write_receipt, true);
});

// ── MCP tool surface ──────────────────────────────────────────────────────────

test("bench_domain_config_set / get 工具：按域保存与读取，错误信封机读", async () => {
  const tmp = tempConfigPath();
  try {
    const opts = { configPath: tmp.file, at: "2026-12-28T00:00:00Z" };
    const setRes = await toolDomainConfigSet(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: CONTRACT_FIXTURE.configs.legal.prompt,
        temperature: 0.2,
      },
      opts,
    );
    assert.equal(setRes.isError, undefined);
    const setPayload = JSON.parse(setRes.content[0].text);
    assert.equal(setPayload.domain, "legal");
    assert.equal(setPayload.configured, true);
    assert.equal(setPayload.rubric_name, "contract_sale_v2");
    assert.equal(setPayload.prompt.name, "legal_drafting_probe_v1");
    assert.equal(setPayload.temperature, 0.2);
    assert.equal(setPayload.config_path, tmp.file);

    const getRes = await toolDomainConfigGet({ domain: "ontology" }, opts);
    const getPayload = JSON.parse(getRes.content[0].text);
    assert.equal(getPayload.domain, "ontology");
    assert.equal(getPayload.configured, false);
    assert.equal(getPayload.rubric_name, null);
    assert.deepEqual(getPayload.missing_fields, [
      "rubric_name",
      "prompt_name",
      "temperature",
      "contract_type",
    ]);

    const allRes = await toolDomainConfigGet({}, opts);
    const allPayload = JSON.parse(allRes.content[0].text);
    assert.equal(allPayload.count, 1);
    assert.equal(allPayload.domains.length, 3);

    const badRes = await toolDomainConfigSet(
      { domain: "legal", temperature: 9 },
      opts,
    );
    assert.equal(badRes.isError, true);
    assert.match(badRes.content[0].text, /RangeError: temperature/);

    const unknownRes = await toolDomainConfigGet({ domain: "mars" }, opts);
    assert.equal(unknownRes.isError, true);
    assert.match(unknownRes.content[0].text, /unknown bench domain/);
  } finally {
    tmp.cleanup();
  }
});

test("bench_domain_prompt_create / get / delete 工具走 prompt_* 并只绑定本域", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { configPath: tmp.file };
    await toolDomainConfigSet(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        temperature: 0.2,
        contract_type: "sale",
      },
      storeOpts,
    );
    const { toolCalls, transport } = scriptedMcp(
      scriptedPromptHandlers({ existingPrompt: null }),
    );
    const opts = { ...storeOpts, env: BASE_ENV, transport };
    const created = await toolDomainPromptCreate(
      {
        domain: "legal",
        name: "legal_drafting_probe_v1",
        contract_type: "sale",
        purpose: "drafting",
        content: "正文",
      },
      opts,
    );
    assert.equal(created.isError, undefined);
    const createdPayload = JSON.parse(created.content[0].text);
    assert.equal(createdPayload.created, true);
    assert.equal(createdPayload.config.configured, true);
    assert.equal(createdPayload.config.prompt_name, "legal_drafting_probe_v1");

    const got = await toolDomainPromptGet({ domain: "legal" }, opts);
    const gotPayload = JSON.parse(got.content[0].text);
    assert.equal(gotPayload.prompt_name, "legal_drafting_probe_v1");
    assert.equal(gotPayload.prompt.id, 9001);

    const del = await toolDomainPromptDelete({ domain: "legal" }, opts);
    const delPayload = JSON.parse(del.content[0].text);
    assert.equal(delPayload.deleted, true);
    assert.equal(delPayload.config.prompt_name, null);
    assert.deepEqual(
      toolCalls.map((c) => c.name),
      ["prompt_create", "prompt_get", "prompt_get", "prompt_delete"],
    );

    const missing = await toolDomainPromptGet({ domain: "legal" }, opts);
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /config: domain legal has no prompt configured/);
  } finally {
    tmp.cleanup();
  }
});

test("bench_domain_self_heal_run / bench_domain_pipeline_list 工具：端到端信封", async () => {
  const tmp = tempConfigPath();
  try {
    const storeOpts = { configPath: tmp.file };
    await toolDomainConfigSet(
      {
        domain: "legal",
        rubric_name: "contract_sale_v2",
        prompt: CONTRACT_FIXTURE.configs.legal.prompt,
        temperature: 0.2,
      },
      storeOpts,
    );
    await toolDomainConfigSet(
      {
        domain: "ontology",
        rubric_name: "dataset-entity-declaration",
        prompt: CONTRACT_FIXTURE.configs.ontology.prompt,
        temperature: 0,
      },
      storeOpts,
    );
    const { toolCalls, transport } = scriptedMcp({
      ...scriptedPromptHandlers(),
      self_heal_pipeline_run: () => CONTRACT_FIXTURE.self_heal_result,
      pipeline_list: () => CONTRACT_FIXTURE.pipeline_rows,
    });
    const opts = { ...storeOpts, env: BASE_ENV, transport };

    const runRes = await toolDomainSelfHealRun(
      { domain: "legal", max_iterations: 1 },
      opts,
    );
    assert.equal(runRes.isError, undefined);
    const runPayload = JSON.parse(runRes.content[0].text);
    assert.equal(runPayload.domain, "legal");
    assert.equal(runPayload.run_id, 9101);
    assert.equal(runPayload.score, 4);
    assert.equal(runPayload.n_passed, 4);
    assert.equal(runPayload.n_criteria, 5);
    assert.equal(runPayload.rubric_name, "contract_sale_v2");
    assert.equal(runPayload.prompt_name, "legal_drafting_probe_v1");
    assert.equal(runPayload.prompt_verified, true);

    const legalListRes = await toolDomainPipelineList({ domain: "legal", limit: 20 }, opts);
    const legalList = JSON.parse(legalListRes.content[0].text);
    assert.equal(legalList.count, 2);
    assert.equal(legalList.batches.every((b) => b.rubric_name === "contract_sale_v2"), true);
    assert.equal(legalList.mismatched_count, 1);

    const ontologyListRes = await toolDomainPipelineList({ domain: "ontology", limit: 20 }, opts);
    const ontologyList = JSON.parse(ontologyListRes.content[0].text);
    assert.equal(ontologyList.count, 1);
    assert.equal(ontologyList.batches[0].id, 9304);
    assert.equal(ontologyList.batches[0].rubric_name, "dataset-entity-declaration");
    assert.equal(ontologyList.isolation_ok, true);

    const info = toolCalls.map((c) => c.name);
    assert.deepEqual(info.slice(0, 3), ["prompt_get", "self_heal_pipeline_run", "pipeline_list"]);
    assert.deepEqual(info.slice(3), ["pipeline_list"]);

    const bad = await toolDomainSelfHealRun({ domain: "legal", rubric: "x" }, opts);
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /config: domain legal rubric is fixed by config/);
  } finally {
    tmp.cleanup();
  }
});