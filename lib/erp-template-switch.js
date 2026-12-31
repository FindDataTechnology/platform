// lib/erp-template-switch.js — 仓内故事判据用的 ERP 存量租户行业模板切换口径器。
//
// 边界：ERP 产品本体与行业模板层在 erp.finddatatech.cloud / fd-erp-ledger-mcp /
// fd-erp-vertical-templates；本模块不是账本内核或模板层的替代品，只把蓝图故事
// `us-erp-template-switch` 的两条场景（acc-erp-ts-1 / acc-erp-ts-2）变成可复跑的
// 确定性判据：
//   - switchTenantTemplate(store, tenantId, targetTemplateId, { switchedAt, disposition })：
//     把一个已按行业模板初始化的租户从一套模板成套切到另一套——科目表
//     （chartOfAccounts）、科目映射（accountMapping）、过账规则（postingRules）一次性
//     整体替换为新模板；旧模板专有科目（旧科目表里新模板没有的科目）按「保留余额」
//     （retain_balances）明确处置：科目与切换时余额快照随切换退役（status=retired），
//     不迁移、不删除、不改写历史分录、不再新增过账；历史余额继续由分录重算可查。
//     未知租户 / 未按模板初始化 / 未知目标模板 / 同模板切换 / 缺日期 / 非法日期 /
//     缺处置方式 / 不支持的处置方式 / 历史分录非法（形状或借贷不平）一律 fail-closed，
//     校验全部通过后才写 store（失败不产生半截状态）。
//   - postSwitchEntry(store, tenantId, event)：切换后的过账——按新模板规则生成借贷两行
//     等额复式分录并追加进 tenant.entries；事件发生日早于切换日（occurredAt <
//     templateSwitchedAt）拒绝按新模板入账（EVENT_BEFORE_SWITCH：新模板只影响切换后的
//     过账）；落账科目必须在新模板科目表内（退役的旧模板专有科目不得再被新过账命中）；
//     同分录 id 重复过账 fail-closed（已落账分录 append-only，更正走冲正）。
//   - queryTenantBalances(store, tenantId)：按已入账分录确定性重算科目余额（与
//     query_balance 同口径：余额由分录重算，不设独立余额字段）——切换后回查历史科目
//     余额与切前逐字段一致。
//   - initializeTenantFromTemplate(store, tenantId, templateId, { initializedAt, currency })：
//     本模块自带的存量租户前置构造器（为切换场景准备「已按跨境模板初始化」的租户）；
//     新租户模板初始化的正式故事判据仍以 us-erp-industry-templates 为准。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - web/public/domains.json erp dossier.outcomes 第二条「跨境/餐饮等行业对账模板可直接套用」、
//     boundaries 第三条「行业模板只覆盖跨境/餐饮/仓配」、how_it_works 第三条「余额由分录重算」；
//   - market-catalog.json fd-erp-ledger-mcp：「已落账分录 append-only（更正走冲正）」；
//   - market-annotations.json fd-erp-ledger-mcp：approve_posting_rule「version changes never
//     rewrite past entries」、confirm_proposal「posts balanced double-sided journal entries
//     (DB trigger enforces balance, append-only)」、query_balance「deterministically recomputed
//     from journal_entries」；
//   - lib/erp-three-way-match.js：INDUSTRY_TEMPLATES 与 postBusinessEvent 同一口径
//     （三套模板科目表/映射与 test/fixtures/erp/industry-account-mappings.json 同源）；
//   - 内核通用科目最小集 v1 取自 fd-erp-ledger-mcp@34e8e40 migrations/0002_universal_accounts.sql
//     （12 科目；行业科目只经映射呈现，不注入内核）；
//   - 带日期的切换回执由本口径器生成并如实标注为非线上实测回执（fixture source 注明）；
//     仓内无线上存量租户模板切换实测回执，故事 status 保持 draft。

import { createHash } from "node:crypto";
import { ACTIONS, INDUSTRY_TEMPLATES, postBusinessEvent } from "./erp-three-way-match.js";
import { computeBalances } from "./erp-demo-tenant-replay.js";

