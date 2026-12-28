// lib/erp-demo-tenant-replay.js — 仓内故事判据用的 ERP 演示租户重置与初始化重放口径器。
//
// 边界：ERP 账本内核本体在 erp.finddatatech.cloud / fd-erp-ledger-mcp；本模块不是账本内核
// 替代品，只把蓝图故事 `us-erp-demo-tenant-replay` 的两条场景（acc-erp-rp-1 / acc-erp-rp-2）
// 变成可复跑的确定性判据：
//   - resetAndReplayDemoTenant(store, tenant, { initScript, demoTenants })：
//     只允许对演示租户（缺省 `acme`）执行；先校验租户白名单与初始化脚本（形状/借贷平衡/
//     重复分录 id/币种混合），全部校验通过后才原子提交——把该租户账本清空为初始状态并重放
//     初始化脚本；输出逐科目余额读数（按科目代码排序）与确定性摘要（digest）。
//     非演示租户 fail-closed 抛 `NON_DEMO_TENANT`，store 内任何租户的账本都不被修改。
//   - computeBalances(entries)：按已入账分录确定性重算科目余额（debit/credit/balance/
//     entries），与 query_balance 回执同形状、同排序；不设独立余额字段。
//   - isDemoTenant(tenant, demoTenants)：租户 slug 形状与演示租户白名单判定。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - web/public/domains.json erp：演示租户 acme 2026-11-29 query_balance 实测回执
//     （1300/4000 借 50 / 贷 50 / 余额 0，各 2 笔）、dossier.quickstart 演示租户 prompt；
//   - market-annotations.json fd-erp-ledger-mcp.query_balance：余额由 journal_entries
//     确定性重算，不设独立余额字段；
//   - lib/wire-tool-risk.js：query_balance=read（重置/重放只落演示租户账本，不构成外部写入）。

import { createHash } from "node:crypto";

const MICRO = 1_000_000n;
const TENANT_SLUG_PATTERN = /^[a-z0-9_]+$/;
const TENANT_MAX_LEN = 32;

/** 演示租户白名单（quickstart 的演示租户形态：acme）。 */
export const DEMO_TENANT_SLUGS = Object.freeze(["acme"]);

export class ErpReplayError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpReplayError";
    this.code = code;
    this.detail = detail;
  }
}

