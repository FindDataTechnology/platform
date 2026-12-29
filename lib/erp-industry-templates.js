// lib/erp-industry-templates.js — 仓内故事判据用的 ERP 新租户行业模板初始化与首笔过账口径器。
//
// 边界：ERP 产品本体与行业模板层在 erp.finddatatech.cloud / fd-erp-ledger-mcp /
// fd-erp-vertical-templates；本模块不是账本内核或模板层的替代品，只把蓝图故事
// `us-erp-industry-templates` 的场景 acc-erp-5 变成可复跑的确定性判据：
//   - 复用 lib/erp-template-switch.js 的 buildTemplateChart / initializeTenantFromTemplate：
//     把三套行业模板之一（跨境 crossborder / 餐饮 restaurant / 仓配 warehousing）展开成
//     新租户科目表（chartOfAccounts，含映射 maps_to 指向内核通用科目最小集 v1）、科目映射
//     （accountMapping）与过账规则（postingRules：下单/收款/入库/出库四动作借贷科目），
//     写入 store.tenants[tenantId] 并产出带日期（initializedAt）的初始化回执。
//     未知模板 / 已存在租户 / 缺日期 / 非法日期 / 非法 slug / 非法币种一律 fail-closed，
//     校验全部通过后才落 store（失败不产生半截状态）。
//   - postFirstEntry(store, tenantId, event)：新租户首笔过账，沿用 acc-erp-4 同一口径的
//     postBusinessEvent 按模板规则生成借贷两行平衡分录，并核对落账科目就是本租户模板规则
//     指定的借/贷科目（科目在租户科目表内、mapsTo 与模板映射一致、借贷等额）；分录
//     append-only 追加进 tenant.entries（同分录 id 重复过账 fail-closed），失败账本不变；
//     追加后可用 queryTenantBalances（lib/erp-template-switch.js）按分录重算余额。
//
// 口径锚：
//   - web/public/domains.json erp dossier.outcomes 第二条「跨境/餐饮等行业对账模板可直接套用」
//     与 dossier.boundaries 第三条「行业模板只覆盖跨境/餐饮/仓配」；
//   - 三套行业模板的科目表与映射取自 fd-erp-vertical-templates@20edf96 的 account-mapping packs
//     （与 test/fixtures/erp/industry-account-mappings.json 同源）；
//   - 内核通用科目最小集 v1 取自 fd-erp-ledger-mcp@34e8e40 migrations/0002_universal_accounts.sql
//     （12 科目；行业科目只经映射呈现，不注入内核）；
//   - 带日期的新租户模板初始化回执冻结在
//     openspec/changes/erp-industry-templates-evidence/receipts/new-tenant-template-init-2026-12-29.json
//     （2026-12-29 本地真跑：真实 fd-erp-vertical-templates 模板 pack + 真实 fd-erp-ledger-mcp
//     内核 + 真实 PostgreSQL 临时库，provenance.kind=local-real-run，非线上调用回执）；
//     故事 status 由蓝图与 Tide gate 判定，本模块不手改。

import { postBusinessEvent } from "./erp-three-way-match.js";
import {
  UNIVERSAL_ACCOUNTS,
  UNIVERSAL_PRESET_VERSION,
  buildTemplateChart,
  initializeTenantFromTemplate,
} from "./erp-template-switch.js";

export { UNIVERSAL_ACCOUNTS, UNIVERSAL_PRESET_VERSION, buildTemplateChart, initializeTenantFromTemplate };

const TENANT_SLUG_PATTERN = /^[a-z0-9_]+$/;
const TENANT_MAX_LEN = 32;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class ErpTemplateInitError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpTemplateInitError";
    this.code = code;
    this.detail = detail;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidTenantSlug(value) {
  if (typeof value !== "string") return false;
  const slug = value.trim();
  if (!slug) return false;
  return slug.length <= TENANT_MAX_LEN && TENANT_SLUG_PATTERN.test(slug);
}

/** YYYY-MM-DD 且是真实存在的日历日（2026-02-30 这类不存在的日子 fail-closed）。 */
function isValidIsoDate(value) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * 新租户首笔过账：按租户所选行业模板的过账规则落科目（借贷两行等额平衡），追加进
 * tenant.entries（append-only）。
 *
 * - 租户不存在 → UNKNOWN_TENANT；未经模板初始化（缺科目表/过账规则）→ NOT_TEMPLATE_INITIALIZED；
 * - 事件必须带合法发生日期 occurredAt → OCCURRED_AT_REQUIRED / INVALID_DATE；
 * - 未知动作 / 非法金额沿用 postBusinessEvent 的 fail-closed（UNKNOWN_ACTION / INVALID_AMOUNT）；
 * - 落账科目与模板规则/映射/借贷平衡不一致 → FIRST_POSTING_MISMATCH；
 * - 同分录 id 重复过账 → DUPLICATE_ENTRY_ID（已落账分录 append-only，更正走冲正）。
 * 校验全部通过后才追加分录；失败账本不变。
 */
