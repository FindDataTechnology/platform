import assert from "node:assert/strict";
import test from "node:test";
import {
  DOMAIN_PRESETS,
  LifecycleError,
  createTransactionLifecycle,
  reconcileLedger,
} from "./transaction-lifecycle.js";

const clock = () => "2026-12-31T00:00:00Z";

test("ecommerce：状态机合法迁移与非法迁移被拒", () => {
  const svc = createTransactionLifecycle({ domain: "ecommerce", now: clock });
  const tx = svc.create({ amount: 100, idempotencyKey: "ec-create-1" });
  assert.equal(tx.state, "pending_payment");
  assert.equal(svc.transition(tx.id, "paid").state, "paid");
  assert.equal(svc.transition(tx.id, "shipped").state, "shipped");
  assert.equal(svc.transition(tx.id, "delivered").state, "delivered");
  assert.throws(
    () => svc.transition(tx.id, "pending_payment"),
    (e) => e instanceof LifecycleError && e.code === "ILLEGAL_TRANSITION" && e.from === "delivered" && e.to === "pending_payment",
  );
  assert.equal(svc.get(tx.id).state, "delivered");
});

test("ecommerce：幂等提交不重复建单/记账，取消幂等", () => {
  const svc = createTransactionLifecycle({ domain: "ecommerce", now: clock });
  const a = svc.create({ amount: 88, idempotencyKey: "ec-idem-1" });
  const b = svc.create({ amount: 88, idempotencyKey: "ec-idem-1" });
  assert.equal(b.id, a.id);
  assert.equal(b.replayed, true);
  assert.equal(svc.list().length, 1);
  assert.equal(svc.ledgerEntries().length, 1);
  assert.throws(
    () => svc.create({ amount: 99, idempotencyKey: "ec-idem-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT",
  );
  const cancelled = svc.cancel(a.id, { idempotencyKey: "ec-cancel-1" });
  assert.equal(cancelled.state, "cancelled");
  const replay = svc.cancel(a.id, { idempotencyKey: "ec-cancel-1" });
  assert.equal(replay.replayed, true);
  assert.equal(svc.ledgerEntries().length, 2);
  assert.equal(svc.reconcile().ok, true);
});

test("ecommerce：售后退款路径幂等，重复退款不重复冲账", () => {
  const svc = createTransactionLifecycle({ domain: "ecommerce", now: clock });
  const tx = svc.create({ amount: 120, idempotencyKey: "ec-refund-create" });
  svc.transition(tx.id, "paid", { event: "payment_callback" });
  const first = svc.afterSales(tx.id, { idempotencyKey: "ec-refund-1", reason: "退款" });
  assert.equal(first.state, "refunded");
  assert.deepEqual(first.history.map((h) => h.to), ["pending_payment", "paid", "refunding", "refunded"]);
  const replay = svc.afterSales(tx.id, { idempotencyKey: "ec-refund-1", reason: "退款" });
  assert.equal(replay.replayed, true);
  assert.equal(svc.ledgerEntries().filter((e) => e.kind === "reversal").length, 1);
  assert.equal(svc.reconcile().ok, true);
  assert.throws(
    () => svc.afterSales(tx.id, { idempotencyKey: "ec-refund-new" }),
    (e) => e.code === "ILLEGAL_TRANSITION",
  );
});

test("erp：过账→履约→红冲售后与幂等", () => {
  const svc = createTransactionLifecycle({ domain: "erp", now: clock });
  const tx = svc.create({ amount: 500, idempotencyKey: "erp-create-1" });
  assert.equal(svc.create({ amount: 500, idempotencyKey: "erp-create-1" }).replayed, true);
  svc.transition(tx.id, "posted", { event: "post" });
  svc.transition(tx.id, "fulfilled", { event: "fulfill" });
  assert.throws(
    () => svc.transition(tx.id, "draft"),
    (e) => e.code === "ILLEGAL_TRANSITION",
  );
  const credited = svc.afterSales(tx.id, { idempotencyKey: "erp-credit-1", reason: "红冲冲销" });
  assert.equal(credited.state, "credited");
  const replay = svc.afterSales(tx.id, { idempotencyKey: "erp-credit-1", reason: "红冲冲销" });
  assert.equal(replay.replayed, true);
  assert.equal(svc.ledgerEntries().filter((e) => e.kind === "reversal").length, 1);
  assert.equal(svc.reconcile().ok, true);
});

test("commitment-market：赔偿/撤销售后、幂等与对账", () => {
  const svc = createTransactionLifecycle({ domain: "commitment", now: clock });
  const tx = svc.create({ amount: 300, idempotencyKey: "cm-create-1" });
  assert.equal(svc.transition(tx.id, "awarded").state, "awarded");
  assert.equal(svc.afterSales(tx.id, { idempotencyKey: "cm-refund-1", reason: "退款/撤销售后" }).state, "refunded");
  assert.equal(svc.afterSales(tx.id, { idempotencyKey: "cm-refund-1" }).replayed, true);
  assert.equal(svc.reconcile().ok, true);

  const tx2 = svc.create({ amount: 50, idempotencyKey: "cm-create-2" });
  assert.equal(svc.cancel(tx2.id, { idempotencyKey: "cm-cancel-2" }).state, "cancelled");
  assert.equal(svc.cancel(tx2.id, { idempotencyKey: "cm-cancel-2" }).replayed, true);
  assert.equal(svc.reconcile().ok, true);
});

test("非法迁移不写账本，所有领域对账自洽", () => {
  for (const domain of Object.keys(DOMAIN_PRESETS)) {
    const svc = createTransactionLifecycle({ domain, now: clock });
    const tx = svc.create({ amount: 10, idempotencyKey: `${domain}-x` });
    const before = svc.ledgerEntries().length;
    assert.throws(() => svc.transition(tx.id, "not-a-state"), (e) => e.code === "ILLEGAL_TRANSITION");
    assert.equal(svc.ledgerEntries().length, before);
    const r = svc.reconcile();
    assert.equal(r.ok, true);
    assert.equal(r.checked, 1);
  }
});

test("reconcileLedger：漏记/篡改/孤立分录进差异清单", () => {
  const txs = [{ id: "tx-1", amount: 100, state: "paid", zero_balance_states: ["cancelled", "refunded", "credited"] }];
  const good = reconcileLedger(txs, [{ transaction_id: "tx-1", kind: "charge", amount: 100 }]);
  assert.equal(good.ok, true);
  const missing = reconcileLedger(txs, []);
  assert.equal(missing.ok, false);
  assert.equal(missing.differences[0].reason, "balance_mismatch");
  assert.equal(missing.differences[0].delta, -100);
  const orphan = reconcileLedger(txs, [
    { transaction_id: "tx-1", kind: "charge", amount: 100 },
    { transaction_id: "tx-ghost", kind: "charge", amount: 7 },
  ]);
  assert.equal(orphan.ok, false);
  assert.equal(orphan.differences[0].reason, "orphan_ledger_entries");
  assert.equal(orphan.differences[0].transaction_id, "tx-ghost");
});
