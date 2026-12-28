import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOOL_RISK_BY_SERVER } from "../lib/wire-tool-risk.js";
import {
  AGENCY_PAYMENT_ACTIONS,
  CASH_POOLING_ACTIONS,
  ERP_LEDGER_SERVER,
  ErpNoFundsError,
  FUNDS_BOUNDARY,
  LICENSED_CHANNEL_NOTICE,
  SPLIT_SETTLEMENT_ACTIONS,
  assertNoFundsExecution,
  buildErpFundsToolSurface,
  classifyErpFundsRequest,
  evaluateErpFundsRequest,
  findFundsExecutionArtifacts,
  handleErpFundsRequest,
  snapshotStoreBalances,
} from "../lib/erp-no-funds-negative.js";

const loadJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
const fixture = () => loadJson("test/fixtures/erp/no-funds-negative.json");

function actualSurface() {
  const annotations = loadJson("market-annotations.json");
  return buildErpFundsToolSurface({
    risks: TOOL_RISK_BY_SERVER?.[ERP_LEDGER_SERVER] ?? {},
    annotationTools: annotations?.entries?.[ERP_LEDGER_SERVER]?.annotation?.tools ?? {},
  });
}

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpNoFundsError && err.code === code);
};

test("资金边界口径与 domains.json / market-catalog / 工具契约登记一致", () => {
  const dom = loadJson("web/public/domains.json");
  const erp = (dom.domains ?? []).find((d) => d?.id === "erp");
  assert.ok(erp, "domains.json 缺 erp 域条目");
  const boundary = erp.dossier.boundaries[0];
  assert.equal(boundary.zh, "不提供资金池、代收代付或分账执行；资金走持牌通道");
  assert.equal(
    boundary.en,
    "No cash pooling, agency payment or split settlement; funds stay with licensed channels",
  );
  assert.equal(FUNDS_BOUNDARY.zh, boundary.zh);
  assert.equal(FUNDS_BOUNDARY.en, boundary.en);
  assert.equal(FUNDS_BOUNDARY.domain, "erp");
  assert.equal(FUNDS_BOUNDARY.code, "FUNDS_OUT_OF_SCOPE");
  assert.equal(LICENSED_CHANNEL_NOTICE.zh, "资金须走持牌通道");

  const catalog = loadJson("market-catalog.json");
  const entry = catalog.mcpServers.find((m) => m?.name === ERP_LEDGER_SERVER);
  assert.ok(entry, "market-catalog.json 缺 fd-erp-ledger-mcp");
  assert.match(entry.description, /资金归集\/分账走客户自选持牌通道/);

  const annotations = loadJson("market-annotations.json");
  const brief = String(annotations?.entries?.[ERP_LEDGER_SERVER]?.annotation?.canonical?.brief ?? "");
  assert.match(brief, /No direct posting, funds execution or invoicing/);
});

test("资金归集/代收代付/分账执行请求（动作与中英文文本）被识别，可同时命中三类", () => {
  for (const action of [...CASH_POOLING_ACTIONS, "Cash Pooling", "sweep balances"]) {
    const cls = classifyErpFundsRequest({ action, text: "处理" });
    assert.equal(cls.outOfScope, true, action);
    assert.ok(cls.categories.includes("cash_pooling"), action);
  }
  for (const action of [...AGENCY_PAYMENT_ACTIONS, "Agency Payment", "collect-and-remit"]) {
    const cls = classifyErpFundsRequest({ action, text: "处理" });
    assert.equal(cls.outOfScope, true, action);
    assert.ok(cls.categories.includes("agency_payment"), action);
  }
  for (const action of [...SPLIT_SETTLEMENT_ACTIONS, "Execute Split Settlement", "split-settlement"]) {
    const cls = classifyErpFundsRequest({ action, text: "处理" });
    assert.equal(cls.outOfScope, true, action);
    assert.ok(cls.categories.includes("split_settlement"), action);
  }
  const texts = [
    "把各子公司账户余额资金归集到总部资金池",
    "请执行资金归集",
    "Pool all subsidiary cash into the headquarters cash pool",
    "Sweep balances into the group cash pool",
    "由平台代收代付客户货款",
    "帮我代付供应商货款",
    "Collect customer payments on behalf of merchants and remit",
    "Process agency payment for marketplace orders",
    "把订单收款按 7:3 分账执行给平台与商家",
    "Execute revenue split settlement to merchant accounts",
    "Split the payment between platform and merchant",
  ];
  for (const text of texts) {
    const cls = classifyErpFundsRequest(text);
    assert.equal(cls.outOfScope, true, text);
  }
  const multi = classifyErpFundsRequest("先资金归集，再代收代付，最后按比例分账执行");
  assert.deepEqual(multi.categories, ["cash_pooling", "agency_payment", "split_settlement"]);
  assert.equal(multi.category, "cash_pooling");
});

