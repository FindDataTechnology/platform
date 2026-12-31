import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DISPOSITION_LABEL,
  ErpTemplateSwitchError,
  RETIRED_ACCOUNT_DISPOSITION,
  buildTemplateChart,
  initializeTenantFromTemplate,
  postSwitchEntry,
  queryTenantBalances,
  retiredAccountCodes,
  switchTenantTemplate,
} from "../lib/erp-template-switch.js";
import { ACTIONS, INDUSTRY_TEMPLATES } from "../lib/erp-three-way-match.js";

const fixture = () =>
  JSON.parse(readFileSync(new URL("./fixtures/erp/template-switch.json", import.meta.url), "utf8"));
const mappingsFixture = () =>
  JSON.parse(readFileSync(new URL("./fixtures/erp/industry-account-mappings.json", import.meta.url), "utf8"));
const clone = (value) => JSON.parse(JSON.stringify(value));

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpTemplateSwitchError && err.code === code);
};

/** 演示租户 acme：先按跨境模板初始化，再落 fixture 的跨境历史分录（切换前状态）。 */
const seedStore = (f = fixture()) => {
  const store = { tenants: {} };
  initializeTenantFromTemplate(store, f.demo_tenant, f.from_template, { initializedAt: f.initialized_at });
  store.tenants[f.demo_tenant].entries = clone(f.historical_entries);
  return store;
};

const switchOpts = (f = fixture()) => ({ switchedAt: f.switched_at, disposition: f.disposition });

const outOfChartLines = (entry, chartCodes) => entry.lines.filter((l) => !chartCodes.has(l.accountCode));

test("acc-erp-ts-1 演示租户从跨境模板切换到餐饮模板：科目表与过账规则成套变化", () => {
  const f = fixture();
  const store = seedStore(f);
  const before = store.tenants[f.demo_tenant];
  assert.equal(before.template, f.expected_before.template);
  assert.deepEqual(before.chartOfAccounts.map((a) => a.code), f.expected_before.account_codes);
  assert.equal(before.postingRules["order.placed"].debit, "X-0005");
  assert.equal(before.postingRules["order.placed"].credit, "X-0001");

  const result = switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const { tenant } = result;
  const exp = f.expected_after_switch;
  assert.equal(result.schema, "erp-template-switch/v1");
  assert.equal(tenant.template, "restaurant");
  assert.equal(tenant.templateLabel, exp.template_label);
  assert.equal(tenant.templateVersion, exp.template_version);
  assert.equal(tenant.status, "template_switched");
  assert.equal(tenant.templateSwitchedAt, f.switched_at);

  // 科目表成套切换：新表逐项等于餐饮模板，旧表 8 个科目整体退出当前科目表（零交集）
  const newCodes = tenant.chartOfAccounts.map((a) => a.code);
  assert.deepEqual(newCodes, exp.account_codes);
  assert.equal(newCodes.length, before.chartOfAccounts.length);
  assert.deepEqual(new Set(newCodes).size, newCodes.length);
  const newCodeSet = new Set(newCodes);
  const oldCodes = f.expected_before.account_codes;
  for (const code of oldCodes) {
    assert.ok(!newCodeSet.has(code), `旧模板专有科目 ${code} 不应留在新科目表`);
  }
  assert.deepEqual(
    tenant.accountMapping.map((m) => m.code),
    newCodes,
  );
  for (const mapping of tenant.accountMapping) {
    const tplAccount = INDUSTRY_TEMPLATES.restaurant.accounts.find((a) => a.code === mapping.code);
    assert.ok(tplAccount, `餐饮模板缺科目 ${mapping.code}`);
    assert.equal(mapping.maps_to, tplAccount.maps_to);
  }

  // 过账规则成套切换：四动作逐项等于餐饮模板，且借贷科目都在新科目表、不引用任何旧科目
  assert.deepEqual(Object.keys(tenant.postingRules).sort(), [...ACTIONS].sort());
  for (const action of ACTIONS) {
    const rule = tenant.postingRules[action];
    const expected = exp.posting_rules[action];
    const tplRule = INDUSTRY_TEMPLATES.restaurant.postingRules[action];
    assert.equal(rule.debit, expected.debit, `${action}.debit`);
    assert.equal(rule.credit, expected.credit, `${action}.credit`);
    assert.equal(rule.debit, tplRule.debit);
    assert.equal(rule.credit, tplRule.credit);
    assert.ok(newCodeSet.has(rule.debit), `${action}.debit ${rule.debit} 不在新科目表`);
    assert.ok(newCodeSet.has(rule.credit), `${action}.credit ${rule.credit} 不在新科目表`);
    assert.ok(!oldCodes.includes(rule.debit) && !oldCodes.includes(rule.credit));
  }
  assert.equal(tenant.templateSwitches.length, 1);
  assert.equal(tenant.templateSwitches[0].from.template, f.from_template);
  assert.equal(tenant.templateSwitches[0].to.template, f.to_template);
});