/** Exact decimal string → micro units (BigInt); rejects malformed amounts rather than guessing. */
function parseAmount(raw, what) {
  const s = String(raw ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new ErpReplayError("INVALID_AMOUNT", `${what} 不是合法金额：${JSON.stringify(raw)}`);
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

/** 租户 slug 是否为本口径器与内核侧共同接受的形状。 */
function isValidTenantSlug(value) {
  if (typeof value !== "string") return false;
  const slug = value.trim();
  if (!slug) return false;
  return slug.length <= TENANT_MAX_LEN && TENANT_SLUG_PATTERN.test(slug);
}

/** 是否演示租户（重置/重放只作用于演示租户）。空白/非法 slug 一律 false（fail-closed）。 */
export function isDemoTenant(tenant, demoTenants = DEMO_TENANT_SLUGS) {
  const slug = typeof tenant === "string" ? tenant.trim() : "";
  if (!isValidTenantSlug(slug)) return false;
  const list = Array.isArray(demoTenants) ? demoTenants : DEMO_TENANT_SLUGS;
  return list.some((t) => typeof t === "string" && t.trim() === slug);
}

function normalizeEntries(rawEntries, what, { allowEmpty = false } = {}) {
  if (!Array.isArray(rawEntries)) {
    throw new ErpReplayError("INVALID_ENTRIES", `${what} 必须是数组`);
  }
  if (rawEntries.length === 0) {
    if (allowEmpty) return [];
    throw new ErpReplayError("INIT_SCRIPT_EMPTY", `${what} 不能为空（初始化脚本缺分录）`);
  }
  const seenEntryIds = new Set();
  const normalized = rawEntries.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ErpReplayError("INVALID_ENTRY", `${what}[${index}] 不是对象`);
    }
    const id = String(raw.id ?? "").trim();
    if (!id) throw new ErpReplayError("INVALID_ENTRY", `${what}[${index}].id 为空`);
    if (seenEntryIds.has(id)) {
      throw new ErpReplayError("DUPLICATE_ENTRY_ID", `${what} 分录 id 重复：${id}`);
    }
    seenEntryIds.add(id);
    const date = String(raw.date ?? raw.postedAt ?? raw.occurredAt ?? "").trim();
    if (!date) throw new ErpReplayError("INVALID_ENTRY", `分录 ${id} 缺日期`);
    const memo = String(raw.memo ?? raw.summary ?? "").trim();
    if (!memo) throw new ErpReplayError("INVALID_ENTRY", `分录 ${id} 缺摘要`);
    if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
      throw new ErpReplayError("INVALID_ENTRY", `分录 ${id} 缺 lines[]`);
    }
    const lines = raw.lines.map((line, lineIndex) => {
      if (!line || typeof line !== "object" || Array.isArray(line)) {
        throw new ErpReplayError("INVALID_ENTRY", `分录 ${id} lines[${lineIndex}] 不是对象`);
      }
      const accountCode = String(line.accountCode ?? line.account_code ?? "").trim();
      if (!accountCode) {
        throw new ErpReplayError("INVALID_ENTRY", `分录 ${id} lines[${lineIndex}] 缺 accountCode`);
      }
      const direction = String(line.direction ?? "").trim().toLowerCase();
      if (direction !== "debit" && direction !== "credit") {
        throw new ErpReplayError(
          "INVALID_DIRECTION",
          `分录 ${id} 科目 ${accountCode} 借贷方向非法：${JSON.stringify(line.direction)}（应 debit / credit）`,
        );
      }
      const amountMicro = parseAmount(line.amount, `分录 ${id} 科目 ${accountCode} 金额`);
      if (amountMicro <= 0n) {
        throw new ErpReplayError("INVALID_AMOUNT", `分录 ${id} 科目 ${accountCode} 金额必须为正数`);
      }
      const currency = String(line.currency ?? raw.currency ?? "CNY").trim() || "CNY";
      return { accountCode, direction, amountMicro, currency };
    });
    // 行序规范化：借方在前、贷方在后，同方向按科目/币种/金额升序——与输入行序无关。
    lines.sort((a, b) => {
      const dirRank = (d) => (d === "debit" ? 0 : 1);
      if (dirRank(a.direction) !== dirRank(b.direction)) return dirRank(a.direction) - dirRank(b.direction);
      if (a.accountCode !== b.accountCode) return a.accountCode < b.accountCode ? -1 : 1;
      if (a.currency !== b.currency) return a.currency < b.currency ? -1 : 1;
      if (a.amountMicro !== b.amountMicro) return a.amountMicro < b.amountMicro ? -1 : 1;
      return 0;
    });
    // 复式约束：单笔分录借贷必平；混合币种无法在无折算口径下判平，fail-closed。
    const currencies = new Set(lines.map((l) => l.currency));
    if (currencies.size > 1) {
      throw new ErpReplayError(
        "ENTRY_CURRENCY_MIXED",
        `分录 ${id} 混合币种（${[...currencies].sort().join(" / ")}），缺折算口径不能判平`,
      );
    }
    let debitTotal = 0n;
    let creditTotal = 0n;
    for (const line of lines) {
      if (line.direction === "debit") debitTotal += line.amountMicro;
      else creditTotal += line.amountMicro;
    }
    if (debitTotal !== creditTotal) {
      throw new ErpReplayError(
        "UNBALANCED_ENTRY",
        `分录 ${id} 借贷不平衡：借 ${formatAmount(debitTotal)} / 贷 ${formatAmount(creditTotal)}`,
      );
    }
    return {
      id,
      date,
      memo,
      ref: raw.ref ?? null,
      source: raw.source ?? null,
      reversalOf: raw.reversalOf ?? raw.reversal_of ?? null,
      ledgerLines: lines,
    };
  });
  // 规范化排序：按日期、分录 id 升序——与输入顺序无关，保证重放可重复。
  normalized.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return normalized;
}

function toPublicEntry(entry) {
  return {
    id: entry.id,
    date: entry.date,
    memo: entry.memo,
    ref: entry.ref,
    source: entry.source,
    reversalOf: entry.reversalOf,
    lines: entry.ledgerLines.map((line) => ({
      accountCode: line.accountCode,
      direction: line.direction,
      amount: formatAmount(line.amountMicro),
      currency: line.currency,
    })),
  };
}

function normalizeInitScript(initScript, tenant) {
  if (!initScript || typeof initScript !== "object" || Array.isArray(initScript)) {
    throw new ErpReplayError("INVALID_INIT_SCRIPT", "初始化脚本缺失或形状非法");
  }
  const scriptId = String(initScript.id ?? "").trim();
  if (!scriptId) throw new ErpReplayError("INVALID_INIT_SCRIPT", "初始化脚本缺 id");
  const scriptTenant = String(initScript.tenant ?? "").trim();
  if (scriptTenant !== tenant) {
    throw new ErpReplayError(
      "INIT_SCRIPT_TENANT_MISMATCH",
      `初始化脚本租户 ${scriptTenant || "(空)"} 与重置目标租户 ${tenant} 不一致`,
      { scriptTenant, tenant },
    );
  }
  const normalized = normalizeEntries(initScript.entries, "初始化脚本 entries");
  return {
    id: scriptId,
    tenant,
    normalized,
    entries: normalized.map(toPublicEntry),
  };
}

