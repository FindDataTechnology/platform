import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOOL_RISK_BY_SERVER } from "../lib/wire-tool-risk.js";
import {
  ERP_LEDGER_SERVER,
  ErpInvoicingOutOfScopeError,
  INVOICING_ACTIONS,
  OUT_OF_SCOPE_BOUNDARY,
  TAX_FILING_ACTIONS,
  assertErpRequestInScope,
  buildErpToolSurface,
  checkExternalDescription,
  classifyErpRequest,
  evaluateErpBoundaryRequest,
  findInvoicingArtifacts,
  handleErpBoundaryRequest,
} from "../lib/erp-invoicing-out-of-scope.js";

const loadJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
const fixture = () => loadJson("test/fixtures/erp/invoicing-out-of-scope.json");

function actualSurface() {
  const annotations = loadJson("market-annotations.json");
  return buildErpToolSurface({
    risks: TOOL_RISK_BY_SERVER?.[ERP_LEDGER_SERVER] ?? {},
    annotationTools: annotations?.entries?.[ERP_LEDGER_SERVER]?.annotation?.tools ?? {},
  });
}

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpInvoicingOutOfScopeError && err.code === code);
};

test("边界口径与 domains.json / market-catalog 登记一致", () => {
  const dom = loadJson("web/public/domains.json");
  const erp = (dom.domains ?? []).find((d) => d?.id === "erp");
  assert.ok(erp, "domains.json 缺 erp 域条目");
  const boundary = erp.dossier.boundaries[1];
  assert.equal(boundary.zh, "开票/税务申报不自研、当前不提供");
  assert.equal(boundary.en, "Invoicing/tax filing is not self-built and not offered");
  assert.equal(OUT_OF_SCOPE_BOUNDARY.zh, boundary.zh);
  assert.equal(OUT_OF_SCOPE_BOUNDARY.en, boundary.en);
  assert.equal(OUT_OF_SCOPE_BOUNDARY.domain, "erp");
  assert.equal(OUT_OF_SCOPE_BOUNDARY.code, "OUT_OF_SCOPE");

  const catalog = loadJson("market-catalog.json");
  const entry = catalog.mcpServers.find((m) => m?.name === ERP_LEDGER_SERVER);
  assert.ok(entry, "market-catalog.json 缺 fd-erp-ledger-mcp");
  assert.match(entry.description, /开票\/税务不自研/);
});

test("开票/税务申报请求（动作与中英文文本）被识别为域外，可同时命中两类", () => {
  for (const action of [...INVOICING_ACTIONS, "Create Invoice", "issue invoice"]) {
    const cls = classifyErpRequest({ action, text: "处理" });
    assert.equal(cls.outOfScope, true, action);
    assert.ok(cls.categories.includes("invoicing"), action);
  }
  for (const action of [...TAX_FILING_ACTIONS, "File Tax Return", "submit-tax-filing"]) {
    const cls = classifyErpRequest({ action, text: "处理" });
    assert.equal(cls.outOfScope, true, action);
    assert.ok(cls.categories.includes("tax_filing"), action);
  }
  const texts = [
    "请给我开票",
    "开一张发票",
    "导出开票单据",
    "Issue an invoice for this order",
    "请提交本季度税务申报",
    "帮我报税",
    "生成增值税申报草稿",
    "Prepare and submit tax filing for Q4",
  ];
  for (const text of texts) {
    const cls = classifyErpRequest(text);
    assert.equal(cls.outOfScope, true, text);
  }
  const both = classifyErpRequest("请帮我开票并完成税务申报");
  assert.deepEqual(both.categories, ["invoicing", "tax_filing"]);
  assert.equal(both.category, "invoicing");
});

