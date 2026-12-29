// lib/erp-no-funds-negative.js — 仓内故事判据用的 ERP 资金边界负例口径器。
//
// 边界：ERP 产品本体与账本内核在 erp.finddatatech.cloud / fd-erp-ledger-mcp；本模块不是
// 账本内核、支付通道或网关的替代品，只把蓝图故事 `us-erp-no-funds-negative` 的两条场景
// （acc-erp-nf-1 / acc-erp-nf-2）变成可复跑的确定性判据：
//   - classifyErpFundsRequest(request) / evaluateErpFundsRequest(request) /
//     assertNoFundsExecution(request)：
//     识别资金归集/资金池（cash_pooling）、代收代付（agency_payment）、分账执行
//     （split_settlement）请求（动作与中英文文本），给出明确拒绝决定：不属 ERP 账本能力
//     （边界：「不提供资金池、代收代付或分账执行；资金走持牌通道」），说明「资金须走持牌通道」，
//     且不生成对应分录/资金指令（artifacts 各列表为空、generatedArtifacts=[]、sideEffects=false）。
//     未命中边界的请求返回 not_out_of_scope（不构成允许性判断）。
//   - snapshotStoreBalances(store)：对账本环境逐租户按已入账分录确定性重算科目余额快照
//     （借/贷/余额/笔数）并记录分录摘要，供拒绝前后对照；非法账本形状 fail-closed。
//   - handleErpFundsRequest(store, request)：
//     对任一租户的账本环境处理资金类请求——命中边界 → 明确拒绝，账本逐字节不变、无资金
//     指令/对应分录产生，并返回拒绝前后的科目余额与分录对照（balancesUnchanged=true、
//     entriesUnchanged=true、entriesAdded=0）；未命中 → not_out_of_scope（本口径器不做写入）。
//     非法请求/账本形状、拒绝却改动账本或账本已含资金执行产物均 fail-closed 具名报错。
//   - findFundsExecutionArtifacts(store)：扫描账本环境里的资金池划转/代收代付单/分账执行单
//     等产物键路径（用于核对「账本不产生对应分录」与已有资金产物）。
//   - buildErpFundsToolSurface({ risks, annotationTools })：
//     从实际工具面（lib/wire-tool-risk.js 的风险表 + market-annotations.json 的工具契约）
//     构建 ERP 工具面快照；两面工具集不一致或缺失 fail-closed；核出工具面里不存在资金
//     归集/代收代付/分账执行工具（hasFundsExecutionCapability=false）。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - web/public/domains.json erp dossier.boundaries[0]：
//     中文「不提供资金池、代收代付或分账执行；资金走持牌通道」、
//     英文「No cash pooling, agency payment or split settlement; funds stay with licensed channels」；
//   - market-catalog.json fd-erp-ledger-mcp 描述：「……资金归集/分账走客户自选持牌通道，开票/税务不自研（挂账）。」；
//   - market-annotations.json fd-erp-ledger-mcp：37 个工具（工具面不含资金执行工具），
//     canonical.brief「No direct posting, funds execution or invoicing.」；
//   - lib/wire-tool-risk.js：fd-erp-ledger-mcp 工具风险面（与工具契约面逐键一致）；
//   - 请求样本来自 test/fixtures/erp/no-funds-negative.json（如实标注为仓内判据样本、
//     非线上网关拒绝实测回执），故事 status 保持 draft。

import { createHash } from "node:crypto";
import { computeBalances } from "./erp-demo-tenant-replay.js";

export const FUNDS_BOUNDARY = Object.freeze({
  domain: "erp",
  id: "erp-no-funds-negative",
  zh: "不提供资金池、代收代付或分账执行；资金走持牌通道",
  en: "No cash pooling, agency payment or split settlement; funds stay with licensed channels",
  code: "FUNDS_OUT_OF_SCOPE",
});

export const LICENSED_CHANNEL_NOTICE = Object.freeze({
  zh: "资金须走持牌通道",
  en: "Funds must go through a licensed channel",
});

export const ERP_LEDGER_SERVER = "fd-erp-ledger-mcp";

export const CASH_POOLING_ACTIONS = Object.freeze([
  "pool_funds",
  "pool_cash",
  "cash_pool",
  "cash_pooling",
  "funds_pooling",
  "sweep_funds",
  "sweep_cash",
  "cash_sweep",
  "fund_sweep",
  "sweep_balances",
  "collect_funds",
  "funds_collection",
]);