function assertStore(store) {
  if (!store || typeof store !== "object" || Array.isArray(store)) {
    throw new ErpReplayError("INVALID_STORE", "账本 store 缺失或形状非法");
  }
  if (!store.tenants || typeof store.tenants !== "object" || Array.isArray(store.tenants)) {
    throw new ErpReplayError("INVALID_STORE", "store.tenants 必须是对象（租户 slug → 账本）");
  }
}

function balanceRowsFromNormalized(normalized) {
  const byAccount = new Map();
  for (const entry of normalized) {
    for (const line of entry.ledgerLines) {
      let acc = byAccount.get(line.accountCode);
      if (!acc) {
        acc = { debit: 0n, credit: 0n, entryIds: new Set() };
        byAccount.set(line.accountCode, acc);
      }
      if (line.direction === "debit") acc.debit += line.amountMicro;
      else acc.credit += line.amountMicro;
      acc.entryIds.add(entry.id);
    }
  }
  return [...byAccount.keys()].sort().map((code) => {
    const acc = byAccount.get(code);
    return {
      account_code: code,
      debit: formatAmount(acc.debit),
      credit: formatAmount(acc.credit),
      balance: formatAmount(acc.debit - acc.credit),
      entries: acc.entryIds.size,
    };
  });
}

/**
 * 按已入账分录确定性重算科目余额（与 query_balance 回执同形状；按 account_code 升序）。
 * 不设独立余额字段；分录形状非法/不平衡/重复 id fail-closed。
 */
export function computeBalances(entries, options = {}) {
  const normalized = normalizeEntries(entries, options.what ?? "账本 entries", { allowEmpty: true });
  return balanceRowsFromNormalized(normalized);
}

function digestOf(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * 把演示租户重置为空账本并重放初始化脚本，结果每次一致。
 *
 * - 只作用于演示租户（`demoTenants`，缺省 `["acme"]`）；非演示租户抛 `NON_DEMO_TENANT`，
 *   store 内所有租户（包括真实租户与演示租户自身）保持逐字节不变；
 * - 校验（store / 租户白名单 / 初始化脚本）全部在修改 store 之前完成，失败不产生半截状态；
 * - 重置会丢弃演示租户现有全部流水，再按初始化脚本（规范化排序后）落账；
 * - 返回逐科目余额读数 `balances`（query_balance 形状）与确定性 `digest`，重放两次逐项一致。
 */
export function resetAndReplayDemoTenant(store, tenant, options = {}) {
  assertStore(store);
  const slug = typeof tenant === "string" ? tenant.trim() : "";
  if (!slug) throw new ErpReplayError("INVALID_TENANT", "租户标识必填");
  const demoTenants = options.demoTenants ?? DEMO_TENANT_SLUGS;
  if (!isDemoTenant(slug, demoTenants)) {
    throw new ErpReplayError(
      "NON_DEMO_TENANT",
      `重置只作用于演示租户：${slug} 不是演示租户`,
      { tenant: slug, demo_tenants: Array.isArray(demoTenants) ? [...demoTenants] : [...DEMO_TENANT_SLUGS] },
    );
  }
  const script = normalizeInitScript(options.initScript, slug);
  const existing = store.tenants[slug];
  if (existing !== undefined && (existing === null || typeof existing !== "object" || Array.isArray(existing))) {
    throw new ErpReplayError("INVALID_LEDGER", `tenants[${slug}] 必须是账本对象`);
  }
  const previousEntries = existing?.entries;
  if (previousEntries !== undefined && !Array.isArray(previousEntries)) {
    throw new ErpReplayError("INVALID_LEDGER", `tenants[${slug}].entries 必须是数组`);
  }
  const discardedEntries = Array.isArray(previousEntries) ? previousEntries.length : 0;

  const balanceRows = balanceRowsFromNormalized(script.normalized);
  const cloneEntries = (entries) =>
    entries.map((entry) => ({ ...entry, lines: entry.lines.map((line) => ({ ...line })) }));
  const appliedEntries = cloneEntries(script.entries);
  const balances = { tenant: slug, balances: balanceRows };
  const digest = digestOf({
    tenant: slug,
    scriptId: script.id,
    entries: appliedEntries,
    balances: balanceRows,
  });

  // 原子提交：以上校验全部通过后才替换该租户账本，且只动演示租户这一格。
  const nextLedger = existing && typeof existing === "object"
    ? { ...existing, entries: cloneEntries(appliedEntries) }
    : { entries: cloneEntries(appliedEntries) };
  store.tenants[slug] = nextLedger;

  return {
    schema: "erp-demo-tenant-replay/v1",
    tenant: slug,
    scriptId: script.id,
    resetToEmpty: true,
    discardedEntries,
    entriesApplied: appliedEntries.length,
    entries: cloneEntries(appliedEntries),
    balances,
    digest,
    summary: `演示租户 ${slug} 重置并重放 ${script.id}：丢弃 ${discardedEntries} 笔流水，重放 ${appliedEntries.length} 笔分录，${balanceRows.length} 个科目余额已回初始值`,
  };
}