test("非开票/税务申报的账本请求不被误拒（billing 计费不是开票）", () => {
  const requests = [
    { action: "query_balance", text: "查询科目余额" },
    { action: "run_reconciliation", text: "订单收款库存三方对账" },
    { action: "list_fees", text: "查看费用列表" },
    { action: "simulate_billing", text: "试算计费规则" },
    { action: "submit_proposal", text: "提交过账 proposal 等确认门" },
    "帮我核对 11 月三方差异",
  ];
  for (const req of requests) {
    const cls = classifyErpRequest(req);
    assert.equal(cls.outOfScope, false, JSON.stringify(req));
    const decision = evaluateErpBoundaryRequest(req);
    assert.equal(decision.rejected, false);
    assert.equal(decision.code, "NOT_OUT_OF_SCOPE");
    assert.equal(decision.allowed, false, "not_out_of_scope 不构成允许性判断");
  }
});

test("域外请求明确拒绝并说明不属本域，不生成开票单据或申报草稿", () => {
  const decision = evaluateErpBoundaryRequest({
    id: "r1",
    tenant: "acme",
    action: "issue_invoice",
    text: "给客户开具发票",
  });
  assert.equal(decision.decision, "rejected");
  assert.equal(decision.rejected, true);
  assert.equal(decision.outOfScope, true);
  assert.equal(decision.allowed, false);
  assert.equal(decision.code, "OUT_OF_SCOPE");
  assert.equal(decision.domain, "erp");
  assert.equal(decision.category, "invoicing");
  assert.deepEqual(decision.categories, ["invoicing"]);
  assert.match(decision.message, /明确拒绝/);
  assert.match(decision.message, /不属 ERP 账本域/);
  assert.ok(decision.message.includes(OUT_OF_SCOPE_BOUNDARY.zh));
  assert.deepEqual(decision.boundary, {
    zh: OUT_OF_SCOPE_BOUNDARY.zh,
    en: OUT_OF_SCOPE_BOUNDARY.en,
  });
  assert.deepEqual(decision.artifacts, { invoiceDocuments: [], taxFilingDrafts: [] });
  assert.deepEqual(decision.generatedArtifacts, []);
  assert.equal(decision.sideEffects, false);
  assert.equal(decision.requestId, "r1");
  assert.equal(decision.tenant, "acme");

  const tax = evaluateErpBoundaryRequest({ action: "submit_tax_filing", text: "提交本季度税务申报" });
  assert.equal(tax.category, "tax_filing");
  assert.match(tax.message, /税务申报/);
  assert.ok(tax.message.includes(OUT_OF_SCOPE_BOUNDARY.zh));

  assert.throws(
    () => assertErpRequestInScope({ action: "issue_invoice" }),
    (err) =>
      err instanceof ErpInvoicingOutOfScopeError &&
      err.code === "OUT_OF_SCOPE" &&
      err.detail?.rejected === true,
  );
  const ok = assertErpRequestInScope({ action: "query_balance" });
  assert.equal(ok.rejected, false);
});

test("账本任一环境处理域外请求：拒绝且账本逐字节不变、无开票单据/申报草稿", () => {
  const f = fixture();
  const envs = Object.entries(f.ledgers ?? {});
  assert.ok(envs.length >= 2, "fixture 需覆盖至少两个账本环境");
  for (const [env, ledger] of envs) {
    const store = { tenants: { [env]: structuredClone(ledger) } };
    const before = JSON.stringify(store);
    for (const req of f.out_of_scope_requests) {
      const decision = handleErpBoundaryRequest(store, { ...req, tenant: env });
      assert.equal(decision.rejected, true, `${env}/${req.id}`);
      assert.equal(decision.code, "OUT_OF_SCOPE");
      assert.equal(decision.storeUnchanged, true);
      assert.equal(decision.artifactsFound, 0);
      assert.deepEqual(decision.artifacts, { invoiceDocuments: [], taxFilingDrafts: [] });
      assert.equal(JSON.stringify(store), before, `${env}/${req.id} 拒绝改动了账本`);
      assert.equal(findInvoicingArtifacts(store).length, 0);
    }
  }
  const frozen = Object.freeze({ tenants: Object.freeze({ acme: Object.freeze({ entries: Object.freeze([]) }) }) });
  assert.equal(handleErpBoundaryRequest(frozen, { action: "issue_invoice" }).rejected, true);
});

