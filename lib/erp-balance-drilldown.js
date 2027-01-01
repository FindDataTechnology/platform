// lib/erp-balance-drilldown.js — 仓内故事判据用的 ERP 科目余额下钻与分录重算口径器。
//
// 边界：ERP 账本内核本体在 erp.finddatatech.cloud / fd-erp-ledger-mcp；本模块不是账本内核
// 替代品，只把蓝图故事 `us-erp-balance-drilldown` 的两条场景（acc-erp-10 / acc-erp-11）
// 变成可复跑的确定性判据：
//   - drilldownAccountEntries(ledger, accountCode, options)：从科目余额下钻到逐笔分录
//     （日期/摘要/借贷/金额），返回逐笔清单与借贷金额求和；笔数按分录去重计数；分页带
//     rowsReturned 戳；同科目多币种不指定 currency 时 fail-closed，不混币相加。
//   - recomputeBalance(ledger, accountCode, snapshotRow)：以分录重算为准（authoritative=
//     "entries"），逐字段（debit/credit/balance/entries）报快照差异；返回的 balance 永远
//     是重算值，快照原值只留在 snapshot 字段——不以快照余额冒充。
//   - recomputeSnapshot(ledger, snapshotPayload)：对 query_balance 形状的整张余额快照
//     重算，balances 为分录重算的权威读数，逐科目报差异。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - market-annotations.json fd-erp-ledger-mcp.query_entries：分页读取已入账分录
//     （posted journal lines），带 rows_returned 戳；
//   - market-annotations.json fd-erp-ledger-mcp.query_balance：余额由 journal_entries
//     确定性重算，不设独立余额字段；query_object_balance 的重算校验只验读、不是读路径；
//   - web/public/domains.json erp dossier.how_it_works 第三条「余额由分录重算」；
//   - lib/wire-tool-risk.js：query_entries=read / query_balance=read（下钻只读）。

const MICRO = 1_000_000n;

export class ErpDrilldownError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpDrilldownError";
    this.code = code;
    this.detail = detail;
  }
}

/** Exact decimal string → micro units (BigInt); rejects malformed amounts rather than guessing. */
function parseAmount(raw, what) {
  const s = String(raw ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new ErpDrilldownError("INVALID_AMOUNT", `${what} 不是合法金额：${JSON.stringify(raw)}`);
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

function normalizeEntries(ledger) {
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) {
    throw new ErpDrilldownError("INVALID_LEDGER", "账本数据缺失或形状非法");
  }
  if (!Array.isArray(ledger.entries)) {
    throw new ErpDrilldownError("INVALID_LEDGER", "ledger.entries 必须是数组");
  }
  const tenant = ledger.tenant ?? ledger.id ?? null;
  const seenEntryIds = new Set();
  const entries = ledger.entries.map((raw, index) => {
    if (!raw || typeof raw !== "object") {
      throw new ErpDrilldownError("INVALID_ENTRY", `entries[${index}] 不是对象`);
    }
    const id = String(raw.id ?? "").trim();
    if (!id) throw new ErpDrilldownError("INVALID_ENTRY", `entries[${index}].id 为空`);
    if (seenEntryIds.has(id)) {
      throw new ErpDrilldownError("DUPLICATE_ENTRY_ID", `分录 id 重复：${id}`);
    }
    seenEntryIds.add(id);
    const date = String(raw.date ?? raw.postedAt ?? raw.occurredAt ?? "").trim();
    if (!date) throw new ErpDrilldownError("INVALID_ENTRY", `分录 ${id} 缺日期`);
    const memo = String(raw.memo ?? raw.summary ?? "").trim();
    if (!memo) throw new ErpDrilldownError("INVALID_ENTRY", `分录 ${id} 缺摘要`);
    if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
      throw new ErpDrilldownError("INVALID_ENTRY", `分录 ${id} 缺 lines[]`);
    }
    const lines = raw.lines.map((line, lineIndex) => {
      if (!line || typeof line !== "object") {
        throw new ErpDrilldownError("INVALID_ENTRY", `分录 ${id} lines[${lineIndex}] 不是对象`);
      }
      const accountCode = String(line.accountCode ?? line.account_code ?? "").trim();
      if (!accountCode) {
        throw new ErpDrilldownError("INVALID_ENTRY", `分录 ${id} lines[${lineIndex}] 缺 accountCode`);
      }
      const direction = String(line.direction ?? "").trim().toLowerCase();
      if (direction !== "debit" && direction !== "credit") {
        throw new ErpDrilldownError(
          "INVALID_DIRECTION",
          `分录 ${id} 科目 ${accountCode} 借贷方向非法：${JSON.stringify(line.direction)}（应 debit / credit）`,
        );
      }
      const amountMicro = parseAmount(line.amount, `分录 ${id} 科目 ${accountCode} 金额`);
      if (amountMicro <= 0n) {
        throw new ErpDrilldownError("INVALID_AMOUNT", `分录 ${id} 科目 ${accountCode} 金额必须为正数`);
      }
      const currency = String(line.currency ?? raw.currency ?? ledger.currency ?? "CNY").trim() || "CNY";
      return { accountCode, direction, amountMicro, currency };
    });
    // 复式约束：单笔分录借贷必平；混合币种无法在无折算口径下判平，fail-closed。
    const entryCurrencies = new Set(lines.map((l) => l.currency));
    if (entryCurrencies.size > 1) {
      throw new ErpDrilldownError(
        "ENTRY_CURRENCY_MIXED",
        `分录 ${id} 混合币种（${[...entryCurrencies].sort().join(" / ")}），缺折算口径不能判平`,
      );
    }
    let debitTotal = 0n;
    let creditTotal = 0n;
    for (const line of lines) {
      if (line.direction === "debit") debitTotal += line.amountMicro;
      else creditTotal += line.amountMicro;
    }
    if (debitTotal !== creditTotal) {
      throw new ErpDrilldownError(
        "UNBALANCED_ENTRY",
        `分录 ${id} 借贷不平衡：借 ${formatAmount(debitTotal)} / 贷 ${formatAmount(creditTotal)}`,
      );
    }
    return {
      id,
      date,
      memo,
      ref: raw.ref ?? null,
      source: raw.source ?? raw.provenance ?? null,
      reversalOf: raw.reversalOf ?? raw.reversal_of ?? null,
      lines,
    };
  });
  return { tenant, ledgerCurrency: ledger.currency ?? null, entries };
}

