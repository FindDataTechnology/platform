// 测试夹具（不是测试文件：不受 node --test 收集，也不进单测车道）。
//
// 只做三件事：造一个可控网关 spy、造一份可用的 epay 配置、造一条真实签名的
// epay 回调。签名用模块导出的 epaySign —— KAT（已知答案）测试另行独立手算，
// 防止「签名函数自己跟自己一致」这种假绿。
import { createPaymentsService, createMemoryStore } from "../src/index.js";
import { epaySign } from "../src/channels/epay.js";

export const EPAY_CONFIG = {
  pid: "1001",
  key: "merchant-secret",
  gatewayUrl: "https://pay.test",
  notifyUrl: "https://fd.test/channels/epay/notify",
};

export function createClock(start = 1_700_000_000_000) {
  let now = start;
  return {
    now: () => now,
    tick: (ms = 1) => {
      now += ms;
      return now;
    },
  };
}

/** 网关 spy：记录每次 adjustBalance 的入参，可随时切换成必失败。 */
export function createGateway({ fail = null } = {}) {
  let failure = fail;
  const calls = [];
  const gateway = {
    calls,
    async adjustBalance(args) {
      calls.push(args);
      if (failure) throw failure;
      return { ok: true };
    },
    failWith(error) {
      failure = error;
    },
    recover() {
      failure = null;
    },
  };
  return gateway;
}

export function createTestService({ gateway = createGateway(), epay = EPAY_CONFIG, store = createMemoryStore(), clock = createClock(), idFactory, usage = null } = {}) {
  const service = createPaymentsService({
    store,
    gateway,
    channels: { epay },
    clock: clock.now,
    idFactory,
    platformOwner: "platform",
    // tasks 2.4：usage 接线是可选注入；不给就是「未接线」，由门面报 usage-not-wired。
    usage,
  });
  return { service, store, gateway, clock };
}

/** 纯入账（不推网关）：给扣款/分账场景备钱。 */
export async function fund(service, owner, amount, key = `fund:${owner}:${amount}`) {
  return service.deposit({ owner, amount, dimension: "test-funding", idempotencyKey: key, needsPush: false });
}

/** 造一条带真实签名的 epay 异步回调。 */
export function epayNotify({
  outTradeNo,
  money = "1.00",
  tradeStatus = "TRADE_SUCCESS",
  pid = EPAY_CONFIG.pid,
  key = EPAY_CONFIG.key,
  tradeNo = "TRADE-1",
  type = "alipay",
  name = "账户充值",
  extra = {},
} = {}) {
  const params = { pid, trade_no: tradeNo, out_trade_no: outTradeNo, type, name, money, trade_status: tradeStatus, ...extra };
  params.sign_type = "MD5";
  params.sign = epaySign(params, key);
  return params;
}