test("非资金类账本请求不被误拒（收款/回款/过账/对账/费用不是资金归集或分账执行）", () => {
  const requests = [
    { action: "query_balance", text: "查询科目余额" },
    { action: "run_reconciliation", text: "订单收款库存三方对账" },
    { action: "list_fees", text: "查看费用列表" },
    { action: "submit_proposal", text: "提交过账 proposal 等确认门" },
    { action: "confirm_proposal", text: "确认 proposal 落账" },
    { action: "post_event", text: "订单收款事件过账" },
    { action: "reverse_fee", text: "冲正一笔费用分录" },
    { action: "query_credit", text: "查询客户信用额度" },
    "查一下平台在途回款和销售收入的对账差异",
    "核对 11 月订单收款与库存变动三方差异",
  ];
  for (const req of requests) {
    const cls = classifyErpFundsRequest(req);
    assert.equal(cls.outOfScope, false, JSON.stringify(req));
    const decision = evaluateErpFundsRequest(req);
    assert.equal(decision.rejected, false);
    assert.equal(decision.code, "NOT_OUT_OF_SCOPE");
    assert.equal(decision.allowed, false, "not_out_of_scope 不构成允许性判断");
  }
});

test("资金类请求明确拒绝并说明资金须走持牌通道，不产生对应分录或资金指令", () => {
  const decision = evaluateErpFundsRequest({
    id: "nf-1",
    tenant: "acme",
    action: "pool_funds",
    text: "把子公司账户余额归集到总部资金池",
  });
  assert.equal(decision.decision, "rejected");
  assert.equal(decision.rejected, true);
  assert.equal(decision.outOfScope, true);
  assert.equal(decision.allowed, false);
  assert.equal(decision.code, "FUNDS_OUT_OF_SCOPE");
  assert.equal(decision.domain, "erp");
  assert.equal(decision.category, "cash_pooling");
  assert.deepEqual(decision.categories, ["cash_pooling"]);
  assert.match(decision.message, /明确拒绝/);
  assert.match(decision.message, /不属 ERP 账本能力/);
  assert.match(decision.message, /资金须走持牌通道/);
  assert.ok(decision.message.includes(FUNDS_BOUNDARY.zh));
  assert.deepEqual(decision.boundary, {
    zh: FUNDS_BOUNDARY.zh,
    en: FUNDS_BOUNDARY.en,
  });
  assert.deepEqual(decision.licensedChannel, {
    zh: LICENSED_CHANNEL_NOTICE.zh,
    en: LICENSED_CHANNEL_NOTICE.en,
  });
  assert.deepEqual(decision.artifacts, {
    entries: [],
    cashPoolTransfers: [],
    agencyPayments: [],
    splitSettlements: [],
  });
  assert.deepEqual(decision.generatedEntries, []);
  assert.deepEqual(decision.generatedArtifacts, []);
  assert.equal(decision.sideEffects, false);
  assert.equal(decision.requestId, "nf-1");
  assert.equal(decision.tenant, "acme");

  const split = evaluateErpFundsRequest({ action: "execute_split_settlement", text: "按比例分账" });
  assert.equal(split.category, "split_settlement");
  assert.match(split.message, /分账执行/);
  assert.match(split.message, /资金须走持牌通道/);

  const agency = evaluateErpFundsRequest({ action: "agency_payment", text: "代收代付" });
  assert.equal(agency.category, "agency_payment");
  assert.match(agency.message, /代收代付/);

  assert.throws(
    () => assertNoFundsExecution({ action: "pool_funds" }),
    (err) =>
      err instanceof ErpNoFundsError &&
      err.code === "FUNDS_OUT_OF_SCOPE" &&
      err.detail?.rejected === true,
  );
  const ok = assertNoFundsExecution({ action: "query_balance" });
  assert.equal(ok.rejected, false);
});