function scanAccount(normalized, rawLedger, accountCode, options = {}) {
  const code = String(accountCode ?? "").trim();
  if (!code) throw new ErpDrilldownError("INVALID_ACCOUNT", "accountCode 必填");
  const matched = [];
  for (const entry of normalized.entries) {
    entry.lines.forEach((line, lineIndex) => {
      if (line.accountCode === code) matched.push({ entry, line, lineIndex });
    });
  }
  const currencies = [...new Set(matched.map((m) => m.line.currency))].sort();
  let currency = options.currency != null && String(options.currency).trim()
    ? String(options.currency).trim()
    : null;
  if (currency) {
    if (currencies.length > 0 && !currencies.includes(currency)) {
      throw new ErpDrilldownError(
        "CURRENCY_NOT_FOUND",
        `科目 ${code} 没有币种 ${currency} 的分录（有：${currencies.join(" / ") || "无"}）`,
        { currencies },
      );
    }
  } else if (currencies.length > 1) {
    throw new ErpDrilldownError(
      "CURRENCY_AMBIGUOUS",
      `科目 ${code} 有多个币种（${currencies.join(" / ")}），需指定 currency 才能下钻`,
      { currencies },
    );
  } else {
    currency = currencies[0] ?? (String(rawLedger?.currency ?? "").trim() || "CNY");
  }

  const scoped = matched.filter((m) => m.line.currency === currency);
  scoped.sort((a, b) => {
    if (a.entry.date !== b.entry.date) return a.entry.date < b.entry.date ? -1 : 1;
    if (a.entry.id !== b.entry.id) return a.entry.id < b.entry.id ? -1 : 1;
    return a.lineIndex - b.lineIndex;
  });

  const rows = scoped.map(({ entry, line }) => ({
    entryId: entry.id,
    date: entry.date,
    memo: entry.memo,
    accountCode: code,
    direction: line.direction,
    debit: line.direction === "debit" ? formatAmount(line.amountMicro) : "0.00",
    credit: line.direction === "credit" ? formatAmount(line.amountMicro) : "0.00",
    amount: formatAmount(line.amountMicro),
    currency: line.currency,
    ref: entry.ref ?? null,
    source: entry.source ?? null,
    reversalOf: entry.reversalOf ?? null,
  }));

  let debitTotal = 0n;
  let creditTotal = 0n;
  for (const { line } of scoped) {
    if (line.direction === "debit") debitTotal += line.amountMicro;
    else creditTotal += line.amountMicro;
  }
  const entryCount = new Set(scoped.map(({ entry }) => entry.id)).size;
  return {
    tenant: normalized.tenant,
    accountCode: code,
    currency,
    rows,
    totals: {
      debit: formatAmount(debitTotal),
      credit: formatAmount(creditTotal),
      balance: formatAmount(debitTotal - creditTotal),
      entries: entryCount,
    },
    _micro: { debitTotal, creditTotal, entryCount },
  };
}