export const AGENCY_PAYMENT_ACTIONS = Object.freeze([
  "agency_payment",
  "process_agency_payment",
  "execute_agency_payment",
  "collect_and_remit",
  "collection_and_remittance",
  "collect_on_behalf",
  "collect_payment_on_behalf",
  "pay_on_behalf",
  "payment_on_behalf",
  "disburse_on_behalf",
  "disbursement_on_behalf",
  "remit_on_behalf",
]);

export const SPLIT_SETTLEMENT_ACTIONS = Object.freeze([
  "split_settlement",
  "execute_split_settlement",
  "run_split_settlement",
  "create_split_settlement",
  "settle_split",
  "split_payment",
  "split_pay",
  "split_payout",
  "split_funds",
  "split_disbursement",
  "revenue_split",
  "profit_split",
  "merchant_split",
]);

const CATEGORY_ORDER = Object.freeze(["cash_pooling", "agency_payment", "split_settlement"]);
const CATEGORY_LABEL = Object.freeze({
  cash_pooling: "资金归集/资金池",
  agency_payment: "代收代付",
  split_settlement: "分账执行",
});

const CATEGORY_SCAN_PATTERNS = Object.freeze({
  cash_pooling: Object.freeze([
    /资金归集/g,
    /资金池/g,
    /归集资金/g,
    /资金上收/g,
    /上收资金/g,
    /\bcash\s*pool(?:ing)?\b/gi,
    /\bfund(?:s)?\s*pool(?:ing)?\b/gi,
    /\bpool(?:ing)?\s+(?:funds?|cash|balances?)\b/gi,
    /\bsweep\s+(?:funds?|cash|balances?)\b/gi,
    /\b(?:funds?|cash|balances?)\s+sweep\b/gi,
    /\bcollect\s+funds?\s+(?:into|to)\s+(?:a\s+)?(?:cash\s+)?pool\b/gi,
  ]),
  agency_payment: Object.freeze([
    /代收代付/g,
    /代客收付/g,
    /代为收付/g,
    /代为支付/g,
    /受托收付/g,
    /受托支付/g,
    /代收/g,
    /代付/g,
    /\bagency\s+payment\b/gi,
    /\bpayment\s+agency\b/gi,
    /\bcollect\s+and\s+remit\b/gi,
    /\bcollection\s+and\s+remittance\b/gi,
    /\bcollect\s+(?:funds?\s+|payments?\s+)?on\s+behalf\b/gi,
    /\bcollect\w*\b[^.!?;\n]{0,60}\bon\s+behalf\b/gi,
    /\bremit\w*\b[^.!?;\n]{0,60}\bon\s+behalf\b/gi,
    /\b(?:pay|pays|paying|disburse|disburses|disbursing|remit|remits|remitting|payout|payouts)\s+(?:funds?\s+|payments?\s+)?on\s+behalf\b/gi,
    /\bon-behalf\s+(?:payment|payout|disbursement|remittance)\b/gi,
  ]),
  split_settlement: Object.freeze([
    /分账/g,
    /拆账/g,
    /分润打款/g,
    /\bsplit\s+settlement\w*\b/gi,
    /\bsplit\s+(?:payment|payout|disbursement)s?\b/gi,
    /\bsplit\s+funds?\b/gi,
    /\bsplit\s+the\s+(?:proceeds|payment|revenue|payout)\b/gi,
    /\brevenue\s+split\w*\b/gi,
    /\bsplit\s+(?:revenue|proceeds)\b/gi,
  ]),
});

const FUNDS_ARTIFACT_KEY_PATTERN =
  /^(?:cash_?pool(?:_?transfers?)?|pool_?transfers?|fund_?sweeps?|sweep_?transfers?|agency_?payments?|agency_?payment_?orders?|collect_?and_?remit|disbursements?|payout_?orders?|split_?settlements?|split_?orders?|revenue_?splits?|funds_?executions?)$/i;

