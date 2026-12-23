// ── 收单状态机：下单意图 → 渠道 → 异步回调 → 幂等入账 ─────────────────────────
//
// 这是「钱从渠道进来」的唯一入口。四道门按顺序闸住，任何一道不过都不入账：
//
//   1. 渠道可用（未配置/资质缺失 ⇒ 明确不可用 + 原因，spec 6.1）；
//   2. 验签（渠道 adapter 用商户密钥算，失败 ⇒ bad-signature）；
//   3. 金额核对（回调金额必须**等于**下单意图，不等 ⇒ amount-mismatch）；
//   4. 幂等（订单 id = out_trade_no；已 credited 的回调直接返回同一结果）。
//
// 订单状态机（不可逆）：pending → notified → credited；failed/closed 终态不可再入账。
// CAS（transitionOrder(id, from, to)）让并发重放只有一个赢家；即便两个线程都往下走，
// 入账那一步仍由账本幂等键 `topup:<orderId>` 兜底——**一笔支付至多入账一次**。
//
// 入账事务里同时做三件事（outbox）：钱包入账 + 额度同步意图 + 订单转 credited。
// 事务提交之后才推网关：这就是「网关成功而钱包失败不可能」的代码级证明。
import { randomBytes } from "node:crypto";
import { assertMinor } from "./money.js";
import { paymentsError } from "./errors.js";
import { assertStoreShape } from "./store/contract.js";
import { normalizeGatewayUserId } from "./store/posting.js";

const defaultOrderId = () => `ord_${Date.now().toString(36)}_${randomBytes(5).toString("hex")}`;

const requireText = (value, label) => {
  if (typeof value !== "string" || value.trim() === "") {
    throw paymentsError("invalid-argument", `${label} 必须是非空字符串（收到 ${JSON.stringify(value)}）`);
  }
  return value;
};

