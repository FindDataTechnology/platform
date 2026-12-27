import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ErpDrilldownError,
  drilldownAccountEntries,
  formatAmount,
  recomputeBalance,
  recomputeSnapshot,
} from "../lib/erp-balance-drilldown.js";

const fixture = () =>
  JSON.parse(readFileSync(new URL("./fixtures/erp/acme-balance-drilldown.json", import.meta.url), "utf8"));

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpDrilldownError && err.code === code);
};

test("acc-erp-10 1300 余额下钻：逐笔分录（日期/摘要/借贷/金额）与余额求和一致", () => {
  const ledger = fixture();
  const result = drilldownAccountEntries(ledger, "1300");

  assert.equal(result.schema, "erp-balance-drilldown/v1");
  assert.equal(result.tenant, "acme");
  assert.equal(result.accountCode, "1300");
  assert.equal(result.currency, "CNY");
  assert.equal(result.rowsReturned, 2);
  assert.equal(result.totalRows, 2);
  assert.equal(result.hasMore, false);
  assert.equal(result.count, 2);

  assert.deepEqual(
    result.rows.map((r) => ({
      entryId: r.entryId,
      date: r.date,
      memo: r.memo,
      direction: r.direction,
      debit: r.debit,
      credit: r.credit,
      amount: r.amount,
      reversalOf: r.reversalOf,
    })),
    [
      {
        entryId: "ACME-JE-0001",
        date: "2026-11-29",
        memo: "确认平台在途回款：平台在途回款 / 平台销售收入",
        direction: "debit",
        debit: "50.00",
        credit: "0.00",
        amount: "50.00",
        reversalOf: null,
      },
      {
        entryId: "ACME-JE-0002",
        date: "2026-11-30",
        memo: "冲正：确认平台在途回款 / 平台销售收入",
        direction: "credit",
        debit: "0.00",
        credit: "50.00",
        amount: "50.00",
        reversalOf: "ACME-JE-0001",
      },
    ],
  );

  // 逐笔借贷金额求和 = 科目余额（借 50 / 贷 50 / 余额 0，2 笔）
  assert.deepEqual(result.totals, { debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 });
  for (const row of result.rows) {
    assert.ok(row.date && row.memo && row.direction && row.amount);
  }
  assert.match(result.summary, /2 笔分录/);
  assert.match(result.summary, /借 50\.00 \/ 贷 50\.00 \/ 余额 0\.00/);
});

test("acc-erp-10 4000 同读数可下钻（余额回执 1300/4000 同口径）", () => {
  const ledger = fixture();
  const result = drilldownAccountEntries(ledger, "4000");
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.totals, { debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 });
  assert.equal(result.rows[0].direction, "credit");
  assert.equal(result.rows[1].direction, "debit");
});

test("acc-erp-10 分页带 rowsReturned 戳且逐页拼起来等于全量分录", () => {
  const ledger = fixture();
  const page1 = drilldownAccountEntries(ledger, "1300", { page: 1, pageSize: 1 });
  const page2 = drilldownAccountEntries(ledger, "1300", { page: 2, pageSize: 1 });
  const page3 = drilldownAccountEntries(ledger, "1300", { page: 3, pageSize: 1 });

  assert.equal(page1.rowsReturned, 1);
  assert.equal(page1.totalRows, 2);
  assert.equal(page1.hasMore, true);
  assert.equal(page2.rowsReturned, 1);
  assert.equal(page2.hasMore, false);
  assert.equal(page3.rowsReturned, 0);
  assert.equal(page3.hasMore, false);
  assert.deepEqual(
    [...page1.rows, ...page2.rows].map((r) => r.entryId),
    ["ACME-JE-0001", "ACME-JE-0002"],
  );
  // 分页不影响科目余额合计
  assert.deepEqual(page1.totals, page2.totals);
  expectCode(() => drilldownAccountEntries(ledger, "1300", { page: 0 }), "INVALID_PAGINATION");
  expectCode(() => drilldownAccountEntries(ledger, "1300", { pageSize: 0 }), "INVALID_PAGINATION");
});