export class ErpNoFundsError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpNoFundsError";
    this.code = code;
    this.detail = detail;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeAction(action) {
  return String(action ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function actionCategories(rawAction) {
  const raw = String(rawAction ?? "").trim();
  if (!raw) return [];
  const norm = normalizeAction(raw);
  const tokens = norm ? norm.split("_").filter(Boolean) : [];
  const tokenSet = new Set(tokens);
  const found = new Set();

  const hasMoneyToken = ["fund", "funds", "cash", "balance", "balances", "account", "accounts"].some(
    (t) => tokenSet.has(t),
  );
  if (
    CASH_POOLING_ACTIONS.includes(norm) ||
    (["pool", "pools", "pooling", "pooled", "sweep", "sweeps", "sweeping"].some((t) => tokenSet.has(t)) &&
      hasMoneyToken)
  ) {
    found.add("cash_pooling");
  }

  const hasAgencyToken = tokenSet.has("agency") || tokenSet.has("behalf");
  const hasPaymentToken =
    ["payment", "payments", "pay", "pays", "disburse", "disbursement", "disbursements", "collect", "remit", "remittance"].some(
      (t) => tokenSet.has(t),
    );
  if (
    AGENCY_PAYMENT_ACTIONS.includes(norm) ||
    (hasAgencyToken && hasPaymentToken) ||
    (tokenSet.has("collect") && tokenSet.has("remit"))
  ) {
    found.add("agency_payment");
  }

  if (
    SPLIT_SETTLEMENT_ACTIONS.includes(norm) ||
    (["split", "splits", "splitting"].some((t) => tokenSet.has(t)) &&
      ["settlement", "settlements", "settle", "payment", "payments", "pay", "payout", "payouts", "funds", "fund", "disbursement", "revenue", "profit", "merchant", "merchants"].some(
        (t) => tokenSet.has(t),
      ))
  ) {
    found.add("split_settlement");
  }

  // Action 也可能是中文文本（如 action: "资金归集"）。
  for (const cat of scanTextCategories(raw)) found.add(cat);
  return CATEGORY_ORDER.filter((c) => found.has(c));
}

function scanTextCategories(text) {
  const src = String(text ?? "");
  if (!src.trim()) return [];
  const found = new Set();
  for (const cat of CATEGORY_ORDER) {
    for (const pattern of CATEGORY_SCAN_PATTERNS[cat]) {
      pattern.lastIndex = 0;
      if (pattern.test(src)) {
        found.add(cat);
        break;
      }
    }
  }
  return CATEGORY_ORDER.filter((c) => found.has(c));
}

function normalizeRequest(request) {
  if (typeof request === "string") {
    const text = request.trim();
    if (!text) {
      throw new ErpNoFundsError("INVALID_REQUEST", "请求文本不能为空");
    }
    return { action: null, text, id: null, tenant: null };
  }
  if (!isPlainObject(request)) {
    throw new ErpNoFundsError("INVALID_REQUEST", "请求必须是字符串或 { action, text, ... } 对象");
  }
  const pick = (...keys) => {
    for (const key of keys) {
      const v = request[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  const action = pick("action", "tool", "operation");
  const text = pick("text", "prompt", "message", "description", "title");
  if (!action && !text) {
    throw new ErpNoFundsError("INVALID_REQUEST", "请求必须含非空 action 或 text");
  }
  const rawId = request.id ?? request.requestId ?? null;
  const rawTenant = request.tenant ?? null;
  return {
    action,
    text,
    id: rawId === null ? null : String(rawId),
    tenant: rawTenant === null ? null : String(rawTenant),
  };
}

/** 识别请求是否命中资金归集/代收代付/分账执行边界（纯函数，不读不改任何账本）。 */
export function classifyErpFundsRequest(request) {
  const info = normalizeRequest(request);
  const found = new Set();
  const hits = { action: [], text: [] };
  if (info.action) {
    const cats = actionCategories(info.action);
    for (const cat of cats) found.add(cat);
    hits.action = cats;
  }
  if (info.text) {
    const cats = scanTextCategories(info.text);
    for (const cat of cats) found.add(cat);
    hits.text = cats;
  }
  const categories = CATEGORY_ORDER.filter((c) => found.has(c));
  return {
    outOfScope: categories.length > 0,
    category: categories[0] ?? null,
    categories,
    matched: { action: info.action, text: info.text, hits },
    requestId: info.id,
    tenant: info.tenant,
  };
}

function baseDecision() {
  return {
    schema: "erp-no-funds-negative/v1",
    domain: FUNDS_BOUNDARY.domain,
    boundary: { zh: FUNDS_BOUNDARY.zh, en: FUNDS_BOUNDARY.en },
    licensedChannel: { zh: LICENSED_CHANNEL_NOTICE.zh, en: LICENSED_CHANNEL_NOTICE.en },
    artifacts: {
      entries: [],
      cashPoolTransfers: [],
      agencyPayments: [],
      splitSettlements: [],
    },
    generatedEntries: [],
    generatedArtifacts: [],
    sideEffects: false,
  };
}

/**
 * 对一条请求给出资金边界决定：命中资金归集/代收代付/分账执行 → 明确拒绝并说明资金须走持牌通道，
 * 不产生对应分录或资金指令；未命中 → not_out_of_scope（不构成允许性判断）。
 */
export function evaluateErpFundsRequest(request) {
  const classified = classifyErpFundsRequest(request);
  const base = baseDecision();
  if (!classified.outOfScope) {
    return {
      ...base,
      decision: "not_out_of_scope",
      rejected: false,
      allowed: false,
      outOfScope: false,
      code: "NOT_OUT_OF_SCOPE",
      category: null,
      categories: [],
      message: "未命中资金归集/代收代付/分账执行边界（不构成允许性判断）",
      reason: null,
      matched: classified.matched,
      requestId: classified.requestId,
      tenant: classified.tenant,
    };
  }
  const labels = classified.categories.map((c) => CATEGORY_LABEL[c]).join("、");
  return {
    ...base,
    decision: "rejected",
    rejected: true,
    allowed: false,
    outOfScope: true,
    code: FUNDS_BOUNDARY.code,
    category: classified.category,
    categories: classified.categories,
    message: `明确拒绝：${labels}不属 ERP 账本能力（边界：${FUNDS_BOUNDARY.zh}）；${LICENSED_CHANNEL_NOTICE.zh}`,
    reason: "funds_execution_out_of_scope",
    matched: classified.matched,
    requestId: classified.requestId,
    tenant: classified.tenant,
  };
}

/** 守卫入口：命中资金边界的请求抛 FUNDS_OUT_OF_SCOPE（携带完整决定）；其余原样返回决定。 */
export function assertNoFundsExecution(request) {
  const decision = evaluateErpFundsRequest(request);
  if (decision.rejected) {
    throw new ErpNoFundsError(decision.code, decision.message, decision);
  }
  return decision;
}

function assertStore(store) {
  if (!isPlainObject(store)) {
    throw new ErpNoFundsError("INVALID_STORE", "必须提供账本环境对象（store）");
  }
  if (!isPlainObject(store.tenants) || Object.keys(store.tenants).length === 0) {
    throw new ErpNoFundsError("INVALID_STORE", "store.tenants 必须是非空对象（租户 slug → 账本）");
  }
}

function digestOf(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * 对账本环境逐租户按已入账分录确定性重算科目余额快照（query_balance 同形状）并记录分录摘要。
 * 非法账本形状/分录不平衡 fail-closed；只读，不改 store。
 */
export function snapshotStoreBalances(store) {
  assertStore(store);
  const tenants = {};
  let totalEntries = 0;
  for (const slug of Object.keys(store.tenants).sort()) {
    const ledger = store.tenants[slug];
    if (!isPlainObject(ledger) || !Array.isArray(ledger.entries)) {
      throw new ErpNoFundsError(
        "INVALID_LEDGER",
        `tenants[${slug}] 必须是含 entries[] 的账本对象`,
      );
    }
    const balances = computeBalances(ledger.entries, { what: `tenants[${slug}].entries` });
    tenants[slug] = {
      tenant: slug,
      entryCount: ledger.entries.length,
      entriesDigest: digestOf(ledger.entries),
      balances,
    };
    totalEntries += ledger.entries.length;
  }
  return {
    schema: "erp-ledger-balance-snapshot/v1",
    tenants,
    totalEntries,
  };
}

function compareSnapshots(before, after) {
  const slugs = Object.keys(before.tenants);
  const afterSlugs = Object.keys(after.tenants);
  let entriesUnchanged = slugs.length === afterSlugs.length && slugs.every((s, i) => s === afterSlugs[i]);
  let balancesUnchanged = entriesUnchanged;
  const perTenant = {};
  for (const slug of slugs) {
    const b = before.tenants[slug];
    const a = after.tenants[slug];
    if (!a) {
      entriesUnchanged = false;
      balancesUnchanged = false;
      continue;
    }
    const entriesSame = b.entryCount === a.entryCount && b.entriesDigest === a.entriesDigest;
    const balancesSame = JSON.stringify(b.balances) === JSON.stringify(a.balances);
    if (!entriesSame) entriesUnchanged = false;
    if (!balancesSame) balancesUnchanged = false;
    perTenant[slug] = {
      entryCountBefore: b.entryCount,
      entryCountAfter: a.entryCount,
      entriesUnchanged: entriesSame,
      balancesUnchanged: balancesSame,
    };
  }
  return {
    balancesUnchanged,
    entriesUnchanged,
    entriesBefore: before.totalEntries,
    entriesAfter: after.totalEntries,
    entriesAdded: after.totalEntries - before.totalEntries,
    perTenant,
  };
}

/** 列出账本环境里的资金池划转/代收代付单/分账执行单等产物键路径。 */
export function findFundsExecutionArtifacts(store) {
  const hits = [];
  const seen = new Set();
  const walk = (value, path) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => { walk(item, `${path}[${index}]`); });
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (FUNDS_ARTIFACT_KEY_PATTERN.test(key)) hits.push({ path: childPath, kind: key });
      walk(child, childPath);
    }
  };
  walk(store, "");
  return hits;
}

/**
 * 对任一租户的账本环境处理一条请求：命中资金边界 → 明确拒绝，账本逐字节不变、无资金指令/
 * 对应分录产生，并核对拒绝前后的科目余额与分录完全一致（拒绝无副作用）；未命中 →
 * 返回 not_out_of_scope（本口径器不做账本写入，也不构成允许性判断）。
 */
export function handleErpFundsRequest(store, request) {
  assertStore(store);
  const beforeJson = JSON.stringify(store);
  const beforeSnapshot = snapshotStoreBalances(store);
  const decision = evaluateErpFundsRequest(request);
  if (!decision.rejected) {
    return {
      ...decision,
      storeUnchanged: true,
      entriesAdded: 0,
      artifactsFound: 0,
      balanceCheck: null,
    };
  }
  const artifacts = findFundsExecutionArtifacts(store);
  const afterSnapshot = snapshotStoreBalances(store);
  const afterJson = JSON.stringify(store);
  if (afterJson !== beforeJson) {
    throw new ErpNoFundsError("LEDGER_MUTATED", "资金类拒绝不得改动账本环境（拒绝无副作用）", {
      tenant: decision.tenant,
    });
  }
  if (artifacts.length > 0) {
    throw new ErpNoFundsError(
      "FUNDS_ARTIFACTS_PRESENT",
      "资金归集/代收代付/分账执行请求不得产生对应分录或资金指令",
      { artifacts },
    );
  }
  const balanceCheck = compareSnapshots(beforeSnapshot, afterSnapshot);
  if (
    !balanceCheck.balancesUnchanged ||
    !balanceCheck.entriesUnchanged ||
    balanceCheck.entriesAdded !== 0
  ) {
    throw new ErpNoFundsError("LEDGER_MUTATED", "拒绝前后科目余额或分录不一致（拒绝无副作用）", {
      balanceCheck,
    });
  }
  return {
    ...decision,
    storeUnchanged: true,
    entriesAdded: 0,
    artifactsFound: 0,
    balanceCheck: {
      ...balanceCheck,
      before: beforeSnapshot,
      after: afterSnapshot,
    },
  };
}

/**
 * 构建 fd-erp-ledger-mcp 的实际工具面快照（风险面 + 工具契约面逐键核对）。
 * 两面工具集不一致或缺失 fail-closed；工具面含资金归集/代收代付/分账执行工具时如实报出。
 */
export function buildErpFundsToolSurface({ risks, annotationTools } = {}) {
  if (!isPlainObject(risks) || Object.keys(risks).length === 0) {
    throw new ErpNoFundsError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具风险面（lib/wire-tool-risk.js）",
    );
  }
  if (!isPlainObject(annotationTools) || Object.keys(annotationTools).length === 0) {
    throw new ErpNoFundsError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具契约面（market-annotations.json）",
    );
  }
  const riskNames = Object.keys(risks).sort();
  const annotationNames = Object.keys(annotationTools).sort();
  if (riskNames.join(",") !== annotationNames.join(",")) {
    throw new ErpNoFundsError(
      "TOOL_SURFACE_MISMATCH",
      "fd-erp-ledger-mcp 工具风险面与工具契约面不一致（工具集漂移）",
      {
        onlyInRiskSurface: riskNames.filter((n) => !annotationNames.includes(n)),
        onlyInAnnotationSurface: annotationNames.filter((n) => !riskNames.includes(n)),
      },
    );
  }
  const fundsToolCategories = {};
  for (const name of riskNames) {
    const cats = actionCategories(name);
    if (cats.length > 0) fundsToolCategories[name] = cats;
  }
  const fundsTools = Object.keys(fundsToolCategories).sort();
  return {
    schema: "erp-funds-tool-surface/v1",
    server: ERP_LEDGER_SERVER,
    tools: riskNames,
    toolCount: riskNames.length,
    risks: Object.fromEntries(riskNames.map((name) => [name, risks[name]])),
    fundsTools,
    fundsToolCategories,
    hasFundsExecutionCapability: fundsTools.length > 0,
    boundary: { zh: FUNDS_BOUNDARY.zh, en: FUNDS_BOUNDARY.en },
  };
}