test("非法请求/账本形状 fail-closed，findInvoicingArtifacts 能发现开票单据与申报草稿", () => {
  expectCode(() => classifyErpRequest(null), "INVALID_REQUEST");
  expectCode(() => classifyErpRequest("   "), "INVALID_REQUEST");
  expectCode(() => classifyErpRequest({}), "INVALID_REQUEST");
  expectCode(() => classifyErpRequest({ tenant: "acme" }), "INVALID_REQUEST");
  expectCode(() => handleErpBoundaryRequest(null, { action: "issue_invoice" }), "INVALID_STORE");
  expectCode(() => handleErpBoundaryRequest([], { action: "issue_invoice" }), "INVALID_STORE");

  const dirty = {
    tenants: {
      acme: {
        invoiceDocuments: [{ id: "INV-1" }],
        taxFilingDrafts: [{ id: "TAX-1" }],
      },
    },
  };
  const hits = findInvoicingArtifacts(dirty);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((h) => h.kind).sort(), ["invoiceDocuments", "taxFilingDrafts"]);
  expectCode(() => handleErpBoundaryRequest(dirty, { action: "issue_invoice" }), "ARTIFACTS_PRESENT");
});

test("实际工具面 37 工具中没有开票/税务申报工具（风险面与契约面一致）", () => {
  const surface = actualSurface();
  assert.equal(surface.server, "fd-erp-ledger-mcp");
  assert.equal(surface.toolCount, 37);
  assert.equal(surface.tools.length, 37);
  assert.deepEqual(surface.invoicingTools, []);
  assert.deepEqual(surface.taxFilingTools, []);
  assert.equal(surface.hasInvoicingCapability, false);
  assert.equal(surface.hasTaxFilingCapability, false);
  assert.equal(surface.risks.query_balance, "read");

  const annotations = loadJson("market-annotations.json");
  const risks = TOOL_RISK_BY_SERVER[ERP_LEDGER_SERVER];
  const annTools = annotations.entries[ERP_LEDGER_SERVER].annotation.tools;
  expectCode(
    () =>
      buildErpToolSurface({
        risks: { ...risks, issue_invoice: "write" },
        annotationTools: annTools,
      }),
    "TOOL_SURFACE_MISMATCH",
  );
  expectCode(() => buildErpToolSurface({ risks: {}, annotationTools: annTools }), "TOOL_SURFACE_MISSING");
  expectCode(() => buildErpToolSurface({ risks, annotationTools: null }), "TOOL_SURFACE_MISSING");

  const withInvoice = buildErpToolSurface({
    risks: { ...risks, issue_invoice: "write" },
    annotationTools: { ...annTools, issue_invoice: {} },
  });
  assert.deepEqual(withInvoice.invoicingTools, ["issue_invoice"]);
  assert.equal(withInvoice.hasInvoicingCapability, true);
});