test("acc-erp-11 快照与分录重算不一致：以重算为准并报差异，不以快照冒充", () => {
  const ledger = fixture();
  const staleRow = ledger.snapshots.stale.balances.find((r) => r.account_code === "1300");
  const result = recomputeBalance(ledger, "1300", staleRow);

  assert.equal(result.authoritative, "entries");
  assert.equal(result.consistent, false);
  assert.equal(result.verdict, "不一致");
  // 返回的余额永远是分录重算值（借 50 / 贷 50 / 余额 0 / 2 笔）
  assert.deepEqual(result.balance, { debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 });
  assert.notEqual(result.balance.balance, staleRow.balance);
  // 快照原值只作为对照保留
  assert.deepEqual(result.snapshot, { debit: "50.00", credit: "0.00", balance: "50.00", entries: 1 });

  const byField = new Map(result.differences.map((d) => [d.field, d]));
  assert.deepEqual([...byField.keys()].sort(), ["balance", "credit", "entries"]);
  assert.deepEqual(byField.get("credit"), {
    field: "credit",
    snapshot: "0.00",
    recomputed: "50.00",
    delta: "50.00",
  });
  assert.deepEqual(byField.get("balance"), {
    field: "balance",
    snapshot: "50.00",
    recomputed: "0.00",
    delta: "-50.00",
  });
  assert.deepEqual(byField.get("entries"), {
    field: "entries",
    snapshot: 1,
    recomputed: 2,
    delta: 1,
  });
  assert.match(result.summary, /以分录重算为准/);
  assert.match(result.summary, /余额 0\.00（2 笔）/);
});

test("acc-erp-11 快照与分录重算一致：无差异并判「一致」", () => {
  const ledger = fixture();
  const matchRow = ledger.snapshots.matching.balances.find((r) => r.account_code === "1300");
  const result = recomputeBalance(ledger, "1300", matchRow);
  assert.equal(result.authoritative, "entries");
  assert.equal(result.consistent, true);
  assert.equal(result.verdict, "一致");
  assert.deepEqual(result.differences, []);
  assert.deepEqual(result.balance, { debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 });
});

test("acc-erp-11 整张余额快照重算：balances 为分录重算权威读数并逐科目报差异", () => {
  const ledger = fixture();
  const result = recomputeSnapshot(ledger, ledger.snapshots.stale);

  assert.equal(result.authoritative, "entries");
  assert.equal(result.consistent, false);
  assert.equal(result.verdict, "不一致");
  const b1300 = result.balances.find((r) => r.account_code === "1300");
  assert.deepEqual(b1300, {
    account_code: "1300",
    currency: "CNY",
    debit: "50.00",
    credit: "50.00",
    balance: "0.00",
    entries: 2,
  });
  // 4000 不在快照里但分录存在：重算补出权威读数并报行差异
  const b4000 = result.balances.find((r) => r.account_code === "4000");
  assert.deepEqual(b4000, {
    account_code: "4000",
    currency: "CNY",
    debit: "50.00",
    credit: "50.00",
    balance: "0.00",
    entries: 2,
  });
  assert.ok(result.differences.some((d) => d.account_code === "1300" && d.field === "balance"));
  assert.ok(result.differences.some((d) => d.account_code === "4000" && d.field === "row"));

  const matching = recomputeSnapshot(ledger, ledger.snapshots.matching);
  assert.equal(matching.consistent, true);
  assert.equal(matching.verdict, "一致");
  assert.deepEqual(matching.differences, []);
  assert.equal(matching.balances.length, 2);
});

test("acc-erp-11 跨租户快照拒绝、快照形状非法 fail-closed", () => {
  const ledger = fixture();
  expectCode(
    () => recomputeSnapshot(ledger, { tenant: "other", balances: [] }),
    "TENANT_MISMATCH",
  );
  expectCode(() => recomputeSnapshot(ledger, {}), "INVALID_SNAPSHOT");
  expectCode(
    () => recomputeSnapshot(ledger, { tenant: "acme", balances: [{ debit: "1.00" }] }),
    "INVALID_SNAPSHOT",
  );
  expectCode(
    () =>
      recomputeSnapshot(ledger, {
        tenant: "acme",
        balances: [ledger.snapshots.stale.balances[0], ledger.snapshots.stale.balances[0]],
      }),
    "DUPLICATE_SNAPSHOT_ACCOUNT",
  );
});

test("acc-erp-11 快照科目不匹配/字段非法拒绝", () => {
  const ledger = fixture();
  const row = ledger.snapshots.matching.balances[0];
  expectCode(() => recomputeBalance(ledger, "4000", row), "SNAPSHOT_ACCOUNT_MISMATCH");
  expectCode(() => recomputeBalance(ledger, "1300", { ...row, debit: "NaN" }), "INVALID_AMOUNT");
  expectCode(() => recomputeBalance(ledger, "1300", { ...row, entries: -1 }), "INVALID_SNAPSHOT");
  expectCode(() => recomputeBalance(ledger, "1300", null), "INVALID_SNAPSHOT");
});

