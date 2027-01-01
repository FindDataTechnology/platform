import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ErpCreditError,
  assertCreditOrderAllowed,
  checkCreditOrder,
  evaluateCreditPosition,
  formatAmount,
} from "../lib/erp-credit-exposure.js";

const domains = () =>
  JSON.parse(readFileSync(new URL("../web/public/domains.json", import.meta.url), "utf8"));
const acmeCredit = () => {
  const erp = (domains().domains ?? []).find((d) => d?.id === "erp");
  const payload = JSON.parse(erp.demo.expected.zh);
  return payload.credit;
};

const expectCode = (fn, code) => {
  assert.throws(fn, (err) => err instanceof ErpCreditError && err.code === code);
};

test("acc-erp-8 acme 额度位：额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50 自洽", () => {
  const position = evaluateCreditPosition(acmeCredit(), { customerId: "acme" });
  assert.equal(position.schema, "erp-credit-exposure/v1");
  assert.equal(position.customer_id, "acme");
  assert.equal(position.currency, "CNY");
  assert.equal(position.limit, "100000.00");
  assert.equal(position.ar_balance, "0.00");
  assert.equal(position.reserved, "7.50");
  assert.equal(position.available, "99992.50");
  assert.equal(position.recomputed_available, "99992.50");
  assert.equal(position.consistent, true);
  assert.equal(position.verdict, "自洽");
  assert.deepEqual(position.differences, []);
  assert.equal(position.formula, "available = limit − ar_balance − reserved");
  assert.match(position.summary, /额度 100000\.00 \/ AR 0\.00 \/ 占用 7\.50 \/ 可用 99992\.50/);
});

test("evaluateCreditPosition 读数与口径不一致时逐字段报差异，不以读数冒充重算", () => {
  const credit = acmeCredit();
  const drifted = evaluateCreditPosition({ ...credit, available: "99992.49" });
  assert.equal(drifted.consistent, false);
  assert.equal(drifted.verdict, "不自洽");
  assert.equal(drifted.available, "99992.49");
  assert.equal(drifted.recomputed_available, "99992.50");
  assert.equal(drifted.differences.length, 1);
  assert.deepEqual(drifted.differences[0], {
    field: "available",
    reported: "99992.49",
    recomputed: "99992.50",
    delta: "0.01",
    formula: "available = limit − ar_balance − reserved",
  });
});

test("evaluateCreditPosition 支持 AR 非零 / 负数可用，并接受 camelCase 别名", () => {
  const pos = evaluateCreditPosition({
    limit: 1000,
    arBalance: "300.10",
    reserved: "200.20",
    available: "499.70",
  });
  assert.equal(pos.limit, "1000.00");
  assert.equal(pos.ar_balance, "300.10");
  assert.equal(pos.reserved, "200.20");
  assert.equal(pos.available, "499.70");
  assert.equal(pos.consistent, true);

  // 已超额度：可用为负仍按口径自洽
  const over = evaluateCreditPosition({
    limit: "100",
    ar_balance: "150",
    reserved: "10",
    available: "-60",
  });
  assert.equal(over.consistent, true);
  assert.equal(over.available, "-60.00");
  assert.equal(over.recomputed_available, "-60.00");
});

test("evaluateCreditPosition 缺字段 / 非法金额 / 负额度 fail-closed", () => {
  expectCode(() => evaluateCreditPosition(null), "INVALID_CREDIT");
  expectCode(() => evaluateCreditPosition([]), "INVALID_CREDIT");
  expectCode(() => evaluateCreditPosition({ limit: "100", ar_balance: "0", reserved: "0" }), "INVALID_CREDIT");
  expectCode(() => evaluateCreditPosition({ ...acmeCredit(), limit: "abc" }), "INVALID_AMOUNT");
  expectCode(() => evaluateCreditPosition({ ...acmeCredit(), limit: Number.NaN }), "INVALID_AMOUNT");
  expectCode(() => evaluateCreditPosition({ ...acmeCredit(), reserved: "-1" }), "INVALID_CREDIT");
  expectCode(() => evaluateCreditPosition({ ...acmeCredit(), limit: "-1" }), "INVALID_CREDIT");
  expectCode(() => evaluateCreditPosition({ ...acmeCredit(), available: "1.1234567" }), "INVALID_AMOUNT");
});

test("acc-erp-9 超额度新单：AR + 占用 + 新单 > 额度 → 明确报超额度并给出缺口额", () => {
  const position = evaluateCreditPosition(acmeCredit(), { customerId: "acme" });
  const decision = checkCreditOrder(position, "99993.00");
  assert.equal(decision.schema, "erp-credit-order-check/v1");
  assert.equal(decision.decision, "reject");
  assert.equal(decision.allowed, false);
  assert.equal(decision.exceeded, true);
  assert.equal(decision.code, "CREDIT_EXCEEDED");
  assert.equal(decision.limit, "100000.00");
  assert.equal(decision.ar_balance, "0.00");
  assert.equal(decision.reserved, "7.50");
  assert.equal(decision.available, "99992.50");
  assert.equal(decision.requested, "99993.00");
  assert.equal(decision.exposure_before, "7.50");
  assert.equal(decision.exposure_after, "100000.50");
  assert.equal(decision.gap, "0.50");
  assert.equal(decision.remaining_after, "0.00");
  assert.match(decision.message, /超额度/);
  assert.match(decision.message, /缺口 0\.50/);
  assert.match(decision.message, /AR 0\.00 \+ 占用 7\.50 \+ 新单 99993\.00 = 100000\.50 > 额度 100000\.00/);
  assert.equal(decision.breakdown.gap, "0.50");
});

