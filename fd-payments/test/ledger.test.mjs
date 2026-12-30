// 账本不变式：幂等重放 = 同一个结果；键冲突 = 拒绝；扣成负数 = 拒绝；
// 挂账只允许 split-credit，兑现才进余额。
//
// Run: node --test fd-payments/test/ledger.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLedger } from "../src/ledger.js";
import { createMemoryStore } from "../src/store/memory.js";
import { LEDGER_FIELDS, PRODUCTION_DDL } from "../src/schema.js";

const ledgerOf = () => {
  const store = createMemoryStore();
  return { store, ledger: createLedger({ store }) };
};

const expectCode = (promise, code) => assert.rejects(promise, (error) => error.code === code);

describe("幂等：同一把钥匙只开一次", () => {
  it("重放返回同一笔 entry、同一个 balance_after，余额不动", async () => {
    const { store, ledger } = ledgerOf();
    const first = await ledger.credit({
      owner: "alice",
      amount: 10_00,
      dimension: "topup:epay",
      ref: "ord_1",
      idempotencyKey: "topup:ord_1",
    });
    assert.equal(first.replayed, false);
    assert.equal(first.balance, 10_00);
    assert.equal(first.entry.kind, "recharge");
    assert.equal(first.entry.direction, "credit");
    assert.equal(first.entry.status, "delivered");
    assert.equal(first.entry.idempotency_key, "topup:ord_1");

    const replay = await ledger.credit({
      owner: "alice",
      amount: 10_00,
      dimension: "topup:epay",
      ref: "ord_1",
      idempotencyKey: "topup:ord_1",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.entry.id, first.entry.id, "重放必须是同一行，不是新行");
    assert.equal(replay.balance, 10_00, "重放返回当时的余额快照");
    assert.equal((await store.getWallet("alice")).balance, 10_00);
    assert.equal((await store.listLedger("alice")).length, 1);
  });

  it("后续有别的流水时，重放仍返回第一次的 balance_after（响应逐字段相同）", async () => {
    const { store, ledger } = ledgerOf();
    const first = await ledger.credit({ owner: "alice", amount: 10_00, idempotencyKey: "c1" });
    await ledger.debit({ owner: "alice", amount: 3_00, idempotencyKey: "d1" });
    const replay = await ledger.credit({ owner: "alice", amount: 10_00, idempotencyKey: "c1" });
    assert.equal(replay.entry.id, first.entry.id);
    assert.equal(replay.balance, 10_00, "不是今天的 7.00");
    assert.equal((await store.getWallet("alice")).balance, 7_00);
    assert.equal((await store.listLedger("alice")).length, 2);
  });

  it("同一把钥匙换个金额 ⇒ idempotency-conflict，不写第二行", async () => {
    const { store, ledger } = ledgerOf();
    await ledger.credit({ owner: "alice", amount: 10_00, idempotencyKey: "same-key" });
    await expectCode(ledger.credit({ owner: "alice", amount: 99_00, idempotencyKey: "same-key" }), "idempotency-conflict");
    assert.equal((await store.listLedger("alice")).length, 1);
    assert.equal((await store.getWallet("alice")).balance, 10_00);
  });

  it("同一把钥匙换归属（owner 不同）也拒", async () => {
    const { ledger } = ledgerOf();
    await ledger.credit({ owner: "alice", amount: 1_00, idempotencyKey: "cross-owner" });
    await expectCode(ledger.credit({ owner: "bob", amount: 1_00, idempotencyKey: "cross-owner" }), "idempotency-conflict");
  });
});

describe("扣减：不允许负余额", () => {
  it("余额不足 ⇒ insufficient-balance，余额与账本都不动", async () => {
    const { store, ledger } = ledgerOf();
    await ledger.credit({ owner: "alice", amount: 5_00, idempotencyKey: "c1" });
    await expectCode(ledger.debit({ owner: "alice", amount: 6_00, idempotencyKey: "d1" }), "insufficient-balance");
    assert.equal((await store.getWallet("alice")).balance, 5_00);
    assert.equal((await store.listLedger("alice")).length, 1);
  });

  it("恰好扣完是允许的（余额 0，不是负数）", async () => {
    const { ledger } = ledgerOf();
    await ledger.credit({ owner: "alice", amount: 5_00, idempotencyKey: "c1" });
    const out = await ledger.debit({ owner: "alice", amount: 5_00, idempotencyKey: "d1" });
    assert.equal(out.balance, 0);
  });
});

describe("调用纪律：金额与幂等键", () => {
  it("0 / 负数 / 小数金额一律拒绝", async () => {
    const { ledger } = ledgerOf();
    await expectCode(ledger.credit({ owner: "alice", amount: 0, idempotencyKey: "k0" }), "invalid-amount");
    await expectCode(ledger.credit({ owner: "alice", amount: -1, idempotencyKey: "k1" }), "invalid-amount");
    await expectCode(ledger.credit({ owner: "alice", amount: 1.5, idempotencyKey: "k2" }), "invalid-amount");
  });

  it("没有幂等键的写直接拒绝（钱不接受无键操作）", async () => {
    const { ledger } = ledgerOf();
    await expectCode(ledger.credit({ owner: "alice", amount: 1_00 }), "invalid-argument");
    await expectCode(ledger.debit({ owner: "alice", amount: 1_00, idempotencyKey: "" }), "invalid-argument");
  });
});

describe("分账挂账：供应商应收兑现才进余额", () => {
  it("pending 的 split-credit 不进余额，兑现后进余额且重复兑现 no-op", async () => {
    const { store, ledger } = ledgerOf();
    const pending = await ledger.splitCredit({
      owner: "supplier",
      amount: 7_00,
      dimension: "market:S1:supplier",
      idempotencyKey: "mkt:S1:supplier",
      deliver: false,
    });
    assert.equal(pending.entry.status, "pending");
    assert.equal(pending.balance, null, "挂账行没有余额快照");
    assert.equal((await store.getWallet("supplier"))?.balance ?? 0, 0);

    const settled = await ledger.settleSplitCredit({ idempotencyKey: "mkt:S1:supplier" });
    assert.equal(settled.entry.status, "delivered");
    assert.equal(settled.balance, 7_00);
    assert.equal((await store.getWallet("supplier")).balance, 7_00);

    const again = await ledger.settleSplitCredit({ idempotencyKey: "mkt:S1:supplier" });
    assert.equal(again.replayed, true);
    assert.equal(again.balance, 7_00);
    assert.equal((await store.getWallet("supplier")).balance, 7_00, "重复兑现不能加两次");
  });

  it("store 层拒绝 pending 的 recharge / consume（不只靠上层自觉）", async () => {
    const { store } = ledgerOf();
    await expectCode(
      store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 1_00, status: "pending", idempotency_key: "p1" }),
      "invalid-argument",
    );
  });
});