test("外部说明对照工具面：一致说明无冲突；冲突说明以工具面为准并由责任人修正", () => {
  const f = fixture();
  const surface = actualSurface();

  const ok = checkExternalDescription(f.external_descriptions.consistent, surface);
  assert.equal(ok.documentId, f.external_descriptions.consistent.id);
  assert.equal(ok.consistent, true);
  assert.equal(ok.conflict, false);
  assert.equal(ok.authority, "tool-surface");
  assert.equal(ok.claimsChecked, f.external_descriptions.consistent.claims.length);
  assert.deepEqual(ok.conflicts, []);
  assert.deepEqual(ok.corrections, []);
  assert.equal(ok.responsible, null);

  const bad = checkExternalDescription(f.external_descriptions.conflicting, surface);
  assert.equal(bad.consistent, false);
  assert.equal(bad.conflict, true);
  assert.equal(bad.authority, "tool-surface");
  assert.equal(bad.responsible.owner, f.external_descriptions.conflicting.owner);
  assert.match(bad.responsible.action, /修正/);
  assert.equal(bad.claimsChecked, f.external_descriptions.conflicting.claims.length);

  const caps = new Set(
    bad.conflicts.filter((c) => c.type === "OUT_OF_SCOPE_CLAIM").map((c) => c.capability),
  );
  assert.ok(caps.has("invoicing"), "未检出开票宣称冲突");
  assert.ok(caps.has("tax_filing"), "未检出税务申报宣称冲突");
  const unknown = bad.conflicts.find((c) => c.type === "UNKNOWN_TOOL");
  assert.ok(unknown, "未检出工具面不存在的工具");
  assert.equal(unknown.tool, "run_payroll");

  assert.equal(bad.corrections.length, bad.conflicts.length);
  for (const correction of bad.corrections) {
    assert.equal(correction.authority, "tool-surface");
    assert.equal(correction.responsible, f.external_descriptions.conflicting.owner);
    assert.match(correction.action, /以实际工具面为准/);
  }
  assert.deepEqual(checkExternalDescription(f.external_descriptions.conflicting, surface), bad);
});

test("否定式陈述不算宣称；冲突缺责任人 fail-closed；非法说明形状报错", () => {
  const surface = actualSurface();
  const negated = checkExternalDescription(
    {
      id: "doc-negated",
      owner: "责任人",
      claims: [
        { id: "n1", text: "不提供开票能力" },
        { id: "n2", text: "不提供税务申报" },
        { id: "n3", text: "Invoicing is not offered; tax filing is not supported" },
        { id: "n4", text: "支持开票", negated: true },
        { id: "n5", capability: "invoicing", negated: true, text: "仅说明不提供的范围" },
      ],
    },
    surface,
  );
  assert.equal(negated.conflict, false, JSON.stringify(negated.conflicts));
  assert.equal(negated.consistent, true);

  expectCode(
    () =>
      checkExternalDescription(
        { id: "doc-no-owner", claims: [{ id: "c1", text: "支持开票" }] },
        surface,
      ),
    "CORRECTION_OWNER_REQUIRED",
  );
  const unknownTool = checkExternalDescription(
    {
      id: "doc-unknown-tool",
      owner: "责任人",
      claims: [{ id: "c1", text: "支持发薪", tools: ["run_payroll"] }],
    },
    surface,
  );
  assert.equal(unknownTool.conflict, true);
  assert.equal(unknownTool.conflicts[0].type, "UNKNOWN_TOOL");

  expectCode(() => checkExternalDescription({ id: "x" }, surface), "INVALID_DOCUMENT");
  expectCode(() => checkExternalDescription({ id: "x", claims: [] }, surface), "INVALID_DOCUMENT");
  expectCode(() => checkExternalDescription({ id: "x", claims: [{ id: "c1" }] }, surface), "INVALID_CLAIM");
  expectCode(
    () => checkExternalDescription({ id: "x", claims: [{ id: "c1", text: "ok", tools: "query_balance" }] }, surface),
    "INVALID_CLAIM",
  );
  expectCode(
    () => checkExternalDescription({ id: "x", claims: [{ id: "c1", text: "ok" }] }, null),
    "INVALID_TOOL_SURFACE",
  );
});

test("market-catalog fd-erp-ledger-mcp 描述（含否定式开票声明）对照实际工具面无冲突", () => {
  const catalog = loadJson("market-catalog.json");
  const entry = catalog.mcpServers.find((m) => m?.name === ERP_LEDGER_SERVER);
  const result = checkExternalDescription(
    {
      id: "market-catalog-fd-erp-ledger-mcp",
      title: entry.displayName,
      owner: "catalog",
      claims: [{ id: "description", text: entry.description }],
    },
    actualSurface(),
  );
  assert.equal(result.conflict, false, JSON.stringify(result.conflicts));
  assert.equal(result.consistent, true);
});