test("精确十进制求和与同科目多行去重计数", () => {
  const ledger = {
    tenant: "t-decimal",
    currency: "CNY",
    entries: [
      {
        id: "E-1",
        date: "2026-01-01",
        memo: "分两行借 1300",
        lines: [
          { accountCode: "1300", direction: "debit", amount: "0.10" },
          { accountCode: "1300", direction: "debit", amount: "0.20" },
          { accountCode: "4000", direction: "credit", amount: "0.30" },
        ],
      },
    ],
  };
  const res = drilldownAccountEntries(ledger, "1300");
  assert.equal(res.rows.length, 2);
  assert.equal(res.totals.entries, 1); // 同一笔分录两行 → 1 笔
  assert.equal(res.totals.debit, "0.30");
  assert.equal(res.totals.balance, "0.30");
  assert.equal(formatAmount(-1_500_000n), "-1.50");
});

test("多币种下钻：不指定币种 fail-closed，指定币种按币种过滤", () => {
  const ledger = {
    tenant: "t-fx",
    entries: [
      {
        id: "E-CNY",
        date: "2026-01-01",
        memo: "CNY 分录",
        lines: [
          { accountCode: "1300", direction: "debit", amount: "10.00", currency: "CNY" },
          { accountCode: "4000", direction: "credit", amount: "10.00", currency: "CNY" },
        ],
      },
      {
        id: "E-USD",
        date: "2026-01-02",
        memo: "USD 分录",
        lines: [
          { accountCode: "1300", direction: "debit", amount: "5.00", currency: "USD" },
          { accountCode: "4000", direction: "credit", amount: "5.00", currency: "USD" },
        ],
      },
    ],
  };
  expectCode(() => drilldownAccountEntries(ledger, "1300"), "CURRENCY_AMBIGUOUS");
  const usd = drilldownAccountEntries(ledger, "1300", { currency: "USD" });
  assert.equal(usd.currency, "USD");
  assert.equal(usd.rows.length, 1);
  assert.equal(usd.rows[0].entryId, "E-USD");
  assert.equal(usd.totals.debit, "5.00");
  expectCode(() => drilldownAccountEntries(ledger, "1300", { currency: "EUR" }), "CURRENCY_NOT_FOUND");
});

test("非法分录形状 fail-closed（缺日期/摘要、方向非法、不平衡、重复 id）", () => {
  const base = () => ({
    tenant: "t",
    entries: [
      {
        id: "E-1",
        date: "2026-01-01",
        memo: "ok",
        lines: [
          { accountCode: "1300", direction: "debit", amount: "10.00" },
          { accountCode: "4000", direction: "credit", amount: "10.00" },
        ],
      },
    ],
  });
  const bad = (mutate) => {
    const ledger = base();
    mutate(ledger);
    return ledger;
  };
  expectCode(() => drilldownAccountEntries(bad((l) => { l.entries[0].date = ""; }), "1300"), "INVALID_ENTRY");
  expectCode(() => drilldownAccountEntries(bad((l) => { l.entries[0].memo = ""; }), "1300"), "INVALID_ENTRY");
  expectCode(
    () => drilldownAccountEntries(bad((l) => { l.entries[0].lines[0].direction = "dr"; }), "1300"),
    "INVALID_DIRECTION",
  );
  expectCode(
    () => drilldownAccountEntries(bad((l) => { l.entries[0].lines[1].amount = "9.00"; }), "1300"),
    "UNBALANCED_ENTRY",
  );
  expectCode(
    () => drilldownAccountEntries(bad((l) => { l.entries[0].lines[1].currency = "USD"; }), "1300"),
    "ENTRY_CURRENCY_MIXED",
  );
  expectCode(
    () => drilldownAccountEntries(bad((l) => { l.entries.push({ ...l.entries[0] }); }), "1300"),
    "DUPLICATE_ENTRY_ID",
  );
  expectCode(() => drilldownAccountEntries(bad((l) => { delete l.entries; }), "1300"), "INVALID_LEDGER");
  expectCode(() => drilldownAccountEntries(base(), ""), "INVALID_ACCOUNT");
});

test("未知科目下钻返回 0 笔且余额 0.00（不抛错、不冒充有数据）", () => {
  const result = drilldownAccountEntries(fixture(), "9999");
  assert.equal(result.rows.length, 0);
  assert.equal(result.rowsReturned, 0);
  assert.deepEqual(result.totals, { debit: "0.00", credit: "0.00", balance: "0.00", entries: 0 });
});