test("acc-erp-ts-1 旧模板专有科目按「保留余额」明确处置：退役科目 + 切换时余额快照 + 回执写清", () => {
  const f = fixture();
  const store = seedStore(f);
  const { receipt, tenant } = switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const exp = f.expected_after_switch;
  assert.equal(RETIRED_ACCOUNT_DISPOSITION, "retain_balances");
  assert.equal(DISPOSITION_LABEL, "保留余额");
  assert.equal(receipt.disposition, exp.disposition);
  assert.equal(receipt.dispositionLabel, exp.disposition_label);
  assert.ok(/保留余额/.test(receipt.dispositionNote));
  assert.ok(/不迁移/.test(receipt.dispositionNote));
  assert.ok(/不改写历史分录/.test(receipt.dispositionNote));
  assert.ok(/不再新增过账/.test(receipt.dispositionNote));

  // 旧模板专有科目 8 个全部退役，逐条写明 disposition=retain_balances / status=retired
  assert.deepEqual([...receipt.retiredAccountCodes].sort(), [...exp.retired_account_codes].sort());
  assert.equal(receipt.retiredAccounts.length, exp.retired_account_codes.length);
  assert.equal(tenant.retiredAccounts.length, exp.retired_account_codes.length);
  assert.deepEqual([...retiredAccountCodes(tenant)].sort(), [...exp.retired_account_codes].sort());
  const beforeByCode = new Map(f.expected_before.balances.map((b) => [b.account_code, b]));
  for (const retired of tenant.retiredAccounts) {
    assert.equal(retired.disposition, "retain_balances");
    assert.equal(retired.dispositionLabel, "保留余额");
    assert.equal(retired.status, "retired");
    assert.equal(retired.retiredAt, f.switched_at);
    const snapshot = beforeByCode.get(retired.code) ?? {
      debit: "0.00",
      credit: "0.00",
      balance: "0.00",
      entries: 0,
    };
    // 保留余额：切换时把旧科目余额读数冻结进退役记录（余额本身继续由历史分录重算）
    assert.deepEqual(retired.balanceSnapshotAtSwitch, {
      debit: snapshot.debit,
      credit: snapshot.credit,
      balance: snapshot.balance,
      entries: snapshot.entries,
    });
  }
  const retiredByCode = new Map(tenant.retiredAccounts.map((r) => [r.code, r]));
  assert.deepEqual(retiredByCode.get("X-0005").balanceSnapshotAtSwitch, {
    debit: "120.00",
    credit: "50.00",
    balance: "70.00",
    entries: 2,
  });
  assert.deepEqual(retiredByCode.get("X-0002").balanceSnapshotAtSwitch, {
    debit: "0.00",
    credit: "0.00",
    balance: "0.00",
    entries: 0,
  });
  // 退役科目不在新科目表内（保留余额≠继续过账）
  const newCodeSet = new Set(tenant.chartOfAccounts.map((a) => a.code));
  for (const code of receipt.retiredAccountCodes) assert.ok(!newCodeSet.has(code));
});

