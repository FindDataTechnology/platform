import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DEMO_TENANT_SLUGS,
  ErpReplayError,
  computeBalances,
  isDemoTenant,
  resetAndReplayDemoTenant,
} from "../lib/erp-demo-tenant-replay.js";

const fixture = () =>
  JSON.parse(readFileSync(new URL("./fixtures/erp/demo-tenant-replay.json", import.meta.url), "utf8"));

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpReplayError && err.code === code);
};

const replay = (store, tenant = "acme", f = fixture()) =>
  resetAndReplayDemoTenant(store, tenant, {
    initScript: f.init_script,
    demoTenants: f.demo_tenants,
  });

test("acc-erp-rp-1 演示租户重置并重放初始化：丢弃上游流水，余额回到初始值", () => {
  const f = fixture();
  const store = structuredClone(f);
  const dirtyBalances = computeBalances(store.tenants.acme.entries);
  assert.equal(store.tenants.acme.entries.length, 4);
  // 上游流水确实改变了余额（否则重置无意义）
  assert.notDeepEqual(dirtyBalances, f.expected_initial_balances.balances);

  const result = replay(store, "acme", f);
  assert.equal(result.schema, "erp-demo-tenant-replay/v1");
  assert.equal(result.tenant, "acme");
  assert.equal(result.scriptId, "quickstart-demo-init/v1");
  assert.equal(result.resetToEmpty, true);
  assert.equal(result.discardedEntries, 4);
  assert.equal(result.entriesApplied, 2);
  assert.deepEqual(result.balances, f.expected_initial_balances);
  assert.deepEqual(result.balances.balances, [
    { account_code: "1300", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
    { account_code: "4000", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
  ]);
  // 账本里只剩初始化脚本分录（上游流水已被清掉）
  assert.deepEqual(
    store.tenants.acme.entries.map((e) => e.id),
    ["ACME-JE-0001", "ACME-JE-0002"],
  );
  assert.deepEqual(computeBalances(store.tenants.acme.entries), f.expected_initial_balances.balances);
  assert.match(result.summary, /丢弃 4 笔流水/);
  assert.match(result.summary, /重放 2 笔分录/);
});

test("acc-erp-rp-1 重放两次余额读数逐项一致（含期间再次产生流水）", () => {
  const f = fixture();
  const store = structuredClone(f);
  const first = replay(store, "acme", f);

  // 模拟两次重放之间又产生了流水
  store.tenants.acme.entries.push({
    id: "ACME-JE-9999",
    date: "2026-12-10",
    memo: "演示流水：重放间隔期新增",
    lines: [
      { accountCode: "1300", direction: "debit", amount: "33.33", currency: "CNY" },
      { accountCode: "4000", direction: "credit", amount: "33.33", currency: "CNY" },
    ],
  });
  assert.notDeepEqual(computeBalances(store.tenants.acme.entries), f.expected_initial_balances.balances);

  const second = replay(store, "acme", f);
  assert.equal(second.discardedEntries, 3);
  assert.deepEqual(second.balances, first.balances);
  assert.deepEqual(second.entries, first.entries);
  assert.equal(second.digest, first.digest);
  assert.deepEqual(second.balances, f.expected_initial_balances);
  // 逐科目逐字段一致
  assert.equal(second.balances.balances.length, first.balances.balances.length);
  for (let i = 0; i < first.balances.balances.length; i += 1) {
    assert.deepEqual(second.balances.balances[i], first.balances.balances[i]);
  }
});

test("acc-erp-rp-1 初始化脚本输入顺序不同也产出同一规范化结果（确定性）", () => {
  const f = fixture();
  const reversedScript = {
    ...f.init_script,
    entries: [...f.init_script.entries].reverse().map((e) => ({ ...e, lines: [...e.lines].reverse() })),
  };
  const a = resetAndReplayDemoTenant(structuredClone(f), "acme", {
    initScript: f.init_script,
    demoTenants: f.demo_tenants,
  });
  const b = resetAndReplayDemoTenant(structuredClone(f), "acme", {
    initScript: reversedScript,
    demoTenants: f.demo_tenants,
  });
  assert.deepEqual(b.balances, a.balances);
  assert.deepEqual(
    b.entries.map((e) => e.id),
    ["ACME-JE-0001", "ACME-JE-0002"],
  );
  assert.equal(b.digest, a.digest);
});

test("acc-erp-rp-1 初始化脚本本身不被修改", () => {
  const f = fixture();
  const scriptSnapshot = JSON.stringify(f.init_script);
  const store = structuredClone(f);
  const result = replay(store, "acme", f);
  assert.equal(JSON.stringify(f.init_script), scriptSnapshot);
  assert.deepEqual(result.entries, f.init_script.entries);
  // 返回的分录是副本，改它不反写脚本或 store
  result.entries[0].lines[0].amount = "999.00";
  assert.equal(f.init_script.entries[0].lines[0].amount, "50.00");
});

test("acc-erp-rp-2 非演示租户发起同样重置被拒绝，真实租户账本无变化", () => {
  const f = fixture();
  const store = structuredClone(f);
  const before = structuredClone(store);

  expectCode(() => replay(store, "northwind", f), "NON_DEMO_TENANT");

  // 整个 store（真实租户 + 演示租户）逐字节不变
  assert.deepEqual(store, before);
  assert.equal(store.tenants.northwind.entries.length, 2);
  assert.equal(store.tenants.acme.entries.length, 4);
  const northwindBefore = computeBalances(before.tenants.northwind.entries);
  const northwindAfter = computeBalances(store.tenants.northwind.entries);
  assert.deepEqual(northwindAfter, northwindBefore);
});

test("acc-erp-rp-2 未知租户/空白租户同样被拒绝且不修改任何账本", () => {
  const f = fixture();
  for (const tenant of ["ghost", "", "  ", "Acme", "acme-2"]) {
    const store = structuredClone(f);
    const before = structuredClone(store);
    expectCode(() => replay(store, tenant, f), tenant.trim() ? "NON_DEMO_TENANT" : "INVALID_TENANT");
    assert.deepEqual(store, before);
  }
});

test("acc-erp-rp-2 非演示租户即使脚本非法也先被拒绝", () => {
  const f = fixture();
  const store = structuredClone(f);
  const before = structuredClone(store);
  expectCode(
    () =>
      resetAndReplayDemoTenant(store, "northwind", {
        initScript: { id: "bad", tenant: "acme", entries: "not-array" },
        demoTenants: f.demo_tenants,
      }),
    "NON_DEMO_TENANT",
  );
  assert.deepEqual(store, before);
});

test("演示租户白名单与 slug 判定 fail-closed", () => {
  assert.deepEqual([...DEMO_TENANT_SLUGS], ["acme"]);
  assert.equal(isDemoTenant("acme"), true);
  assert.equal(isDemoTenant(" acme "), true);
  assert.equal(isDemoTenant("northwind"), false);
  assert.equal(isDemoTenant(""), false);
  assert.equal(isDemoTenant("ACME"), false);
  assert.equal(isDemoTenant("acme", ["northwind"]), false);
  assert.equal(isDemoTenant("northwind", ["northwind"]), true);
  assert.equal(isDemoTenant("northwind", "not-an-array"), false);
});

test("初始化脚本校验失败 fail-closed 且不产生半截状态", () => {
  const f = fixture();
  const cases = [
    ["缺脚本", undefined, "INVALID_INIT_SCRIPT"],
    ["缺 id", { ...f.init_script, id: "" }, "INVALID_INIT_SCRIPT"],
    ["脚本租户不一致", { ...f.init_script, tenant: "northwind" }, "INIT_SCRIPT_TENANT_MISMATCH"],
    ["空 entries", { ...f.init_script, entries: [] }, "INIT_SCRIPT_EMPTY"],
    ["entries 非数组", { ...f.init_script, entries: {} }, "INVALID_ENTRIES"],
    [
      "不平衡分录",
      {
        ...f.init_script,
        entries: [
          {
            id: "BAD-1",
            date: "2026-12-01",
            memo: "不平衡",
            lines: [
              { accountCode: "1300", direction: "debit", amount: "10.00" },
              { accountCode: "4000", direction: "credit", amount: "9.00" },
            ],
          },
        ],
      },
      "UNBALANCED_ENTRY",
    ],
    [
      "重复分录 id",
      { ...f.init_script, entries: [f.init_script.entries[0], f.init_script.entries[0]] },
      "DUPLICATE_ENTRY_ID",
    ],
    [
      "非法金额",
      {
        ...f.init_script,
        entries: [
          {
            ...f.init_script.entries[0],
            lines: [
              { accountCode: "1300", direction: "debit", amount: "abc" },
              { accountCode: "4000", direction: "credit", amount: "50.00" },
            ],
          },
        ],
      },
      "INVALID_AMOUNT",
    ],
    [
      "零/负金额",
      {
        ...f.init_script,
        entries: [
          {
            ...f.init_script.entries[0],
            lines: [
              { accountCode: "1300", direction: "debit", amount: "0" },
              { accountCode: "4000", direction: "credit", amount: "0" },
            ],
          },
        ],
      },
      "INVALID_AMOUNT",
    ],
    [
      "混合币种",
      {
        ...f.init_script,
        entries: [
          {
            ...f.init_script.entries[0],
            lines: [
              { accountCode: "1300", direction: "debit", amount: "50.00", currency: "CNY" },
              { accountCode: "4000", direction: "credit", amount: "50.00", currency: "USD" },
            ],
          },
        ],
      },
      "ENTRY_CURRENCY_MIXED",
    ],
    [
      "非法借贷方向",
      {
        ...f.init_script,
        entries: [
          {
            ...f.init_script.entries[0],
            lines: [
              { accountCode: "1300", direction: "sideways", amount: "50.00" },
              { accountCode: "4000", direction: "credit", amount: "50.00" },
            ],
          },
        ],
      },
      "INVALID_DIRECTION",
    ],
  ];
  for (const [name, script, code] of cases) {
    const store = structuredClone(f);
    const before = structuredClone(store);
    expectCode(
      () => resetAndReplayDemoTenant(store, "acme", { initScript: script, demoTenants: f.demo_tenants }),
      code,
    );
    assert.deepEqual(store, before, `${name} 不应修改 store`);
  }
});

test("store/账本形状非法 fail-closed", () => {
  const f = fixture();
  expectCode(() => resetAndReplayDemoTenant(null, "acme", { initScript: f.init_script }), "INVALID_STORE");
  expectCode(() => resetAndReplayDemoTenant({}, "acme", { initScript: f.init_script }), "INVALID_STORE");
  expectCode(
    () => resetAndReplayDemoTenant({ tenants: [] }, "acme", { initScript: f.init_script }),
    "INVALID_STORE",
  );
  expectCode(
    () =>
      resetAndReplayDemoTenant(
        { tenants: { acme: { entries: "not-array" } } },
        "acme",
        { initScript: f.init_script },
      ),
    "INVALID_LEDGER",
  );
});

test("computeBalances 与演示租户 2026-11-29 余额回执同形状：1300/4000 借 50 贷 50 余额 0（2 笔）", () => {
  const f = fixture();
  const rows = computeBalances(f.init_script.entries);
  assert.deepEqual(rows, [
    { account_code: "1300", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
    { account_code: "4000", debit: "50.00", credit: "50.00", balance: "0.00", entries: 2 },
  ]);
  // 同科目多行分录按分录 id 去重计笔数
  const rows2 = computeBalances([
    {
      id: "MULTI-1",
      date: "2026-12-01",
      memo: "同科目两行",
      lines: [
        { accountCode: "1300", direction: "debit", amount: "10.00" },
        { accountCode: "1300", direction: "credit", amount: "3.00" },
        { accountCode: "4000", direction: "credit", amount: "7.00" },
      ],
    },
  ]);
  assert.deepEqual(rows2, [
    { account_code: "1300", debit: "10.00", credit: "3.00", balance: "7.00", entries: 1 },
    { account_code: "4000", debit: "0.00", credit: "7.00", balance: "-7.00", entries: 1 },
  ]);
});

test("演示租户账本不存在时也能从空账本重放初始化", () => {
  const f = fixture();
  const store = { tenants: { northwind: structuredClone(f.tenants.northwind) } };
  const northwindBefore = JSON.stringify(store.tenants.northwind);
  const result = replay(store, "acme", f);
  assert.equal(result.discardedEntries, 0);
  assert.deepEqual(result.balances, f.expected_initial_balances);
  assert.equal(JSON.stringify(store.tenants.northwind), northwindBefore);
});