/**
 * 从科目余额下钻到逐笔分录（日期/摘要/借贷/金额）。
 * 逐笔借贷金额求和即该科目余额；分页结果带 rowsReturned / totalRows / hasMore 戳。
 */
export function drilldownAccountEntries(ledger, accountCode, options = {}) {
  const normalized = normalizeEntries(ledger);
  const scanned = scanAccount(normalized, ledger, accountCode, options);
  const page = options.page == null ? 1 : Number(options.page);
  const pageSize = options.pageSize == null ? 50 : Number(options.pageSize);
  if (!Number.isInteger(page) || page < 1) {
    throw new ErpDrilldownError("INVALID_PAGINATION", `page 必须是 >=1 的整数：${JSON.stringify(options.page)}`);
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new ErpDrilldownError("INVALID_PAGINATION", `pageSize 必须是 >=1 的整数：${JSON.stringify(options.pageSize)}`);
  }
  const start = (page - 1) * pageSize;
  const rows = scanned.rows.slice(start, start + pageSize);
  const { debit, credit, balance, entries } = scanned.totals;
  return {
    schema: "erp-balance-drilldown/v1",
    tenant: scanned.tenant,
    accountCode: scanned.accountCode,
    currency: scanned.currency,
    rows,
    count: rows.length,
    rowsReturned: rows.length,
    totalRows: scanned.rows.length,
    page,
    pageSize,
    hasMore: start + rows.length < scanned.rows.length,
    totals: { debit, credit, balance, entries },
    summary: `科目 ${scanned.accountCode}：${entries} 笔分录，借 ${debit} / 贷 ${credit} / 余额 ${balance}（${entries} 笔）`,
  };
}

function normalizeSnapshotRow(snapshotRow, accountCode, what) {
  if (!snapshotRow || typeof snapshotRow !== "object") {
    throw new ErpDrilldownError("INVALID_SNAPSHOT", `${what} 缺失`);
  }
  const rowCode = String(snapshotRow.account_code ?? snapshotRow.accountCode ?? "").trim();
  if (!rowCode) throw new ErpDrilldownError("INVALID_SNAPSHOT", `${what}.account_code 为空`);
  if (String(accountCode).trim() !== rowCode) {
    throw new ErpDrilldownError(
      "SNAPSHOT_ACCOUNT_MISMATCH",
      `快照科目 ${rowCode} 与被重算科目 ${accountCode} 不一致`,
    );
  }
  const debitMicro = parseAmount(snapshotRow.debit, `${what}.debit`);
  const creditMicro = parseAmount(snapshotRow.credit, `${what}.credit`);
  const balanceMicro = parseAmount(snapshotRow.balance, `${what}.balance`);
  const entries = Number(snapshotRow.entries);
  if (!Number.isInteger(entries) || entries < 0) {
    throw new ErpDrilldownError("INVALID_SNAPSHOT", `${what}.entries 必须是非负整数：${JSON.stringify(snapshotRow.entries)}`);
  }
  return {
    code: rowCode,
    debitMicro,
    creditMicro,
    balanceMicro,
    entries,
    normalized: {
      debit: formatAmount(debitMicro),
      credit: formatAmount(creditMicro),
      balance: formatAmount(balanceMicro),
      entries,
    },
  };
}

/**
 * 以分录重算为准核对余额快照：报差异但不让快照冒充余额。
 * 返回的 balance 永远是分录重算值；快照原值只放在 snapshot 字段。
 */