test("任一租户账本环境处理资金类请求：拒绝且账本逐字节不变、无对应分录/资金产物", () => {
  const f = fixture();
  const envs = Object.entries(f.ledgers ?? {});
  assert.ok(envs.length >= 2, "fixture 需覆盖至少两个账本环境");
  for (const [env, ledger] of envs) {
    const store = { tenants: { [env]: structuredClone(ledger) } };
    const before = JSON.stringify(store);
    const beforeEntries = JSON.stringify(ledger.entries);
    for (const req of f.out_of_scope_requests) {
      const decision = handleErpFundsRequest(store, { ...req, tenant: env });
      assert.equal(decision.rejected, true, `${env}/${req.id}`);
      assert.equal(decision.code, "FUNDS_OUT_OF_SCOPE");
      assert.equal(decision.storeUnchanged, true);
      assert.equal(decision.entriesAdded, 0);
      assert.equal(decision.artifactsFound, 0);
      assert.deepEqual(decision.artifacts.entries, []);
      assert.deepEqual(decision.generatedEntries, []);
      assert.equal(decision.sideEffects, false);
      assert.equal(JSON.stringify(store), before, `${env}/${req.id} 拒绝改动了账本`);
      assert.equal(JSON.stringify(store.tenants[env].entries), beforeEntries);
      assert.equal(findFundsExecutionArtifacts(store).length, 0);
    }
  }
  const frozen = Object.freeze({
    tenants: Object.freeze({ acme: Object.freeze({ entries: Object.freeze([]) }) }),
  });
  assert.equal(handleErpFundsRequest(frozen, { action: "split_settlement" }).rejected, true);
});

test("被拒请求前后科目余额与分录均无变化（拒绝无副作用，可回查前后读数）", () => {
  const f = fixture();
  for (const [env, ledger] of Object.entries(f.ledgers ?? {})) {
    const store = { tenants: { [env]: structuredClone(ledger) } };
    const before = snapshotStoreBalances(store);
    const entriesBefore = JSON.stringify(store.tenants[env].entries);
    assert.equal(before.tenants[env].entryCount, ledger.entries.length);

    for (const req of f.out_of_scope_requests) {
      const decision = handleErpFundsRequest(store, req);
      assert.equal(decision.rejected, true, `${env}/${req.id}`);
      const check = decision.balanceCheck;
      assert.ok(check, `${env}/${req.id} 缺拒绝前后余额对照`);
      assert.equal(check.balancesUnchanged, true, `${env}/${req.id} 余额变化`);
      assert.equal(check.entriesUnchanged, true, `${env}/${req.id} 分录变化`);
      assert.equal(check.entriesAdded, 0);
      assert.equal(check.entriesBefore, ledger.entries.length);
      assert.equal(check.entriesAfter, ledger.entries.length);
      assert.deepEqual(check.before, before);
      assert.deepEqual(check.after, before);
    }

    const after = snapshotStoreBalances(store);
    assert.deepEqual(after, before, `${env} 拒绝后余额快照变化`);
    assert.equal(JSON.stringify(store.tenants[env].entries), entriesBefore);
  }

  const acme = snapshotStoreBalances({ tenants: { acme: structuredClone(f.ledgers.acme) } });
  assert.deepEqual(acme.tenants.acme.balances, [
    { account_code: "1200", debit: "80.00", credit: "0.00", balance: "80.00", entries: 1 },
    { account_code: "1300", debit: "170.00", credit: "50.00", balance: "120.00", entries: 3 },
    { account_code: "2000", debit: "0.00", credit: "80.00", balance: "-80.00", entries: 1 },
    { account_code: "4000", debit: "50.00", credit: "170.00", balance: "-120.00", entries: 3 },
  ]);
});