const MICRO = 1_000_000n;
const TENANT_SLUG_PATTERN = /^[a-z0-9_]+$/;
const TENANT_MAX_LEN = 32;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 内核通用科目最小集版本（fd-erp-ledger-mcp migrations/0002_universal_accounts.sql）。 */
export const UNIVERSAL_PRESET_VERSION = "v1";

/** 内核通用科目最小集 v1（12 科目）——行业科目只经映射指向这些科目，不注入内核。 */
export const UNIVERSAL_ACCOUNTS = Object.freeze([
  Object.freeze({ code: "1000", name: "库存现金及银行存款", account_type: "asset" }),
  Object.freeze({ code: "1100", name: "应收账款", account_type: "asset" }),
  Object.freeze({ code: "1200", name: "存货", account_type: "asset" }),
  Object.freeze({ code: "1300", name: "在途结算款", account_type: "asset" }),
  Object.freeze({ code: "2000", name: "应付账款", account_type: "liability" }),
  Object.freeze({ code: "2100", name: "预收及暂收款", account_type: "liability" }),
  Object.freeze({ code: "3000", name: "业主投入资本", account_type: "equity" }),
  Object.freeze({ code: "3100", name: "留存收益", account_type: "equity" }),
  Object.freeze({ code: "4000", name: "营业收入", account_type: "revenue" }),
  Object.freeze({ code: "5000", name: "营业成本", account_type: "expense" }),
  Object.freeze({ code: "5100", name: "平台及支付费用", account_type: "expense" }),
  Object.freeze({ code: "5200", name: "其他经营费用", account_type: "expense" }),
]);

const UNIVERSAL_BY_CODE = new Map(UNIVERSAL_ACCOUNTS.map((a) => [a.code, a]));

/** 旧模板专有科目的处置方式（二选一取「保留余额」）。 */
export const RETIRED_ACCOUNT_DISPOSITION = "retain_balances";
export const DISPOSITION_LABEL = "保留余额";
export const DISPOSITION_NOTE =
  "旧模板专有科目按「保留余额」处置：科目与切换时余额快照随切换退役（status=retired），不迁移、不改写历史分录、不再新增过账；历史余额继续由分录重算可查，新过账只落新模板科目。";

export class ErpTemplateSwitchError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpTemplateSwitchError";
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