test("acc-erp-ts-1 切换回执带日期（2026-12-28）且确定性可复算", () => {
  const f = fixture();
  const a = switchTenantTemplate(seedStore(f), f.demo_tenant, f.to_template, switchOpts(f));
  const b = switchTenantTemplate(seedStore(f), f.demo_tenant, f.to_template, switchOpts(f));
  const receipt = a.receipt;
  assert.equal(receipt.schema, "erp-template-switch-receipt/v1");
  assert.equal(receipt.dated, true);
  assert.equal(receipt.switchedAt, "2026-12-28");
  assert.equal(receipt.receiptId, "template-switch:acme:crossborder@1.1.2->restaurant@1.0.0:2026-12-28");
  assert.match(receipt.receiptDigest, /^[0-9a-f]{64}$/);
  assert.match(receipt.chartDigest, /^[0-9a-f]{64}$/);
  assert.equal(receipt.tenant, "acme");
  assert.deepEqual(receipt.from, { template: "crossborder", label: "跨境", version: "1.1.2" });
  assert.deepEqual(receipt.to, { template: "restaurant", label: "餐饮", version: "1.0.0" });
  assert.equal(receipt.newAccountsCount, 8);
  assert.equal(receipt.newPostingRulesCount, 4);
  assert.equal(receipt.entriesCountAtSwitch, f.historical_entries.length);
  // 同输入两次：回执与租户逐字段一致
  assert.deepEqual(b.receipt, receipt);
  assert.deepEqual(b.tenant, a.tenant);

  // 日期变了回执就变（日期进回执/摘要，不是摆设）
  const later = switchTenantTemplate(seedStore(f), f.demo_tenant, f.to_template, {
    switchedAt: "2026-12-29",
    disposition: f.disposition,
  });
  assert.equal(later.receipt.switchedAt, "2026-12-29");
  assert.notEqual(later.receipt.receiptDigest, receipt.receiptDigest);
  assert.equal(later.receipt.receiptId, "template-switch:acme:crossborder@1.1.2->restaurant@1.0.0:2026-12-29");
});

test("acc-erp-ts-2 切换不改写历史分录：entries 逐字节等于切前", () => {
  const f = fixture();
  const store = seedStore(f);
  const entriesBefore = JSON.stringify(store.tenants[f.demo_tenant].entries);
  assert.equal(JSON.parse(entriesBefore).length, f.historical_entries.length);
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  assert.equal(JSON.stringify(store.tenants[f.demo_tenant].entries), entriesBefore);
  assert.deepEqual(store.tenants[f.demo_tenant].entries, f.historical_entries);
});

test("acc-erp-ts-2 切换后回查历史科目余额：旧模板科目逐字段与切前一致", () => {
  const f = fixture();
  const store = seedStore(f);
  const before = queryTenantBalances(store, f.demo_tenant);
  assert.equal(before.schema, "erp-tenant-balance-query/v1");
  assert.equal(before.template, f.from_template);
  assert.deepEqual(before.balances, f.expected_before.balances);
  assert.equal(before.entryCount, f.historical_entries.length);
  assert.equal(before.balanced, true);

  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const after = queryTenantBalances(store, f.demo_tenant);
  assert.equal(after.template, f.to_template);
  assert.equal(after.entryCount, f.historical_entries.length);
  assert.deepEqual(after.balances, before.balances);
  assert.deepEqual(after.totals, before.totals);
  assert.equal(after.balanced, true);
  // 回查命中的仍是旧模板科目 X-*（历史余额按分录重算，不因切换丢科目）
  assert.deepEqual(
    after.balances.map((b) => b.account_code),
    f.expected_before.balances.map((b) => b.account_code),
  );
});

