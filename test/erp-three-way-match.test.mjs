import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ACTIONS,
  ErpQueryError,
  INDUSTRY_TEMPLATES,
  formatAmount,
  postBusinessEvent,
  reconcileThreeWay,
} from "../lib/erp-three-way-match.js";

const fixture = (rel) => JSON.parse(readFileSync(new URL(`./fixtures/erp/${rel}`, import.meta.url), "utf8"));

test("acc-erp-3 不平衡演示租户：输出三方对照与逐条差异清单", () => {
  const tenants = fixture("three-way-demo-tenants.json").tenants;
  const result = reconcileThreeWay(tenants.unbalanced);

  assert.equal(result.schema, "erp-three-way-match/v1");
  assert.equal(result.currency, "USD");
  assert.equal(result.threeWay.orderAmount, "490.00");
  assert.equal(result.threeWay.receivedAmount, "840.00");
  assert.equal(result.threeWay.inventoryChangeValue, "430.00");
  assert.equal(result.threeWay.difference.orderVsReceived, "-350.00");
  assert.equal(result.threeWay.difference.orderVsInventory, "60.00");

  assert.deepEqual(
    result.comparison.map((row) => [row.side, row.label, row.amount, row.count]),
    [
      ["orders", "订单金额", "490.00", 4],
      ["payments", "已收", "840.00", 3],
      ["inventory", "库存变动价值", "430.00", 3],
    ],
  );

  assert.equal(result.diffCount, 5);
  assert.equal(result.verdict, "有差异");
  assert.doesNotMatch(result.summary, /对平/);

  const kinds = result.differences.reduce((acc, d) => {
    acc[d.kind] = (acc[d.kind] ?? 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(kinds, { amount_mismatch: 1, missing_in_right: 3, extra_in_right: 1 });

  const amountMismatch = result.differences.find((d) => d.kind === "amount_mismatch");
  assert.equal(amountMismatch.orderId, "DEMO-O-2002");
  assert.deepEqual(amountMismatch.refs, { orderId: "DEMO-O-2002", paymentIds: ["DEMO-P-2002"] });
  assert.equal(amountMismatch.amounts.delta, "10.00");

  const extra = result.differences.find((d) => d.kind === "extra_in_right");
  assert.equal(extra.pair, "order-payments");
  assert.deepEqual(extra.refs.paymentIds, ["DEMO-P-2999"]);

  // 每条差异必须带双侧/关联原始单号引用（对账纪律：可逐条追溯）
  for (const diff of result.differences) {
    assert.ok(diff.refs && diff.refs.orderId !== undefined, `diff ${diff.kind} 缺 orderId 引用`);
    assert.ok(diff.message && diff.message.length > 0);
  }
  const missingInventory = result.differences.find((d) => d.pair === "order-inventory");
  assert.equal(missingInventory.kind, "missing_in_right");
  assert.equal(missingInventory.orderId, "DEMO-O-2004");
});

test("acc-erp-3 平衡租户：差异为 0 明确报「对平」", () => {
  const tenants = fixture("three-way-demo-tenants.json").tenants;
  const result = reconcileThreeWay(tenants.balanced);

  assert.equal(result.threeWay.orderAmount, "350.00");
  assert.equal(result.threeWay.receivedAmount, "350.00");
  assert.equal(result.threeWay.inventoryChangeValue, "350.00");
  assert.equal(result.threeWay.difference.orderVsReceived, "0.00");
  assert.equal(result.threeWay.difference.orderVsInventory, "0.00");
  assert.equal(result.diffCount, 0);
  assert.deepEqual(result.differences, []);
  assert.equal(result.verdict, "对平");
  assert.match(result.summary, /对平/);
});

test("acc-erp-3 空数据不冒充对平（无数据可区分于核对无误）", () => {
  const result = reconcileThreeWay({ id: "empty", template: "crossborder", orders: [], payments: [], inventoryMovements: [] });
  assert.equal(result.diffCount, 0);
  assert.equal(result.verdict, "无数据");
  assert.doesNotMatch(result.summary, /对平/);
});

test("acc-erp-3 状态不符与跨币种拒绝口径", () => {
  const statusResult = reconcileThreeWay({
    id: "t-status",
    template: "crossborder",
    currency: "CNY",
    orders: [{ id: "O-1", amount: "10.00", status: "posted" }],
    payments: [{ id: "P-1", orderId: "O-1", amount: "10.00", status: "pending" }],
    inventoryMovements: [{ id: "I-1", orderId: "O-1", value: "10.00", status: "posted" }],
  });
  assert.equal(statusResult.diffCount, 1);
  assert.equal(statusResult.differences[0].kind, "status_mismatch");
  assert.equal(statusResult.differences[0].pair, "order-payments");
  assert.equal(statusResult.verdict, "有差异");

  assert.throws(
    () =>
      reconcileThreeWay({
        id: "t-currency",
        template: "crossborder",
        currency: "CNY",
        orders: [{ id: "O-1", amount: "10.00", currency: "USD" }],
        payments: [],
        inventoryMovements: [],
      }),
    (err) => err instanceof ErpQueryError && err.code === "CURRENCY_MISMATCH",
  );
});

test("acc-erp-3 金额用精确十进制（0.10 + 0.20 = 0.30，无浮点误差）", () => {
  const result = reconcileThreeWay({
    id: "t-decimal",
    template: "restaurant",
    currency: "CNY",
    orders: [
      { id: "O-1", amount: "0.10" },
      { id: "O-2", amount: "0.20" },
    ],
    payments: [
      { id: "P-1", orderId: "O-1", amount: "0.10" },
      { id: "P-2", orderId: "O-2", amount: "0.20" },
    ],
    inventoryMovements: [
      { id: "I-1", orderId: "O-1", value: "0.10" },
      { id: "I-2", orderId: "O-2", value: "0.20" },
    ],
  });
  assert.equal(result.threeWay.orderAmount, "0.30");
  assert.equal(result.threeWay.receivedAmount, "0.30");
  assert.equal(result.verdict, "对平");
  assert.equal(formatAmount(-1_500_000n), "-1.50");
});

test("acc-erp-4 三套行业模板与仓外真实科目映射 fixture 对齐", () => {
  const mapped = fixture("industry-account-mappings.json");
  const source = mapped.source;
  assert.equal(source.repo, "fd-erp-vertical-templates");
  assert.match(source.commit, /^[0-9a-f]{40}$/);

  assert.deepEqual(Object.keys(INDUSTRY_TEMPLATES), ["crossborder", "restaurant", "warehousing"]);
  assert.deepEqual(
    Object.values(INDUSTRY_TEMPLATES).map((t) => t.label),
    ["跨境", "餐饮", "仓配"],
  );
  for (const [id, template] of Object.entries(INDUSTRY_TEMPLATES)) {
    const real = mapped.templates[id];
    assert.ok(real, `fixture 缺模板 ${id}`);
    assert.equal(template.label, real.label);
    assert.equal(template.vertical, real.vertical);
    assert.equal(template.version, real.version);
    assert.deepEqual(template.accounts, real.accounts);
    for (const action of ACTIONS) {
      const rule = template.postingRules[action];
      assert.ok(rule, `${id} 缺 ${action} 规则`);
      assert.ok(real.accounts.some((a) => a.code === rule.debit), `${id}.${action} 借方科目不在模板`);
      assert.ok(real.accounts.some((a) => a.code === rule.credit), `${id}.${action} 贷方科目不在模板`);
    }
  }
});

test("acc-erp-4 下单/收款/出入库任一动作自动生成平衡分录，科目映射随所选模板", () => {
  const creditByTemplate = {};
  const inboundDebitByTemplate = {};

  for (const [templateId, template] of Object.entries(INDUSTRY_TEMPLATES)) {
    const tenant = { id: `t-${templateId}`, template: templateId, currency: "CNY" };
    for (const action of ACTIONS) {
      const entry = postBusinessEvent(tenant, { action, amount: "123.45", ref: `REF-${action}` });
      assert.equal(entry.template, templateId);
      assert.equal(entry.templateLabel, template.label);
      assert.equal(entry.action, action);
      assert.equal(entry.balanced, true);
      assert.equal(entry.debitTotal, "123.45");
      assert.equal(entry.creditTotal, "123.45");
      assert.equal(entry.lines.length, 2);

      const [debit, credit] = entry.lines;
      assert.equal(debit.direction, "debit");
      assert.equal(credit.direction, "credit");
      assert.equal(debit.amount, "123.45");
      assert.equal(credit.amount, "123.45");

      const debitAccount = template.accounts.find((a) => a.code === debit.accountCode);
      const creditAccount = template.accounts.find((a) => a.code === credit.accountCode);
      assert.ok(debitAccount, `${templateId}.${action} 借方科目 ${debit.accountCode} 不在所选模板科目表`);
      assert.ok(creditAccount, `${templateId}.${action} 贷方科目 ${credit.accountCode} 不在所选模板科目表`);
      assert.equal(debit.mapsTo, debitAccount.maps_to);
      assert.equal(credit.mapsTo, creditAccount.maps_to);

      if (action === "order.placed") creditByTemplate[templateId] = credit.accountCode;
      if (action === "inventory.inbound") inboundDebitByTemplate[templateId] = debit.accountCode;
    }
  }

  // 同一动作在三套模板落不同行业科目 —— 证明科目映射来自租户所选模板而非硬编码单套
  assert.deepEqual(creditByTemplate, { crossborder: "X-0001", restaurant: "R-0001", warehousing: "SC-0001" });
  assert.equal(new Set(Object.values(creditByTemplate)).size, 3);
  assert.deepEqual(inboundDebitByTemplate, { crossborder: "X-0007", restaurant: "K-1401", warehousing: "SC-0005" });
});

test("acc-erp-4 中文动作别名可触发，未知模板/动作/金额 fail-closed", () => {
  const tenant = { id: "t-cn", template: "restaurant", currency: "CNY" };
  assert.equal(postBusinessEvent(tenant, { action: "下单", amount: "10.00" }).action, "order.placed");
  assert.equal(postBusinessEvent(tenant, { action: "收款", amount: "10.00" }).action, "payment.received");
  assert.equal(postBusinessEvent(tenant, { action: "入库", amount: "10.00" }).action, "inventory.inbound");
  assert.equal(postBusinessEvent(tenant, { action: "出库", amount: "10.00" }).action, "inventory.outbound");

  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err instanceof ErpQueryError ? err.code : `unexpected:${err?.message}`;
    }
    return "no-throw";
  };
  assert.equal(codeOf(() => postBusinessEvent({ id: "t", template: "manufacturing" }, { action: "下单", amount: "1.00" })), "UNKNOWN_TEMPLATE");
  assert.equal(codeOf(() => postBusinessEvent({ id: "t", template: "crossborder" }, { action: "refund", amount: "1.00" })), "UNKNOWN_ACTION");
  assert.equal(codeOf(() => postBusinessEvent(tenant, { action: "下单", amount: "0" })), "INVALID_AMOUNT");
  assert.equal(codeOf(() => postBusinessEvent(tenant, { action: "下单", amount: "abc" })), "INVALID_AMOUNT");
});