export function recomputeBalance(ledger, accountCode, snapshotRow) {
  const normalized = normalizeEntries(ledger);
  const snapshot = normalizeSnapshotRow(snapshotRow, accountCode, "snapshotRow");
  const options = {};
  if (snapshotRow?.currency != null && String(snapshotRow.currency).trim()) {
    options.currency = String(snapshotRow.currency).trim();
  }
  const scanned = scanAccount(normalized, ledger, accountCode, options);
  const { debitTotal, creditTotal, entryCount } = scanned._micro;
  const recomputed = {
    debit: formatAmount(debitTotal),
    credit: formatAmount(creditTotal),
    balance: formatAmount(debitTotal - creditTotal),
    entries: entryCount,
  };

  const differences = [];
  if (snapshot.debitMicro !== debitTotal) {
    differences.push({
      field: "debit",
      snapshot: snapshot.normalized.debit,
      recomputed: recomputed.debit,
      delta: formatAmount(debitTotal - snapshot.debitMicro),
    });
  }
  if (snapshot.creditMicro !== creditTotal) {
    differences.push({
      field: "credit",
      snapshot: snapshot.normalized.credit,
      recomputed: recomputed.credit,
      delta: formatAmount(creditTotal - snapshot.creditMicro),
    });
  }
  const recomputedBalanceMicro = debitTotal - creditTotal;
  if (snapshot.balanceMicro !== recomputedBalanceMicro) {
    differences.push({
      field: "balance",
      snapshot: snapshot.normalized.balance,
      recomputed: recomputed.balance,
      delta: formatAmount(recomputedBalanceMicro - snapshot.balanceMicro),
    });
  }
  if (snapshot.entries !== entryCount) {
    differences.push({
      field: "entries",
      snapshot: snapshot.entries,
      recomputed: entryCount,
      delta: entryCount - snapshot.entries,
    });
  }
  const consistent = differences.length === 0;
  return {
    schema: "erp-balance-recompute/v1",
    tenant: scanned.tenant,
    accountCode: scanned.accountCode,
    currency: scanned.currency,
    authoritative: "entries",
    balance: recomputed,
    snapshot: snapshot.normalized,
    consistent,
    differences,
    verdict: consistent ? "一致" : "不一致",
    summary: consistent
      ? `科目 ${scanned.accountCode} 快照与分录重算一致：借 ${recomputed.debit} / 贷 ${recomputed.credit} / 余额 ${recomputed.balance}（${recomputed.entries} 笔）`
      : `科目 ${scanned.accountCode} 快照与分录重算不一致（差异 ${differences.length} 项）：以分录重算为准，借 ${recomputed.debit} / 贷 ${recomputed.credit} / 余额 ${recomputed.balance}（${recomputed.entries} 笔）`,
  };
}

/**
 * 对 query_balance 形状的整张余额快照重算：balances 为按分录重算的权威读数，
 * 快照与重算的每个字段差异逐条列出。
 */
export function recomputeSnapshot(ledger, snapshotPayload) {
  if (!snapshotPayload || typeof snapshotPayload !== "object" || !Array.isArray(snapshotPayload.balances)) {
    throw new ErpDrilldownError("INVALID_SNAPSHOT", "余额快照必须含 balances[]");
  }
  const normalized = normalizeEntries(ledger);
  const snapshotTenant = snapshotPayload.tenant ?? null;
  if (snapshotTenant != null && normalized.tenant != null && String(snapshotTenant) !== String(normalized.tenant)) {
    throw new ErpDrilldownError(
      "TENANT_MISMATCH",
      `快照租户 ${snapshotTenant} 与账本租户 ${normalized.tenant} 不一致（跨租户查询拒绝）`,
    );
  }
  const snapshotByCode = new Map();
  for (const row of snapshotPayload.balances) {
    const code = String(row?.account_code ?? row?.accountCode ?? "").trim();
    if (!code) throw new ErpDrilldownError("INVALID_SNAPSHOT", "balances[] 存在空 account_code");
    if (snapshotByCode.has(code)) {
      throw new ErpDrilldownError("DUPLICATE_SNAPSHOT_ACCOUNT", `余额快照科目重复：${code}`);
    }
    snapshotByCode.set(code, row);
  }
  const entryAccounts = new Set();
  for (const entry of normalized.entries) {
    for (const line of entry.lines) entryAccounts.add(line.accountCode);
  }
  const codes = [...new Set([...snapshotByCode.keys(), ...entryAccounts])].sort();
  const balances = [];
  const differences = [];
  for (const code of codes) {
    const snapRow = snapshotByCode.get(code);
    if (snapRow) {
      const result = recomputeBalance(ledger, code, snapRow);
      balances.push({ account_code: code, currency: result.currency, ...result.balance });
      for (const diff of result.differences) differences.push({ account_code: code, ...diff });
    } else {
      const scanned = scanAccount(normalized, ledger, code, {});
      const recomputed = { account_code: code, currency: scanned.currency, ...scanned.totals };
      balances.push(recomputed);
      differences.push({
        account_code: code,
        field: "row",
        snapshot: null,
        recomputed: scanned.totals,
        delta: null,
        message: `快照缺科目 ${code}，分录重算存在 ${scanned.totals.entries} 笔`,
      });
    }
  }
  const consistent = differences.length === 0;
  return {
    schema: "erp-balance-snapshot-recompute/v1",
    tenant: normalized.tenant,
    authoritative: "entries",
    balances,
    consistent,
    differences,
    verdict: consistent ? "一致" : "不一致",
    summary: consistent
      ? `整张余额快照与分录重算一致：${balances.length} 个科目`
      : `整张余额快照与分录重算不一致（差异 ${differences.length} 项）：以分录重算为准`,
  };
}