test("acc-erp-9 边界与额度内放行：可用恰好用尽允许，超出 0.01 拒绝", () => {
  const position = evaluateCreditPosition(acmeCredit());

  const exact = checkCreditOrder(position, "99992.50");
  assert.equal(exact.decision, "allow");
  assert.equal(exact.allowed, true);
  assert.equal(exact.exceeded, false);
  assert.equal(exact.code, null);
  assert.equal(exact.gap, "0.00");
  assert.equal(exact.remaining_after, "0.00");
  assert.match(exact.message, /额度内/);

  const small = checkCreditOrder(position, "1000.00");
  assert.equal(small.allowed, true);
  assert.equal(small.remaining_after, "98992.50");
  assert.equal(small.exposure_after, "1007.50");

  const oneCentOver = checkCreditOrder(position, "99992.51");
  assert.equal(oneCentOver.decision, "reject");
  assert.equal(oneCentOver.code, "CREDIT_EXCEEDED");
  assert.equal(oneCentOver.gap, "0.01");
  assert.match(oneCentOver.message, /缺口 0\.01/);
});

test("AR 与占用同时计入敞口：AR 300 + 占用 200 + 新单 500.01 > 额度 1000 → 缺口 0.01", () => {
  const raw = { limit: "1000", ar_balance: "300", reserved: "200", available: "500" };
  // 原始额度读数直接传入也能判（内部按同一口径重算校验）
  const reject = checkCreditOrder(raw, "500.01");
  assert.equal(reject.decision, "reject");
  assert.equal(reject.code, "CREDIT_EXCEEDED");
  assert.equal(reject.exposure_before, "500.00");
  assert.equal(reject.exposure_after, "1000.01");
  assert.equal(reject.gap, "0.01");

  const allow = checkCreditOrder(raw, "500");
  assert.equal(allow.decision, "allow");
  assert.equal(allow.remaining_after, "0.00");
});

test("已超额度（可用为负）时任何正数新单都拒绝，缺口含既有超额", () => {
  const position = evaluateCreditPosition({
    limit: "100",
    ar_balance: "150",
    reserved: "10",
    available: "-60",
  });
  const decision = checkCreditOrder(position, "1.00");
  assert.equal(decision.decision, "reject");
  assert.equal(decision.gap, "61.00");
  assert.equal(decision.exposure_after, "161.00");
  assert.match(decision.message, /缺口 61\.00/);
});

test("checkCreditOrder 不自洽额度位 / 非法新单金额 fail-closed（不静默放行）", () => {
  const drifted = evaluateCreditPosition({ ...acmeCredit(), available: "99999.00" });
  expectCode(() => checkCreditOrder(drifted, "1.00"), "INCONSISTENT_EXPOSURE");
  expectCode(
    () => checkCreditOrder({ ...acmeCredit(), available: "99999.00" }, "1.00"),
    "INCONSISTENT_EXPOSURE",
  );
  const position = evaluateCreditPosition(acmeCredit());
  expectCode(() => checkCreditOrder(position, "0"), "INVALID_AMOUNT");
  expectCode(() => checkCreditOrder(position, "-1"), "INVALID_AMOUNT");
  expectCode(() => checkCreditOrder(position, ""), "INVALID_AMOUNT");
  expectCode(() => checkCreditOrder(position, "abc"), "INVALID_AMOUNT");
  expectCode(() => checkCreditOrder(position, Number.POSITIVE_INFINITY), "INVALID_AMOUNT");
});

test("assertCreditOrderAllowed：超额度抛 ErpCreditError(CREDIT_EXCEEDED) 带缺口额，额度内返回放行", () => {
  const position = evaluateCreditPosition(acmeCredit(), { customerId: "acme" });
  assert.throws(
    () => assertCreditOrderAllowed(position, "99993.00"),
    (err) => {
      assert.ok(err instanceof ErpCreditError);
      assert.equal(err.code, "CREDIT_EXCEEDED");
      assert.equal(err.detail.gap, "0.50");
      assert.equal(err.detail.limit, "100000.00");
      assert.equal(err.detail.ar_balance, "0.00");
      assert.equal(err.detail.reserved, "7.50");
      assert.equal(err.detail.available, "99992.50");
      assert.equal(err.detail.requested, "99993.00");
      assert.equal(err.detail.decision, "reject");
      assert.match(err.message, /超额度/);
      assert.match(err.message, /缺口 0\.50/);
      return true;
    },
  );
  const ok = assertCreditOrderAllowed(position, "100.00");
  assert.equal(ok.decision, "allow");
  assert.equal(ok.remaining_after, "99892.50");
});

test("formatAmount 精度：微元无损、负数与尾零规范", () => {
  assert.equal(formatAmount(0n), "0.00");
  assert.equal(formatAmount(1_000_000n), "1.00");
  assert.equal(formatAmount(7_500_000n), "7.50");
  assert.equal(formatAmount(99_992_500_000n), "99992.50");
  assert.equal(formatAmount(-60_000_000n), "-60.00");
  assert.equal(formatAmount(500_000n), "0.50");
});