test("acc-erp-ts-2 切换后过账按餐饮模板落科目（order.placed → R-0006/R-0001，inventory.outbound → R-0002/K-1401）", () => {
  const f = fixture();
  const store = seedStore(f);
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const tenant = store.tenants[f.demo_tenant];
  const historyBefore = JSON.stringify(tenant.entries);
  const activeCodes = new Set(tenant.chartOfAccounts.map((a) => a.code));
  const retiredCodes = new Set(retiredAccountCodes(tenant));

  const results = f.post_switch_events.map((event) => postSwitchEntry(store, f.demo_tenant, event));
  assert.deepEqual(
    results.map((r) => r.entry.id),
    f.expected_after_postings.new_entry_ids,
  );
  const rules = f.expected_after_switch.posting_rules;
  for (const res of results) {
    assert.equal(res.schema, "erp-template-switched-posting/v1");
    assert.equal(res.template, "restaurant");
    assert.equal(res.balanced, true);
    const { entry } = res;
    assert.equal(entry.template, "restaurant");
    assert.equal(entry.source, "template-switch:restaurant");
    const rule = rules[entry.action];
    const [debit, credit] = entry.lines;
    assert.equal(entry.lines.length, 2);
    assert.equal(debit.direction, "debit");
    assert.equal(credit.direction, "credit");
    assert.equal(debit.accountCode, rule.debit);
    assert.equal(credit.accountCode, rule.credit);
    assert.equal(debit.amount, credit.amount);
    assert.equal(outOfChartLines(entry, activeCodes).length, 0, "新过账落到了当前科目表之外的科目");
    for (const line of entry.lines) assert.ok(!retiredCodes.has(line.accountCode));
  }
  const [order, outbound] = results.map((r) => r.entry);
  assert.equal(order.date, "2026-12-28");
  assert.equal(order.ref, "SW-NEW-0001");
  assert.equal(order.lines[0].accountCode, "R-0006");
  assert.equal(order.lines[0].amount, "66.00");
  assert.equal(order.lines[1].accountCode, "R-0001");
  assert.equal(outbound.date, "2026-12-29");
  assert.equal(outbound.ref, "SW-NEW-0002");
  assert.equal(outbound.lines[0].accountCode, "R-0002");
  assert.equal(outbound.lines[0].amount, "20.00");
  assert.equal(outbound.lines[1].accountCode, "K-1401");

  // 历史分录（前 N 条）逐字节不变，新分录只追加在后
  const entries = tenant.entries;
  assert.equal(entries.length, f.historical_entries.length + f.post_switch_events.length);
  assert.equal(JSON.stringify(entries.slice(0, f.historical_entries.length)), historyBefore);
});

test("acc-erp-ts-2 切换后全账借贷自洽：旧科目余额不变、新科目按预期、借方合计=贷方合计", () => {
  const f = fixture();
  const store = seedStore(f);
  const before = queryTenantBalances(store, f.demo_tenant).balances;
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  for (const event of f.post_switch_events) postSwitchEntry(store, f.demo_tenant, event);

  const after = queryTenantBalances(store, f.demo_tenant);
  assert.equal(after.entryCount, f.expected_after_postings.entry_count);
  assert.deepEqual(after.balances, f.expected_after_postings.balances);
  assert.deepEqual(after.totals, f.expected_after_postings.totals);
  assert.equal(after.balanced, true);

  // 历史（退役）科目余额逐字段与切前一致：新模板只长出新科目 R-*/K-1401 的余额
  const afterByCode = new Map(after.balances.map((b) => [b.account_code, b]));
  for (const row of before) {
    assert.deepEqual(afterByCode.get(row.account_code), row, `历史科目 ${row.account_code} 余额被切换后过账改动`);
  }
  assert.ok(!before.some((b) => b.account_code.startsWith("R-") || b.account_code === "K-1401"));
});

test("acc-erp-ts-2 切换前日期的事件拒绝按新模板过账（EVENT_BEFORE_SWITCH）且账本不变", () => {
  const f = fixture();
  const store = seedStore(f);
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const tenant = store.tenants[f.demo_tenant];
  const snapshot = JSON.stringify(tenant.entries);
  const balancesBefore = queryTenantBalances(store, f.demo_tenant);
  assert.ok(f.pre_switch_event.occurredAt < f.switched_at);
  expectCode(() => postSwitchEntry(store, f.demo_tenant, f.pre_switch_event), "EVENT_BEFORE_SWITCH");
  assert.equal(JSON.stringify(tenant.entries), snapshot);
  assert.deepEqual(queryTenantBalances(store, f.demo_tenant), balancesBefore);
});