export function postFirstEntry(store, tenantId, event = {}) {
  if (!isPlainObject(store) || !isPlainObject(store.tenants)) {
    throw new ErpTemplateInitError("INVALID_STORE", "账本 store 缺失或形状非法（需 { tenants: {} }）");
  }
  const slug = typeof tenantId === "string" ? tenantId.trim() : "";
  if (!isValidTenantSlug(slug)) {
    throw new ErpTemplateInitError(
      "INVALID_TENANT",
      `租户标识不合法：${JSON.stringify(tenantId)}（须为小写 slug，≤${TENANT_MAX_LEN} 字符）`,
    );
  }
  if (!Object.hasOwn(store.tenants, slug)) {
    throw new ErpTemplateInitError("UNKNOWN_TENANT", `租户 ${JSON.stringify(tenantId)} 不存在：先用行业模板初始化新租户`);
  }
  const tenant = store.tenants[slug];
  if (!isPlainObject(tenant)) {
    throw new ErpTemplateInitError("INVALID_TENANT", `租户 ${slug} 账本不是对象`);
  }
  if (!Array.isArray(tenant.chartOfAccounts) || !isPlainObject(tenant.postingRules)) {
    throw new ErpTemplateInitError("NOT_TEMPLATE_INITIALIZED", `租户 ${slug} 未经行业模板初始化（缺科目表/过账规则）`);
  }
  const occurredAtRaw = event?.occurredAt;
  if (occurredAtRaw === undefined || occurredAtRaw === null || String(occurredAtRaw).trim() === "") {
    throw new ErpTemplateInitError("OCCURRED_AT_REQUIRED", "首笔过账必须带发生日期 occurredAt（YYYY-MM-DD）");
  }
  const occurredAt = String(occurredAtRaw).trim();
  if (!isValidIsoDate(occurredAt)) {
    throw new ErpTemplateInitError(
      "INVALID_DATE",
      `事件发生日期非法：${JSON.stringify(occurredAtRaw)}（应为 YYYY-MM-DD 的真实日期）`,
    );
  }
  const entries = tenant.entries ?? [];
  if (!Array.isArray(entries)) {
    throw new ErpTemplateInitError("INVALID_LEDGER", `租户 ${slug}.entries 必须是数组`);
  }

  let posted;
  try {
    posted = postBusinessEvent(tenant, event);
  } catch (err) {
    throw new ErpTemplateInitError(err?.code ?? "POSTING_FAILED", err?.message ?? String(err), err?.detail ?? null);
  }
  const rule = tenant.postingRules[posted.action];
  if (!isPlainObject(rule)) {
    throw new ErpTemplateInitError("TEMPLATE_RULE_MISSING", `租户 ${slug} 的模板缺动作 ${posted.action} 的过账规则`);
  }
  const accountByCode = new Map(tenant.chartOfAccounts.map((a) => [a?.code, a]));
  const [debitLine, creditLine] = posted.lines ?? [];
  const checkLine = (line, expectedCode, side) => {
    const account = accountByCode.get(expectedCode);
    if (!account) {
      throw new ErpTemplateInitError("FIRST_POSTING_MISMATCH", `租户 ${slug} 科目表缺 ${side} 科目 ${expectedCode}`);
    }
    if (!line || line.accountCode !== expectedCode) {
      throw new ErpTemplateInitError(
        "FIRST_POSTING_MISMATCH",
        `首笔过账 ${side} 落科目 ${line?.accountCode ?? "(空)"} ≠ 模板规则 ${expectedCode}`,
      );
    }
    if (line.mapsTo !== account.maps_to) {
      throw new ErpTemplateInitError(
        "FIRST_POSTING_MISMATCH",
        `首笔过账 ${side} 科目 ${expectedCode} mapsTo=${line.mapsTo} ≠ 模板映射 ${account.maps_to}`,
      );
    }
  };
  checkLine(debitLine, rule.debit, "debit");
  checkLine(creditLine, rule.credit, "credit");
  if (debitLine?.direction !== "debit" || creditLine?.direction !== "credit") {
    throw new ErpTemplateInitError("FIRST_POSTING_MISMATCH", "首笔过账借贷方向错（应借/贷各一行）");
  }
  if (posted.balanced !== true || posted.debitTotal !== posted.creditTotal) {
    throw new ErpTemplateInitError(
      "FIRST_POSTING_MISMATCH",
      `首笔过账借贷不平衡：借 ${posted.debitTotal} / 贷 ${posted.creditTotal}`,
    );
  }
  const entryId = String(posted.entryId ?? "").trim();
  if (!entryId) throw new ErpTemplateInitError("INVALID_ENTRY", "过账结果缺分录 id");
  if (entries.some((e) => e?.id === entryId)) {
    throw new ErpTemplateInitError(
      "DUPLICATE_ENTRY_ID",
      `分录 id 已存在：${entryId}（同一业务事件不得重复过账；已落账分录 append-only，更正走冲正）`,
    );
  }

  const ledgerEntry = {
    id: entryId,
    date: occurredAt,
    memo: posted.memo,
    ref: posted.ref ?? event?.ref ?? null,
    source: `template-init:${tenant.template}`,
    action: posted.action,
    template: posted.template,
    reversalOf: null,
    lines: (posted.lines ?? []).map((l) => ({
      accountCode: l.accountCode,
      direction: l.direction,
      amount: l.amount,
      currency: l.currency,
    })),
  };
  tenant.entries = [...entries, ledgerEntry];
  return {
    schema: "erp-industry-template-first-posting/v1",
    tenant: slug,
    template: tenant.template,
    templateLabel: tenant.templateLabel ?? null,
    action: posted.action,
    entry: ledgerEntry,
    balanced: true,
    summary: `租户 ${slug} 按新租户行业模板「${tenant.templateLabel ?? tenant.template}」(${tenant.template}) 首笔过账 ${posted.action} ${posted.debitTotal}（${ledgerEntry.lines.map((l) => `${l.accountCode}/${l.direction}`).join("，")}），分录 ${entryId} 已追加；借贷平衡`,
  };
}