describe("行形状 = 生产 DDL（内存多一列 / 生产少一列都是账务事故）", () => {
  it("同一 id 换了幂等键 ⇒ idempotency-conflict，不得静默覆盖旧行", async () => {
    // 生产 DDL 里 id 是主键、idempotency_key 是另一条唯一约束：两者撞车都必须拒。
    // 旧内存实现直接 `state.ledger.set(draft.id, draft)`，第二笔用同一 id 会覆盖
    // 第一笔，且 `ledgerByIdem` 里 k1 仍指向那行被覆盖后的内容——两笔钱合成一笔，
    // 重放 k1 会返回 k2 的金额。Postgres 适配器已按主键冲突报
    // idempotency-conflict（test/postgres-store.test.mjs 有对应用例），这里钉住
    // 内存实现的同一条契约。
    const { store, ledger } = ledgerOf();
    const first = await store.appendLedger({
      id: "led_same",
      owner: "alice",
      kind: "recharge",
      direction: "credit",
      amount: 10_00,
      idempotency_key: "k1",
    });
    assert.equal(first.created, true);
    await expectCode(
      store.appendLedger({
        id: "led_same",
        owner: "alice",
        kind: "recharge",
        direction: "credit",
        amount: 20_00,
        idempotency_key: "k2",
      }),
      "idempotency-conflict",
    );

    // 第一笔必须原样还在：不是被第二笔覆盖成 20.00。
    const byKey = await store.findLedgerByIdempotencyKey("k1");
    assert.equal(byKey.id, "led_same");
    assert.equal(byKey.amount, 10_00);
    assert.equal(byKey.idempotency_key, "k1");
    assert.equal(await store.findLedgerByIdempotencyKey("k2"), null, "被拒的键不得留下映射");
    assert.equal((await store.getWallet("alice")).balance, 10_00, "被拒的那笔不得改余额");

    // 同一 id 同一幂等键仍是普通重放（不是冲突）。
    const replay = await store.appendLedger({
      id: "led_same",
      owner: "alice",
      kind: "recharge",
      direction: "credit",
      amount: 10_00,
      idempotency_key: "k1",
    });
    assert.equal(replay.created, false);
    assert.equal(replay.entry.amount, 10_00);
    assert.equal((await ledger.read("alice")).entries.length, 1);
  });

  it("metadata 随流水落库并原样回读", async () => {
    const { store, ledger } = ledgerOf();
    await ledger.credit({
      owner: "alice",
      amount: 1_00,
      idempotencyKey: "md-1",
      metadata: { channel: "epay", trade_no: "T-1" },
    });
    const [entry] = await store.listLedger("alice");
    assert.deepEqual(entry.metadata, { channel: "epay", trade_no: "T-1" });
  });

  it("LEDGER_FIELDS 的每一列在真实账本行里都存在", async () => {
    const { store, ledger } = ledgerOf();
    await ledger.splitCredit({ owner: "s", amount: 1_00, dimension: "pack:p1", idempotencyKey: "shape-1", deliver: false });
    const [entry] = await store.listLedger("s");
    for (const field of LEDGER_FIELDS) assert.ok(field in entry, `账本行缺列：${field}`);
  });

  it("metadata 也在生产 DDL 里（照 DDL 建的适配器不会把它丢掉）", () => {
    assert.ok(LEDGER_FIELDS.includes("metadata"), "LEDGER_FIELDS 必须声明 metadata");
    assert.match(PRODUCTION_DDL, /metadata\s+JSONB NOT NULL DEFAULT '\{\}'::jsonb/, "ledger 表必须声明 metadata JSONB");
  });

  it("metadata 不参与幂等身份：同键同金额换 metadata 仍是重放，不是第二笔", async () => {
    const { store, ledger } = ledgerOf();
    const first = await ledger.credit({ owner: "alice", amount: 5_00, idempotencyKey: "md-2", metadata: { note: "a" } });
    const replay = await ledger.credit({ owner: "alice", amount: 5_00, idempotencyKey: "md-2", metadata: { note: "b" } });
    assert.equal(replay.replayed, true);
    assert.equal(replay.balance, first.balance);
    assert.equal(replay.entry.metadata.note, "a", "重放返回第一次的行，不覆盖载荷");
    assert.equal((await store.getWallet("alice")).balance, 5_00);
    assert.equal((await store.listLedger("alice")).length, 1);
  });
});