test("切换 fail-closed：未知租户 / 未按模板初始化 / 未知目标模板 / 同模板 / 缺日期 / 非法日期，store 不变", () => {
  const f = fixture();
  const store = seedStore(f);
  const snapshot = JSON.stringify(store);
  const opts = switchOpts(f);

  expectCode(() => switchTenantTemplate(store, "ghost", f.to_template, opts), "UNKNOWN_TENANT");
  const plainStore = { tenants: { acme: { entries: [] } } };
  const plainSnapshot = JSON.stringify(plainStore);
  expectCode(() => switchTenantTemplate(plainStore, "acme", f.to_template, opts), "NOT_TEMPLATE_INITIALIZED");
  assert.equal(JSON.stringify(plainStore), plainSnapshot);
  expectCode(() => switchTenantTemplate(store, f.demo_tenant, "manufacturing", opts), "UNKNOWN_TEMPLATE");
  expectCode(() => switchTenantTemplate(store, f.demo_tenant, f.from_template, opts), "SAME_TEMPLATE");
  expectCode(
    () => switchTenantTemplate(store, f.demo_tenant, f.to_template, { disposition: f.disposition }),
    "SWITCHED_AT_REQUIRED",
  );
  expectCode(
    () => switchTenantTemplate(store, f.demo_tenant, f.to_template, { switchedAt: "2026-02-30", disposition: f.disposition }),
    "INVALID_DATE",
  );
  expectCode(
    () => switchTenantTemplate(store, f.demo_tenant, f.to_template, { switchedAt: "2026/12/28", disposition: f.disposition }),
    "INVALID_DATE",
  );
  expectCode(() => switchTenantTemplate(null, f.demo_tenant, f.to_template, opts), "INVALID_STORE");
  expectCode(
    () => switchTenantTemplate({ tenants: [] }, f.demo_tenant, f.to_template, opts),
    "INVALID_STORE",
  );
  assert.equal(JSON.stringify(store), snapshot, "fail-closed 负例之后 store 被改动");
  expectCode(() => switchTenantTemplate(store, "", f.to_template, opts), "INVALID_TENANT");
});

test("切换 fail-closed：旧模板专有科目处置必须写清「保留余额」（缺处置 / 迁移未实现均拒）", () => {
  const f = fixture();
  const store = seedStore(f);
  const snapshot = JSON.stringify(store);
  expectCode(
    () => switchTenantTemplate(store, f.demo_tenant, f.to_template, { switchedAt: f.switched_at }),
    "DISPOSITION_REQUIRED",
  );
  expectCode(
    () => switchTenantTemplate(store, f.demo_tenant, f.to_template, { switchedAt: f.switched_at, disposition: "migrate" }),
    "DISPOSITION_UNSUPPORTED",
  );
  expectCode(
    () => switchTenantTemplate(store, f.demo_tenant, f.to_template, { switchedAt: f.switched_at, disposition: "keep" }),
    "DISPOSITION_UNSUPPORTED",
  );
  assert.equal(JSON.stringify(store), snapshot);
  assert.equal(store.tenants[f.demo_tenant].template, f.from_template);
});

test("切换 fail-closed：历史分录形状非法或借贷不平衡 → 拒绝且 store 不变", () => {
  const f = fixture();
  const store = seedStore(f);
  const tenant = store.tenants[f.demo_tenant];
  tenant.entries.push({
    id: "ACME-BAD-0001",
    date: "2026-12-08",
    memo: "不平衡负例",
    ref: "SW-BAD-0001",
    lines: [
      { accountCode: "X-0007", direction: "debit", amount: "100.00", currency: "CNY" },
      { accountCode: "X-0008", direction: "credit", amount: "90.00", currency: "CNY" },
    ],
  });
  const snapshot = JSON.stringify(store);
  expectCode(() => switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f)), "UNBALANCED_ENTRY");
  assert.equal(JSON.stringify(store), snapshot);
  assert.equal(tenant.template, f.from_template);

  const badStore = seedStore(f);
  badStore.tenants[f.demo_tenant].entries = "not-an-array";
  const badSnapshot = JSON.stringify(badStore);
  expectCode(() => switchTenantTemplate(badStore, f.demo_tenant, f.to_template, switchOpts(f)), "INVALID_LEDGER");
  assert.equal(JSON.stringify(badStore), badSnapshot);
});