export function createTopupService({
  store,
  ledger,
  bridge,
  channels,
  idFactory = defaultOrderId,
} = {}) {
  assertStoreShape(store);
  if (typeof ledger?.credit !== "function") throw paymentsError("invalid-argument", "topup 需要 ledger（含 credit）");
  if (typeof bridge?.intend !== "function" || typeof bridge?.attempt !== "function") {
    throw paymentsError("invalid-argument", "topup 需要 bridge（含 intend / attempt）");
  }
  if (typeof channels?.availability !== "function") throw paymentsError("invalid-argument", "topup 需要 channels 注册表");

  const audit = (row) => store.appendAudit(row);

  async function quotaView(ledgerKey) {
    const state = await bridge.stateFor(ledgerKey);
    if (state.status === "synced") return { status: "synced" };
    if (state.status === "pending") return { status: "pending", reason: state.reason, attempts: state.attempts };
    return { status: "absent", reason: state.reason };
  }

  /**
   * 重放认的是「同一个下单意图」，不只是同一个键：owner/amount/channel/gatewayUserId/payType 任一不同，
   * 把别人的订单（连同支付入口）交给调用方就是「付款进别人钱包」。
   * 与账本 idempotency-conflict 同一纪律：键复用而载荷不同 ⇒ 拒绝，不静默按旧值返回。
   */
  function assertIntentMatches(order, { owner, amount, channelName, gatewayUserId = null, payType = null }) {
    // 额度去向（gatewayUserId）与支付方式（payType）也是「同一个意图」的一部分：
    // 静默沿用旧单会让调用方以为钱会加到新网关账号、或以为换了支付方式——
    // 前者把额度推给错误的账户，后者给出一个不是本次请求的支付入口。
    if (
      order.owner !== owner ||
      order.amount !== amount ||
      order.channel !== channelName ||
      (order.gateway_user_id ?? null) !== (gatewayUserId ?? null) ||
      (order.pay_type ?? null) !== (payType ?? null)
    ) {
      throw paymentsError(
        "idempotency-conflict",
        `intentKey ${order.intent_key} 已用于另一笔下单意图（${order.owner}/${order.amount} 分/${order.channel}/gateway:${order.gateway_user_id ?? "-"}/type:${order.pay_type ?? "-"}），本次是 ${owner}/${amount} 分/${channelName}/gateway:${gatewayUserId ?? "-"}/type:${payType ?? "-"}`,
        {
          intentKey: order.intent_key,
          existing: {
            owner: order.owner,
            amount: order.amount,
            channel: order.channel,
            gatewayUserId: order.gateway_user_id ?? null,
            payType: order.pay_type ?? null,
          },
        },
      );
    }
  }

  /**
   * 下单意图。渠道不可用 ⇒ 不建单、不入账、返回可读原因（绝不假「待支付/已支付」）。
   * 同一 intentKey 重放 ⇒ 同一个订单、同一个支付入口（载荷须逐字段相同）。
   */
  async function createIntent({ owner, amount, channel, intentKey, gatewayUserId = null, payType = null, name = null } = {}) {
    requireText(owner, "owner");
    assertMinor(amount);
    requireText(intentKey, "intentKey");
    const channelName = requireText(channel, "channel");
    // 额度去向在**建单之前**就校验：它既是重放身份的一部分，也是回调入账时推给
    // 网关的收件人。对象 / 空串这类 truthy 值若放过建单，回调时额度桥会把它
    // 当成「账号已解析」直接推给网关（网关拿到的不是 userId）。
    const target = normalizeGatewayUserId(gatewayUserId);

    const existing = await store.findOrderByIntent(intentKey);
    if (existing) {
      assertIntentMatches(existing, { owner, amount, channelName, gatewayUserId: target, payType });
      const state = channels.availability(channelName);
      const payUrl = state.available ? channels.get(channelName).buildPayUrl(existing) : null;
      return { ok: true, order: existing, payUrl, replayed: true, available: state.available, reason: state.available ? null : state.reason };
    }

    const state = channels.availability(channelName);
    if (!state.available) {
      await audit({ type: "topup-intent-refused", code: "channel-unavailable", ref: intentKey, detail: state.reason });
      return { ok: false, code: "channel-unavailable", available: false, channel: channelName, reason: state.reason };
    }

    const draft = {
      id: idFactory(),
      owner,
      amount,
      channel: channelName,
      status: "pending",
      intent_key: intentKey,
      gateway_user_id: target,
      pay_type: payType,
      name,
    };

    let order;
    try {
      order = await store.createOrder(draft);
    } catch (error) {
      // 并发同键：唯一索引先到先得，后到者取回赢家那一单（幂等，不报 500）。
      if (error?.code === "duplicate-order") {
        const winner = await store.findOrderByIntent(intentKey);
        if (winner) {
          assertIntentMatches(winner, { owner, amount, channelName, gatewayUserId: target, payType });
          return { ok: true, order: winner, payUrl: channels.get(channelName).buildPayUrl(winner), replayed: true, available: true, reason: null };
        }
      }
      throw error;
    }

    return {
      ok: true,
      order,
      payUrl: channels.get(channelName).buildPayUrl(order),
      replayed: false,
      available: true,
      reason: null,
    };
  }

  /**
   * 渠道异步回调。返回值永远是「事实 + 机器码」，调用方据此决定 HTTP 状态：
   * 成功入账 / 幂等重放 / 拒绝（验签、金额、未知订单…）。拒绝路径绝不改余额。
   */
  async function handleCallback({ channel, params = {} } = {}) {
    const channelName = String(channel ?? "");
    const state = channels.availability(channelName);
    const adapter = channels.get(channelName);
    if (!adapter || !state.available) {
      await audit({ type: "callback-rejected", code: "channel-unavailable", ref: params?.out_trade_no ?? null, detail: state.reason });
      return { ok: false, code: "channel-unavailable", reason: state.reason, acknowledge: false };
    }

    const verified = adapter.verifyNotify(params);
    if (!verified.ok) {
      await audit({ type: "callback-rejected", code: verified.code, ref: params?.out_trade_no ?? null, detail: verified.reason });
      return { ok: false, code: verified.code, reason: verified.reason, acknowledge: verified.acknowledge === true };
    }

    const order = await store.getOrder(verified.outTradeNo);
    if (!order) {
      await audit({ type: "callback-rejected", code: "unknown-order", ref: verified.outTradeNo, detail: "回调指向不存在的订单" });
      return { ok: false, code: "unknown-order", reason: `订单不存在：${verified.outTradeNo}`, acknowledge: false };
    }
    if (order.channel !== channelName) {
      await audit({ type: "callback-rejected", code: "order-channel-mismatch", ref: order.id, detail: `订单渠道 ${order.channel} ≠ 回调渠道 ${channelName}` });
      return { ok: false, code: "order-channel-mismatch", reason: `订单渠道 ${order.channel} ≠ 回调渠道 ${channelName}`, acknowledge: false };
    }
    if (order.amount !== verified.amount) {
      await audit({
        type: "callback-rejected",
        code: "amount-mismatch",
        ref: order.id,
        detail: `下单 ${order.amount} 分，回调 ${verified.amount} 分`,
      });
      return {
        ok: false,
        code: "amount-mismatch",
        reason: `回调金额 ${verified.amount} 分与下单意图 ${order.amount} 分不符`,
        acknowledge: false,
        expected: order.amount,
        actual: verified.amount,
      };
    }

    if (order.status === "credited") {
      await audit({ type: "callback-replay", code: "credited", ref: order.id, detail: "重复回调被幂等吸收" });
      return { ok: true, status: "replay", credited: false, order, quota: await quotaView(`topup:${order.id}`) };
    }
    if (order.status === "failed" || order.status === "closed") {
      await audit({ type: "callback-rejected", code: "order-not-payable", ref: order.id, detail: `订单已是 ${order.status}` });
      return { ok: false, code: "order-not-payable", reason: `订单已是 ${order.status}，不可入账`, acknowledge: true };
    }

    // CAS 抢占 pending → notified：并发回调只有一个能拿到 ok:true；
    // 拿不到的如果看到 notified，说明另一个线程正在同一笔上继续，跟着走幂等入账即可。
    const cas = await store.transitionOrder(order.id, "pending", "notified", { trade_no: verified.tradeNo });
    if (!cas.ok && cas.order.status === "credited") {
      await audit({ type: "callback-replay", code: "credited", ref: order.id, detail: "并发回调已先完成入账" });
      return { ok: true, status: "replay", credited: false, order: cas.order, quota: await quotaView(`topup:${order.id}`) };
    }
    if (!cas.ok && cas.order.status !== "notified") {
      await audit({ type: "callback-rejected", code: "order-not-payable", ref: order.id, detail: `CAS 未获得（当前 ${cas.order.status}）` });
      return { ok: false, code: "order-not-payable", reason: `订单当前状态 ${cas.order.status} 不可入账`, acknowledge: true };
    }

    const current = cas.order;
    const ledgerKey = `topup:${current.id}`;

    // ── 一个事务：钱包入账 + 额度意图 + 订单转 credited ───────────────────────
    const outcome = await store.transaction(async (tx) => {
      const credited = await ledger.credit(
        {
          owner: current.owner,
          amount: current.amount,
          dimension: `topup:${channelName}`,
          ref: current.id,
          idempotencyKey: ledgerKey,
          needsPush: true,
        },
        tx,
      );
      const push = await bridge.intend(
        { owner: current.owner, gatewayUserId: current.gateway_user_id, amount: current.amount, operation: "add", ledgerKey, ref: current.id },
        tx,
      );
      await tx.transitionOrder(current.id, "notified", "credited", { push_key: push.row.idempotency_key });
      return { credited, push };
    });

    // ── 提交之后才碰网关（钱包先、网关后；桥失败只挂账，不回滚入账）──────────
    let attempt = { status: outcome.push.row.status === "delivered" ? "synced" : "pending" };
    if (outcome.push.row.status === "pending") attempt = await bridge.attempt(outcome.push.row);
    const quota =
      attempt.status === "synced"
        ? { status: "synced" }
        : { status: "pending", reason: attempt.error ?? "额度桥尚未推送", attempts: attempt.row?.attempts };

    await audit({
      type: "callback-credited",
      code: outcome.credited.replayed ? "replay" : "credited",
      ref: current.id,
      detail: `入账 ${current.amount} 分；额度 ${quota.status}`,
    });

    return {
      ok: true,
      status: outcome.credited.replayed ? "replay" : "credited",
      credited: !outcome.credited.replayed,
      order: (await store.getOrder(current.id)) ?? current,
      quota,
    };
  }

  const getOrder = (id) => store.getOrder(id);

  return { createIntent, handleCallback, getOrder };
}