function digestOf(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Exact decimal string → micro units (BigInt); rejects malformed amounts rather than guessing. */
function parseAmount(raw, what) {
  const s = String(raw ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new ErpTemplateSwitchError("INVALID_AMOUNT", `${what} 不是合法金额：${JSON.stringify(raw)}`);
  const frac = (m[3] ?? "").padEnd(6, "0");
  const value = BigInt(m[2]) * MICRO + BigInt(frac);
  return m[1] === "-" ? -value : value;
}

export function formatAmount(micro) {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const whole = abs / MICRO;
  const frac = String(abs % MICRO).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function assertStore(store) {
  if (!isPlainObject(store) || !isPlainObject(store.tenants)) {
    throw new ErpTemplateSwitchError("INVALID_STORE", "账本 store 缺失或形状非法（需 { tenants: {} }）");
  }
}

function requireTenant(store, tenantId) {
  assertStore(store);
  const slug = typeof tenantId === "string" ? tenantId.trim() : "";
  if (!isValidTenantSlug(slug)) {
    throw new ErpTemplateSwitchError(
      "INVALID_TENANT",
      `租户标识不合法：${JSON.stringify(tenantId)}（须为小写 slug，≤${TENANT_MAX_LEN} 字符）`,
    );
  }
  if (!Object.hasOwn(store.tenants, slug)) {
    throw new ErpTemplateSwitchError("UNKNOWN_TENANT", `租户 ${JSON.stringify(tenantId)} 不存在`);
  }
  const tenant = store.tenants[slug];
  if (!isPlainObject(tenant)) {
    throw new ErpTemplateSwitchError("INVALID_TENANT", `租户 ${slug} 账本不是对象`);
  }
  return { slug, tenant };
}

function safeBalances(entries, slug) {
  if (!Array.isArray(entries)) {
    throw new ErpTemplateSwitchError("INVALID_LEDGER", `租户 ${slug}.entries 必须是数组`);
  }
  try {
    return computeBalances(entries, { what: `租户 ${slug} entries` });
  } catch (err) {
    throw new ErpTemplateSwitchError(
      err?.code ?? "INVALID_HISTORY",
      `租户 ${slug} 历史分录非法，拒绝执行：${err?.message ?? err}`,
    );
  }
}

/**
 * 把一套行业模板展开成租户科目表 + 科目映射 + 过账规则（全部深拷贝，不暴露模板内部引用）。
 * 模板结构任何一处缺项都 fail-closed（不猜科目、不补默认规则）。
 */
export function buildTemplateChart(templateId, options = {}) {
  const templates = options.templates ?? INDUSTRY_TEMPLATES;
  const template = isPlainObject(templates) ? templates[templateId] : undefined;
  if (!template) {
    throw new ErpTemplateSwitchError(
      "UNKNOWN_TEMPLATE",
      `未知行业模板：${JSON.stringify(templateId)}（可选：${Object.keys(templates ?? INDUSTRY_TEMPLATES).join(" / ")}）`,
    );
  }
  if (!Array.isArray(template.accounts) || template.accounts.length === 0) {
    throw new ErpTemplateSwitchError("TEMPLATE_ACCOUNTS_MISSING", `模板 ${templateId} 缺科目表 accounts[]`);
  }
  const seenCodes = new Set();
  const accounts = template.accounts.map((raw, index) => {
    if (!isPlainObject(raw)) {
      throw new ErpTemplateSwitchError("TEMPLATE_ACCOUNT_INVALID", `模板 ${templateId} accounts[${index}] 不是对象`);
    }
    const code = String(raw.code ?? "").trim();
    if (!code) {
      throw new ErpTemplateSwitchError("TEMPLATE_ACCOUNT_INVALID", `模板 ${templateId} accounts[${index}].code 为空`);
    }
    if (seenCodes.has(code)) {
      throw new ErpTemplateSwitchError("TEMPLATE_ACCOUNT_DUPLICATE", `模板 ${templateId} 科目编码重复：${code}`);
    }
    seenCodes.add(code);
    const nameZh = String(raw.name_zh ?? "").trim();
    if (!nameZh) {
      throw new ErpTemplateSwitchError("TEMPLATE_ACCOUNT_INVALID", `模板 ${templateId} 科目 ${code} 缺中文名 name_zh`);
    }
    const mapsTo = String(raw.maps_to ?? "").trim();
    if (!UNIVERSAL_BY_CODE.has(mapsTo)) {
      throw new ErpTemplateSwitchError(
        "TEMPLATE_MAPPING_UNKNOWN_TARGET",
        `模板 ${templateId} 科目 ${code} 的映射目标 ${JSON.stringify(raw.maps_to)} 不在内核通用科目最小集 ${UNIVERSAL_PRESET_VERSION}`,
        { template: templateId, account: code, maps_to: raw.maps_to ?? null },
      );
    }
    return {
      code,
      name_zh: nameZh,
      name_en: String(raw.name_en ?? "").trim() || null,
      maps_to: mapsTo,
      kind: String(raw.kind ?? "").trim() || null,
    };
  });

  const rawRules = template.postingRules;
  if (!isPlainObject(rawRules)) {
    throw new ErpTemplateSwitchError("TEMPLATE_RULE_MISSING", `模板 ${templateId} 缺过账规则 postingRules`);
  }
  const accountByCode = new Map(accounts.map((a) => [a.code, a]));
  const postingRules = ACTIONS.map((action) => {
    const rule = rawRules[action];
    if (!isPlainObject(rule)) {
      throw new ErpTemplateSwitchError("TEMPLATE_RULE_MISSING", `模板 ${templateId} 缺动作 ${action} 的过账规则`);
    }
    const debit = String(rule.debit ?? "").trim();
    const credit = String(rule.credit ?? "").trim();
    for (const [side, code] of [["debit", debit], ["credit", credit]]) {
      if (!accountByCode.has(code)) {
        throw new ErpTemplateSwitchError(
          "TEMPLATE_RULE_UNKNOWN_ACCOUNT",
          `模板 ${templateId} 动作 ${action} 的 ${side} 科目 ${JSON.stringify(code)} 不在本模板科目表内`,
          { template: templateId, action, side, code: code || null },
        );
      }
    }
    return {
      action,
      debit,
      credit,
      debit_maps_to: accountByCode.get(debit).maps_to,
      credit_maps_to: accountByCode.get(credit).maps_to,
      memo: String(rule.memo ?? "").trim() || null,
    };
  });

  const mapping = accounts.map((a) => {
    const universal = UNIVERSAL_BY_CODE.get(a.maps_to);
    return {
      code: a.code,
      name_zh: a.name_zh,
      maps_to: a.maps_to,
      universal_name: universal.name,
      universal_type: universal.account_type,
    };
  });

  const chartCore = {
    template: template.id ?? templateId,
    template_label: template.label ?? null,
    template_version: template.version ?? null,
    accounts,
    mapping,
    posting_rules: postingRules,
  };
  return { ...chartCore, digest: digestOf(chartCore) };
}

/**
 * 用一个行业模板初始化一个「新租户」：科目表与映射按模板生成，过账规则按模板落定，
 * 产出带日期的初始化回执；返回 { tenant, receipt }。供切换场景准备前置租户状态。
 */
export function initializeTenantFromTemplate(store, tenantId, templateId, options = {}) {
  assertStore(store);
  const slug = typeof tenantId === "string" ? tenantId.trim() : "";
  if (!isValidTenantSlug(slug)) {
    throw new ErpTemplateSwitchError(
      "INVALID_TENANT",
      `租户标识不合法：${JSON.stringify(tenantId)}（须为小写 slug，≤${TENANT_MAX_LEN} 字符）`,
    );
  }
  const templates = options.templates ?? INDUSTRY_TEMPLATES;
  if (!isPlainObject(templates) || !templates[templateId]) {
    throw new ErpTemplateSwitchError(
      "UNKNOWN_TEMPLATE",
      `未知行业模板：${JSON.stringify(templateId)}（可选：${Object.keys(templates ?? INDUSTRY_TEMPLATES).join(" / ")}）`,
    );
  }
  const initializedAtRaw = options.initializedAt;
  if (initializedAtRaw === undefined || initializedAtRaw === null || String(initializedAtRaw).trim() === "") {
    throw new ErpTemplateSwitchError("INITIALIZED_AT_REQUIRED", "初始化回执必须带日期：options.initializedAt（YYYY-MM-DD）");
  }
  const initializedAt = String(initializedAtRaw).trim();
  if (!isValidIsoDate(initializedAt)) {
    throw new ErpTemplateSwitchError(
      "INVALID_DATE",
      `初始化日期非法：${JSON.stringify(initializedAtRaw)}（应为 YYYY-MM-DD 的真实日期）`,
    );
  }
  const currency = String(options.currency ?? "CNY").trim() || "CNY";
  if (!CURRENCY_PATTERN.test(currency)) {
    throw new ErpTemplateSwitchError("INVALID_CURRENCY", `币种非法：${JSON.stringify(options.currency)}（应三位大写代码，如 CNY）`);
  }
  if (Object.hasOwn(store.tenants, slug)) {
    throw new ErpTemplateSwitchError(
      "TENANT_EXISTS",
      `租户 ${slug} 已存在：行业模板初始化只对新租户执行（存量租户换模板走 switchTenantTemplate）`,
      { tenant: slug },
    );
  }

  const chart = buildTemplateChart(templateId, { templates });

  const tenant = {
    id: slug,
    template: chart.template,
    templateLabel: chart.template_label,
    templateVersion: chart.template_version,
    currency,
    initializedAt,
    status: "template_initialized",
    chartOfAccounts: chart.accounts.map((a) => ({ ...a })),
    accountMapping: chart.mapping.map((m) => ({ ...m })),
    postingRules: Object.fromEntries(
      chart.posting_rules.map((r) => [r.action, { debit: r.debit, credit: r.credit, memo: r.memo }]),
    ),
  };
  const receipt = {
    schema: "erp-industry-template-init-receipt/v1",
    receiptId: `template-init:${slug}:${chart.template}@${chart.template_version}:${initializedAt}`,
    tenant: slug,
    template: chart.template,
    templateLabel: chart.template_label,
    templateVersion: chart.template_version,
    initializedAt,
    dated: true,
    currency,
    accountsCount: chart.accounts.length,
    mappingCount: chart.mapping.length,
    postingRulesCount: chart.posting_rules.length,
    chartDigest: chart.digest,
  };
  receipt.receiptDigest = digestOf(receipt);

  // 原子提交：以上校验全部通过后才把新租户落 store（只新增这一格，不动其他租户）。
  store.tenants[slug] = tenant;

  return {
    schema: "erp-industry-template-init/v1",
    tenant,
    receipt,
    summary: `租户 ${slug} 按行业模板「${chart.template_label}」(${chart.template}@${chart.template_version}) 初始化于 ${initializedAt}：科目表 ${chart.accounts.length} 科目、映射 ${chart.mapping.length} 条全部指向内核通用科目 ${UNIVERSAL_PRESET_VERSION}、过账规则 ${chart.posting_rules.length} 条`,
  };
}

/**
 * 租户行业模板成套切换：科目表 + 科目映射 + 过账规则整体替换为目标模板；
 * 旧模板专有科目按「保留余额」明确处置（退役、不迁移、不改写历史分录）。
 *
 * 必填：options.switchedAt（YYYY-MM-DD 真实日期）、options.disposition（只接受
 * "retain_balances"——「保留余额」；迁移未实现，不静默降级）。
 * 所有校验（含历史分录形状与借贷平衡）通过后才写 store；失败 store 逐字节不变。
 */
export function switchTenantTemplate(store, tenantId, targetTemplateId, options = {}) {
  const { slug, tenant } = requireTenant(store, tenantId);

  const fromId = tenant.template;
  if (!fromId) {
    throw new ErpTemplateSwitchError("NOT_TEMPLATE_INITIALIZED", `租户 ${slug} 未按行业模板初始化（缺 template）`);
  }
  const fromTemplate = INDUSTRY_TEMPLATES[fromId];
  if (!fromTemplate) {
    throw new ErpTemplateSwitchError(
      "UNKNOWN_TEMPLATE",
      `租户 ${slug} 当前模板 ${JSON.stringify(fromId)} 不在行业模板集（${Object.keys(INDUSTRY_TEMPLATES).join(" / ")}）`,
    );
  }
  if (!Array.isArray(tenant.chartOfAccounts) || !isPlainObject(tenant.postingRules)) {
    throw new ErpTemplateSwitchError("NOT_TEMPLATE_INITIALIZED", `租户 ${slug} 未经行业模板初始化（缺科目表/过账规则）`);
  }
  const oldAccounts = tenant.chartOfAccounts.map((raw, index) => {
    const code = String(raw?.code ?? "").trim();
    if (!code) {
      throw new ErpTemplateSwitchError("INVALID_CHART", `租户 ${slug}.chartOfAccounts[${index}] 缺科目编码 code`);
    }
    return { ...raw, code };
  });

  const targetId = typeof targetTemplateId === "string" ? targetTemplateId.trim() : "";
  if (!targetId || !INDUSTRY_TEMPLATES[targetId]) {
    throw new ErpTemplateSwitchError(
      "UNKNOWN_TEMPLATE",
      `未知行业模板：${JSON.stringify(targetTemplateId)}（可选：${Object.keys(INDUSTRY_TEMPLATES).join(" / ")}）`,
    );
  }
  if (targetId === fromId) {
    throw new ErpTemplateSwitchError(
      "SAME_TEMPLATE",
      `租户 ${slug} 当前已是模板 ${fromId}：同模板切换不构成成套变化，拒绝`,
    );
  }

  const switchedAtRaw = options?.switchedAt;
  if (switchedAtRaw === undefined || switchedAtRaw === null || String(switchedAtRaw).trim() === "") {
    throw new ErpTemplateSwitchError("SWITCHED_AT_REQUIRED", "切换回执必须带日期：options.switchedAt（YYYY-MM-DD）");
  }
  const switchedAt = String(switchedAtRaw).trim();
  if (!isValidIsoDate(switchedAt)) {
    throw new ErpTemplateSwitchError("INVALID_DATE", `切换日期非法：${JSON.stringify(switchedAtRaw)}（应为 YYYY-MM-DD 的真实日期）`);
  }

  const disposition = options?.disposition;
  if (disposition === undefined || disposition === null || String(disposition).trim() === "") {
    throw new ErpTemplateSwitchError(
      "DISPOSITION_REQUIRED",
      `切换必须写清旧模板专有科目的处置方式（本口径器支持：${RETIRED_ACCOUNT_DISPOSITION}「${DISPOSITION_LABEL}」）`,
    );
  }
  if (disposition !== RETIRED_ACCOUNT_DISPOSITION) {
    throw new ErpTemplateSwitchError(
      "DISPOSITION_UNSUPPORTED",
      `不支持的处置方式：${JSON.stringify(disposition)}（本口径器二选一取「${DISPOSITION_LABEL}」${RETIRED_ACCOUNT_DISPOSITION}；迁移未实现，不静默降级）`,
    );
  }

  const entries = tenant.entries ?? [];
  const balanceRows = safeBalances(entries, slug);
  const balanceByCode = new Map(balanceRows.map((r) => [r.account_code, r]));

  const chart = buildTemplateChart(targetId);
  const newCodes = new Set(chart.accounts.map((a) => a.code));
  const oldExclusive = oldAccounts.filter((a) => !newCodes.has(a.code));

  const zero = { debit: "0.00", credit: "0.00", balance: "0.00", entries: 0 };
  const retiredNow = oldExclusive.map((a) => {
    const snap = balanceByCode.get(a.code);
    return {
      code: a.code,
      name_zh: a.name_zh ?? null,
      name_en: a.name_en ?? null,
      maps_to: a.maps_to ?? null,
      kind: a.kind ?? null,
      disposition: RETIRED_ACCOUNT_DISPOSITION,
      dispositionLabel: DISPOSITION_LABEL,
      status: "retired",
      retiredAt: switchedAt,
      balanceSnapshotAtSwitch: snap
        ? { debit: snap.debit, credit: snap.credit, balance: snap.balance, entries: snap.entries }
        : { ...zero },
    };
  });

  const receipt = {
    schema: "erp-template-switch-receipt/v1",
    receiptId: `template-switch:${slug}:${fromId}@${fromTemplate.version}->${chart.template}@${chart.template_version}:${switchedAt}`,
    tenant: slug,
    from: { template: fromId, label: fromTemplate.label, version: fromTemplate.version },
    to: { template: chart.template, label: chart.template_label, version: chart.template_version },
    switchedAt,
    dated: true,
    disposition: RETIRED_ACCOUNT_DISPOSITION,
    dispositionLabel: DISPOSITION_LABEL,
    dispositionNote: DISPOSITION_NOTE,
    retiredAccountCodes: retiredNow.map((r) => r.code),
    retiredAccounts: retiredNow.map((r) => ({
      code: r.code,
      name_zh: r.name_zh,
      maps_to: r.maps_to,
      disposition: r.disposition,
      status: r.status,
      balanceSnapshotAtSwitch: r.balanceSnapshotAtSwitch,
    })),
    newAccountsCount: chart.accounts.length,
    newPostingRulesCount: chart.posting_rules.length,
    entriesCountAtSwitch: entries.length,
    chartDigest: chart.digest,
  };
  receipt.receiptDigest = digestOf(receipt);

  const switchRecord = {
    from: receipt.from,
    to: receipt.to,
    switchedAt,
    disposition: RETIRED_ACCOUNT_DISPOSITION,
    retiredAccountCodes: receipt.retiredAccountCodes,
    chartDigest: chart.digest,
    receiptId: receipt.receiptId,
    receiptDigest: receipt.receiptDigest,
  };

  // 原子提交：以上校验全部通过后才替换 store.tenants[slug]；entries 原引用保留、一字不改。
  const priorRetired = Array.isArray(tenant.retiredAccounts) ? tenant.retiredAccounts : [];
  const priorSwitches = Array.isArray(tenant.templateSwitches) ? tenant.templateSwitches : [];
  const nextTenant = {
    ...tenant,
    template: chart.template,
    templateLabel: chart.template_label,
    templateVersion: chart.template_version,
    status: "template_switched",
    templateSwitchedAt: switchedAt,
    chartOfAccounts: chart.accounts.map((a) => ({ ...a })),
    accountMapping: chart.mapping.map((m) => ({ ...m })),
    postingRules: Object.fromEntries(
      chart.posting_rules.map((r) => [r.action, { debit: r.debit, credit: r.credit, memo: r.memo }]),
    ),
    retiredAccounts: [
      ...priorRetired.filter((r) => !newCodes.has(String(r?.code ?? "").trim())),
      ...retiredNow,
    ],
    templateSwitches: [...priorSwitches, switchRecord],
  };
  store.tenants[slug] = nextTenant;

  return {
    schema: "erp-template-switch/v1",
    tenant: nextTenant,
    receipt,
    balancesAtSwitch: balanceRows,
    summary: `租户 ${slug} 行业模板由「${fromTemplate.label}」${fromId}@${fromTemplate.version} 成套切换为「${chart.template_label}」${chart.template}@${chart.template_version}（${switchedAt}）：科目表 ${oldAccounts.length} → ${chart.accounts.length} 科目、过账规则 ${chart.posting_rules.length} 动作整体按新模板替换；旧模板专有科目 ${retiredNow.length} 个按「${DISPOSITION_LABEL}」处置（不迁移、不改写历史分录、不再新增过账）；历史分录 ${entries.length} 笔原样保留`,
  };
}

/**
 * 切换后的过账：按新模板规则落科目（借贷两行等额平衡），分录追加进 tenant.entries。
 *
 * - 未切换过模板的租户 → NOT_TEMPLATE_SWITCHED（新租户首笔过账走初始化故事口径）；
 * - 事件发生日 occurredAt 必填且合法；occurredAt < templateSwitchedAt → EVENT_BEFORE_SWITCH
 *   （新模板只影响切换后的过账，历史日期事件不得按新模板入账）；
 * - 落账科目必须在当前模板科目表内，且不得命中已退役的旧模板专有科目；
 * - 同分录 id 重复过账 → DUPLICATE_ENTRY_ID（append-only，更正走冲正）。
 * 校验全部通过后才追加分录；失败账本不变。
 */
export function postSwitchEntry(store, tenantId, event = {}) {
  const { slug, tenant } = requireTenant(store, tenantId);
  if (!tenant.templateSwitchedAt) {
    throw new ErpTemplateSwitchError(
      "NOT_TEMPLATE_SWITCHED",
      `租户 ${slug} 尚未切换过行业模板：新租户首笔过账走初始化口径，本口径只判切换后的过账`,
    );
  }
  const occurredAtRaw = event?.occurredAt;
  if (occurredAtRaw === undefined || occurredAtRaw === null || String(occurredAtRaw).trim() === "") {
    throw new ErpTemplateSwitchError(
      "OCCURRED_AT_REQUIRED",
      "过账事件必须带发生日期 occurredAt（YYYY-MM-DD），切换后的过账按日期判是否早于切换日",
    );
  }
  const occurredAt = String(occurredAtRaw).trim();
  if (!isValidIsoDate(occurredAt)) {
    throw new ErpTemplateSwitchError(
      "INVALID_DATE",
      `事件发生日期非法：${JSON.stringify(occurredAtRaw)}（应为 YYYY-MM-DD 的真实日期）`,
    );
  }
  if (occurredAt < tenant.templateSwitchedAt) {
    throw new ErpTemplateSwitchError(
      "EVENT_BEFORE_SWITCH",
      `事件发生日 ${occurredAt} 早于模板切换日 ${tenant.templateSwitchedAt}：切换只影响切换后的过账，历史日期事件不得按新模板 ${tenant.template} 入账`,
    );
  }
  const entries = tenant.entries ?? [];
  if (!Array.isArray(entries)) {
    throw new ErpTemplateSwitchError("INVALID_LEDGER", `租户 ${slug}.entries 必须是数组`);
  }
  const activeByCode = new Map((tenant.chartOfAccounts ?? []).map((a) => [a.code, a]));
  const retiredCodes = new Set(retiredAccountCodes(tenant));

  const posted = postBusinessEvent(tenant, event);
  for (const line of posted.lines ?? []) {
    if (retiredCodes.has(line.accountCode)) {
      throw new ErpTemplateSwitchError(
        "POSTING_HITS_RETIRED_ACCOUNT",
        `过账落到了已按「${DISPOSITION_LABEL}」退役的旧模板科目 ${line.accountCode}：新模板只影响切换后的过账`,
      );
    }
    const account = activeByCode.get(line.accountCode);
    if (!account) {
      throw new ErpTemplateSwitchError(
        "POSTING_ACCOUNT_NOT_IN_CHART",
        `过账科目 ${line.accountCode} 不在当前模板 ${tenant.template} 的科目表内`,
      );
    }
    if (line.mapsTo !== account.maps_to) {
      throw new ErpTemplateSwitchError(
        "POSTING_MAPPING_MISMATCH",
        `过账科目 ${line.accountCode} mapsTo=${line.mapsTo} ≠ 模板映射 ${account.maps_to}`,
      );
    }
  }
  if (posted.balanced !== true || posted.debitTotal !== posted.creditTotal) {
    throw new ErpTemplateSwitchError(
      "UNBALANCED_ENTRY",
      `切换后过账借贷不平衡：借 ${posted.debitTotal} / 贷 ${posted.creditTotal}`,
    );
  }
  const entryId = String(posted.entryId ?? "").trim();
  if (!entryId) throw new ErpTemplateSwitchError("INVALID_ENTRY", "过账结果缺分录 id");
  if (entries.some((e) => e?.id === entryId)) {
    throw new ErpTemplateSwitchError(
      "DUPLICATE_ENTRY_ID",
      `分录 id 已存在：${entryId}（同一业务事件不得重复过账；已落账分录 append-only，更正走冲正）`,
    );
  }

  const ledgerEntry = {
    id: entryId,
    date: occurredAt,
    memo: posted.memo,
    ref: posted.ref ?? event?.ref ?? null,
    source: `template-switch:${tenant.template}`,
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
    schema: "erp-template-switched-posting/v1",
    tenant: slug,
    template: tenant.template,
    templateLabel: tenant.templateLabel ?? null,
    action: posted.action,
    entry: ledgerEntry,
    balanced: true,
    summary: `租户 ${slug} 按切换后的模板 ${tenant.template} 过账 ${posted.action} ${posted.debitTotal}（${ledgerEntry.lines.map((l) => `${l.accountCode}/${l.direction}`).join("，")}），分录 ${entryId} 追加；历史分录未动`,
  };
}

/**
 * 按已入账分录确定性重算租户科目余额（query_balance 同口径：余额由分录重算，不设独立余额字段）。
 * 切换后回查：历史（已退役）科目余额继续由历史分录重算得出，与切换前逐字段一致。
 */
export function queryTenantBalances(store, tenantId) {
  const { slug, tenant } = requireTenant(store, tenantId);
  const entries = tenant.entries ?? [];
  const balances = safeBalances(entries, slug);
  let debitTotal = 0n;
  let creditTotal = 0n;
  for (const row of balances) {
    debitTotal += parseAmount(row.debit, `余额 ${row.account_code}.debit`);
    creditTotal += parseAmount(row.credit, `余额 ${row.account_code}.credit`);
  }
  const balanced = debitTotal === creditTotal;
  return {
    schema: "erp-tenant-balance-query/v1",
    tenant: slug,
    template: tenant.template ?? null,
    templateSwitchedAt: tenant.templateSwitchedAt ?? null,
    entryCount: entries.length,
    balances,
    totals: { debit: formatAmount(debitTotal), credit: formatAmount(creditTotal) },
    balanced,
    summary: `租户 ${slug}（模板 ${tenant.template ?? "未选"}）按 ${entries.length} 笔分录重算：${balances.length} 个科目，借合计 ${formatAmount(debitTotal)} / 贷合计 ${formatAmount(creditTotal)}（${balanced ? "借贷自洽" : "借贷不平"}）`,
  };
}

/** 供判据/调用方读取退役科目代码集（旧模板专有科目，按保留余额处置）。 */
export function retiredAccountCodes(tenant) {
  if (!isPlainObject(tenant) || !Array.isArray(tenant.retiredAccounts)) return [];
  return tenant.retiredAccounts.map((a) => a?.code).filter((c) => typeof c === "string" && c);
}