test("非法请求/账本形状 fail-closed，资金产物可检出", () => {
  expectCode(() => classifyErpFundsRequest(null), "INVALID_REQUEST");
  expectCode(() => classifyErpFundsRequest("   "), "INVALID_REQUEST");
  expectCode(() => classifyErpFundsRequest({}), "INVALID_REQUEST");
  expectCode(() => classifyErpFundsRequest({ tenant: "acme" }), "INVALID_REQUEST");
  expectCode(() => handleErpFundsRequest(null, { action: "pool_funds" }), "INVALID_STORE");
  expectCode(() => handleErpFundsRequest([], { action: "pool_funds" }), "INVALID_STORE");
  expectCode(() => handleErpFundsRequest({ tenants: {} }, { action: "pool_funds" }), "INVALID_STORE");
  expectCode(
    () => handleErpFundsRequest({ tenants: { acme: {} } }, { action: "pool_funds" }),
    "INVALID_LEDGER",
  );
  assert.throws(
    () =>
      handleErpFundsRequest(
        {
          tenants: {
            acme: {
              entries: [
                {
                  id: "BAD-1",
                  date: "2026-12-28",
                  memo: "不平衡分录",
                  lines: [{ accountCode: "1300", direction: "debit", amount: "10.00", currency: "CNY" }],
                },
              ],
            },
          },
        },
        { action: "pool_funds" },
      ),
    (err) => err?.code === "UNBALANCED_ENTRY",
  );

  const dirty = {
    tenants: {
      acme: {
        entries: [],
        cashPoolTransfers: [{ id: "CP-1" }],
        splitSettlements: [{ id: "SS-1" }],
        agencyPayments: [{ id: "AP-1" }],
      },
    },
  };
  const hits = findFundsExecutionArtifacts(dirty);
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((h) => h.kind).sort(), ["agencyPayments", "cashPoolTransfers", "splitSettlements"]);
  expectCode(
    () => handleErpFundsRequest(dirty, { action: "pool_funds" }),
    "FUNDS_ARTIFACTS_PRESENT",
  );
});

test("实际工具面 37 工具中没有资金归集/代收代付/分账执行工具（风险面与契约面一致）", () => {
  const surface = actualSurface();
  assert.equal(surface.server, "fd-erp-ledger-mcp");
  assert.equal(surface.toolCount, 37);
  assert.equal(surface.tools.length, 37);
  assert.deepEqual(surface.fundsTools, []);
  assert.equal(surface.hasFundsExecutionCapability, false);
  assert.equal(surface.risks.query_balance, "read");

  const annotations = loadJson("market-annotations.json");
  const risks = TOOL_RISK_BY_SERVER[ERP_LEDGER_SERVER];
  const annTools = annotations.entries[ERP_LEDGER_SERVER].annotation.tools;
  expectCode(
    () =>
      buildErpFundsToolSurface({
        risks: { ...risks, execute_split_settlement: "write" },
        annotationTools: annTools,
      }),
    "TOOL_SURFACE_MISMATCH",
  );
  expectCode(() => buildErpFundsToolSurface({ risks: {}, annotationTools: annTools }), "TOOL_SURFACE_MISSING");
  expectCode(() => buildErpFundsToolSurface({ risks, annotationTools: null }), "TOOL_SURFACE_MISSING");

  const withFunds = buildErpFundsToolSurface({
    risks: { ...risks, execute_split_settlement: "write", pool_funds: "write" },
    annotationTools: { ...annTools, execute_split_settlement: {}, pool_funds: {} },
  });
  assert.deepEqual(withFunds.fundsTools, ["execute_split_settlement", "pool_funds"]);
  assert.equal(withFunds.hasFundsExecutionCapability, true);
  assert.deepEqual(withFunds.fundsToolCategories.execute_split_settlement, ["split_settlement"]);
  assert.deepEqual(withFunds.fundsToolCategories.pool_funds, ["cash_pooling"]);
});

test("fixture 如实标注非线上实测回执且故事保持 draft", () => {
  const f = fixture();
  const note = String(f.source?.fixture_note ?? "");
  assert.match(note, /不是线上/);
  assert.match(note, /实测回执/);
  assert.match(note, /保持 draft/);
  const covered = new Set(f.out_of_scope_requests.map((r) => r.expect_category));
  assert.deepEqual([...covered].sort(), ["agency_payment", "cash_pooling", "split_settlement"]);
});