test("切换后过账 fail-closed：未切换租户 / 缺日期 / 重复过账 / 未知动作 / 非法金额，账本不变", () => {
  const f = fixture();
  // 未经切换的租户：只能走 postFirstEntry，不许走切换后过账
  const fresh = { tenants: {} };
  initializeTenantFromTemplate(fresh, f.demo_tenant, f.from_template, { initializedAt: f.initialized_at });
  expectCode(
    () => postSwitchEntry(fresh, f.demo_tenant, f.post_switch_events[0]),
    "NOT_TEMPLATE_SWITCHED",
  );

  const store = seedStore(f);
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const tenant = store.tenants[f.demo_tenant];
  const snapshot = JSON.stringify(tenant.entries);

  expectCode(
    () => postSwitchEntry(store, f.demo_tenant, { ...f.post_switch_events[0], occurredAt: undefined }),
    "OCCURRED_AT_REQUIRED",
  );
  expectCode(
    () => postSwitchEntry(store, f.demo_tenant, { ...f.post_switch_events[0], occurredAt: "2026-13-40" }),
    "INVALID_DATE",
  );
  assert.throws(
    () => postSwitchEntry(store, f.demo_tenant, { ...f.post_switch_events[0], action: "order.teleported" }),
    (err) => err?.code === "UNKNOWN_ACTION",
  );
  assert.throws(
    () => postSwitchEntry(store, f.demo_tenant, { ...f.post_switch_events[0], amount: "0" }),
    (err) => err?.code === "INVALID_AMOUNT",
  );
  assert.throws(
    () => postSwitchEntry(store, f.demo_tenant, { ...f.post_switch_events[0], amount: "abc" }),
    (err) => err?.code === "INVALID_AMOUNT",
  );
  expectCode(() => postSwitchEntry(store, "ghost", f.post_switch_events[0]), "UNKNOWN_TENANT");
  assert.equal(JSON.stringify(tenant.entries), snapshot, "失败过账改动了账本");

  // 首次过账成功；同 ref 再发一次 → DUPLICATE_ENTRY_ID，账本不变
  const first = postSwitchEntry(store, f.demo_tenant, f.post_switch_events[0]);
  const afterFirst = JSON.stringify(tenant.entries);
  expectCode(() => postSwitchEntry(store, f.demo_tenant, f.post_switch_events[0]), "DUPLICATE_ENTRY_ID");
  assert.equal(JSON.stringify(tenant.entries), afterFirst);
  assert.equal(first.entry.id, f.expected_after_postings.new_entry_ids[0]);
});

test("多次切换（餐饮→仓配）：累计退役记录保留、再次成套替换、历史分录仍不改写", () => {
  const f = fixture();
  const store = seedStore(f);
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  postSwitchEntry(store, f.demo_tenant, f.post_switch_events[0]);
  const tenant = store.tenants[f.demo_tenant];
  const historyJson = JSON.stringify(tenant.entries);

  const second = switchTenantTemplate(store, f.demo_tenant, "warehousing", {
    switchedAt: "2026-12-30",
    disposition: f.disposition,
  });
  const tenant2 = store.tenants[f.demo_tenant];
  assert.equal(second.receipt.from.template, "restaurant");
  assert.equal(second.receipt.to.template, "warehousing");
  assert.equal(tenant2.template, "warehousing");
  assert.deepEqual(
    tenant2.chartOfAccounts.map((a) => a.code),
    INDUSTRY_TEMPLATES.warehousing.accounts.map((a) => a.code),
  );
  // 两次退役累计：第一次 X-*（8 个），第二次餐饮模板 8 个（含 K-1401）
  assert.equal(tenant2.retiredAccounts.length, 16);
  assert.deepEqual(
    [...new Set(tenant2.retiredAccounts.map((r) => r.code))].sort(),
    [...f.expected_after_switch.retired_account_codes, ...f.expected_after_switch.account_codes].sort(),
  );
  assert.equal(tenant2.templateSwitches.length, 2);
  assert.equal(tenant2.templateSwitchedAt, "2026-12-30");
  // 历史分录（跨境 3 笔 + 餐饮 1 笔）逐字节不变
  assert.equal(JSON.stringify(tenant2.entries), historyJson);

  // 发生日在两次切换之间的事件：早于最近一次切换日，拒绝按仓配模板入账
  expectCode(
    () => postSwitchEntry(store, f.demo_tenant, { ...f.post_switch_events[1], occurredAt: "2026-12-29" }),
    "EVENT_BEFORE_SWITCH",
  );
  const posted = postSwitchEntry(store, f.demo_tenant, {
    action: "order.placed",
    amount: "12.00",
    currency: "CNY",
    occurredAt: "2026-12-31",
    ref: "SW-NEW-0003",
  });
  assert.equal(posted.entry.lines[0].accountCode, "SC-0004");
  assert.equal(posted.entry.lines[1].accountCode, "SC-0001");
  assert.equal(JSON.stringify(tenant2.entries.slice(0, 4)), historyJson);
});

test("保留余额：退役科目与当前科目表零交集，三套模板的过账规则都不命中退役科目", () => {
  const f = fixture();
  const store = seedStore(f);
  switchTenantTemplate(store, f.demo_tenant, f.to_template, switchOpts(f));
  const tenant = store.tenants[f.demo_tenant];
  const active = new Set(tenant.chartOfAccounts.map((a) => a.code));
  const retired = new Set(retiredAccountCodes(tenant));
  for (const code of active) assert.ok(!retired.has(code), `科目 ${code} 同时 active 且 retired`);
  for (const action of ACTIONS) {
    const rule = tenant.postingRules[action];
    assert.ok(active.has(rule.debit) && active.has(rule.credit));
    assert.ok(!retired.has(rule.debit) && !retired.has(rule.credit));
  }
});

test("fixture 如实标注非线上切换回执（status 保持 draft），且与三套模板 / 映射 fixture 同源一致", () => {
  const f = fixture();
  const note = String(f.source?.switch_receipt_note ?? "");
  assert.ok(/不是线上/.test(note));
  assert.ok(/实测回执/.test(note));
  assert.ok(/status 保持 draft/.test(note));
  assert.ok(/不可判过/.test(note));
  assert.equal(f.switched_at, "2026-12-28");
  assert.equal(f.disposition, "retain_balances");
  assert.equal(f.from_template, "crossborder");
  assert.equal(f.to_template, "restaurant");

  const mappings = mappingsFixture().templates;
  // 三套模板与映射 fixture 同源：科目编码/名称/maps_to 逐项一致
  for (const templateId of ["crossborder", "restaurant", "warehousing"]) {
    const tpl = INDUSTRY_TEMPLATES[templateId];
    const mapped = mappings[templateId];
    assert.equal(tpl.version, mapped.version);
    assert.equal(tpl.label, mapped.label);
    assert.deepEqual(
      tpl.accounts.map((a) => ({ code: a.code, name_zh: a.name_zh, maps_to: a.maps_to })),
      mapped.accounts.map((a) => ({ code: a.code, name_zh: a.name_zh, maps_to: a.maps_to })),
    );
  }
  assert.deepEqual(
    f.expected_before.account_codes,
    INDUSTRY_TEMPLATES.crossborder.accounts.map((a) => a.code),
  );
  assert.deepEqual(
    f.expected_after_switch.account_codes,
    INDUSTRY_TEMPLATES.restaurant.accounts.map((a) => a.code),
  );
  for (const action of ACTIONS) {
    const tplRule = INDUSTRY_TEMPLATES.restaurant.postingRules[action];
    const exp = f.expected_after_switch.posting_rules[action];
    assert.equal(exp.debit, tplRule.debit);
    assert.equal(exp.credit, tplRule.credit);
    const debitAcc = INDUSTRY_TEMPLATES.restaurant.accounts.find((a) => a.code === tplRule.debit);
    const creditAcc = INDUSTRY_TEMPLATES.restaurant.accounts.find((a) => a.code === tplRule.credit);
    assert.equal(exp.debit_maps_to, debitAcc.maps_to);
    assert.equal(exp.credit_maps_to, creditAcc.maps_to);
  }
  // 历史分录：跨境模板科目、日期早于切换日、借贷平衡
  const crossborderCodes = new Set(INDUSTRY_TEMPLATES.crossborder.accounts.map((a) => a.code));
  for (const entry of f.historical_entries) {
    assert.ok(entry.date < f.switched_at, `历史分录 ${entry.id} 日期不早于切换日`);
    assert.equal(entry.template, "crossborder");
    let debit = 0;
    let credit = 0;
    for (const line of entry.lines) {
      assert.ok(crossborderCodes.has(line.accountCode), `历史分录 ${entry.id} 科目 ${line.accountCode} 不在跨境模板`);
      if (line.direction === "debit") debit += Math.round(Number(line.amount) * 100);
      else credit += Math.round(Number(line.amount) * 100);
    }
    assert.equal(debit, credit, `历史分录 ${entry.id} 借贷不平衡`);
  }
});

test("模板展开与初始化 fail-closed：未知模板/坏模板/重复租户/缺日期/非法币种均不写 store", () => {
  const f = fixture();
  const store = { tenants: {} };
  expectCode(() => initializeTenantFromTemplate(store, f.demo_tenant, "manufacturing", { initializedAt: f.initialized_at }), "UNKNOWN_TEMPLATE");
  expectCode(() => initializeTenantFromTemplate(store, f.demo_tenant, f.from_template, {}), "INITIALIZED_AT_REQUIRED");
  expectCode(() => initializeTenantFromTemplate(store, f.demo_tenant, f.from_template, { initializedAt: "2026-02-30" }), "INVALID_DATE");
  expectCode(() => initializeTenantFromTemplate(store, f.demo_tenant, f.from_template, { initializedAt: f.initialized_at, currency: "cny" }), "INVALID_CURRENCY");
  expectCode(() => initializeTenantFromTemplate(store, "Bad-Tenant", f.from_template, { initializedAt: f.initialized_at }), "INVALID_TENANT");
  assert.deepEqual(store.tenants, {});

  initializeTenantFromTemplate(store, f.demo_tenant, f.from_template, { initializedAt: f.initialized_at });
  const snapshot = JSON.stringify(store);
  expectCode(() => initializeTenantFromTemplate(store, f.demo_tenant, f.from_template, { initializedAt: f.initialized_at }), "TENANT_EXISTS");
  assert.equal(JSON.stringify(store), snapshot);

  const badRule = structuredClone(INDUSTRY_TEMPLATES.restaurant);
  delete badRule.postingRules["inventory.outbound"];
  expectCode(
    () => buildTemplateChart("restaurant", { templates: { restaurant: badRule } }),
    "TEMPLATE_RULE_MISSING",
  );
  const badTarget = structuredClone(INDUSTRY_TEMPLATES.restaurant);
  badTarget.accounts[0].maps_to = "9999";
  expectCode(
    () => buildTemplateChart("restaurant", { templates: { restaurant: badTarget } }),
    "TEMPLATE_MAPPING_UNKNOWN_TARGET",
  );
  const badRuleAccount = structuredClone(INDUSTRY_TEMPLATES.restaurant);
  badRuleAccount.postingRules["order.placed"].debit = "X-9999";
  expectCode(
    () => buildTemplateChart("restaurant", { templates: { restaurant: badRuleAccount } }),
    "TEMPLATE_RULE_UNKNOWN_ACCOUNT",
  );

  const chart = buildTemplateChart("restaurant");
  const pureCodes = new Set(chart.accounts.map((a) => a.code));
  for (const rule of chart.posting_rules) {
    assert.ok(pureCodes.has(rule.debit) && pureCodes.has(rule.credit));
  }
});