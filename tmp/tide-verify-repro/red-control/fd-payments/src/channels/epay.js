// ── epay（易支付 V1）渠道 adapter ────────────────────────────────────────────
//
// 设计 D4：渠道内核复用开源成熟实现，不手写支付协议。本仓没有 vendored 的
// new-api 源码（`service/epay.go` 不在 checkout 里），所以这里实现的是它的
// **协议形态**，逐条对齐易支付 V1 文档：
//
//   · 验签 = 参数名 ASCII 升序、排除 sign/sign_type/空值、拼 `k=v&…`（值不做
//     URL 编码）、末尾直接拼商户密钥、MD5（32 位，比较时大小写不敏感）。
//   · 只有 `trade_status == "TRADE_SUCCESS"` 是成功；其它状态不得入账。
//   · 回调金额 `money` 是「元」字符串，必须严格解析成整数分再与下单意图比对。
//   · 回调幂等按 `out_trade_no`（= 我们的订单 id），由上层状态机负责。
//
// 与 new-api 的差异必须诚实标注：它的验签/状态机实现没有随本仓 vendored，
// 这里是「等价状态机」而不是「同一份代码」。上线接真实商户号前需以渠道文档
// 回归一次验签向量（见 test/channel-boundary.test.mjs 的 KAT）。
import { createHash } from "node:crypto";
import { formatMinor, parseUsdToMinor } from "../money.js";
import { paymentsError } from "../errors.js";

const SIGN_EXCLUDED = new Set(["sign", "sign_type"]);

/** 待签名串：升序 k=v&… + key（值不编码）。导出是为了让测试钉住算法。 */
export function epaySignBase(params, key) {
  const keys = Object.keys(params)
    .filter((name) => !SIGN_EXCLUDED.has(name))
    .filter((name) => params[name] !== undefined && params[name] !== null && String(params[name]) !== "")
    .sort();
  return `${keys.map((name) => `${name}=${params[name]}`).join("&")}${key}`;
}

/** 易支付签名：MD5(升序串 + 密钥)，大写 32 位。 */
export function epaySign(params, key) {
  return createHash("md5").update(epaySignBase(params, key), "utf8").digest("hex").toUpperCase();
}

export function createEpayAdapter({
  pid = "",
  key = "",
  gatewayUrl = "",
  notifyUrl = "",
  returnUrl = "",
  defaultType = "alipay",
} = {}) {
  const missing = [];
  if (!pid) missing.push("pid（商户号）");
  if (!key) missing.push("key（商户密钥）");
  if (!gatewayUrl) missing.push("gatewayUrl（网关地址）");

  function availability() {
    if (missing.length) {
      return { available: false, channel: "epay", reason: `epay 未配置：缺少 ${missing.join("、")}` };
    }
    return { available: true, channel: "epay" };
  }

  /** 造支付入口（纯字符串，不发网络请求）。参数与回调同一套签名规则。 */
  function buildPayUrl(order) {
    const state = availability();
    if (!state.available) throw paymentsError("channel-unavailable", state.reason);
    const params = {
      pid: String(pid),
      type: order.pay_type || defaultType,
      out_trade_no: order.id,
      name: order.name || "账户充值",
      money: formatMinor(order.amount),
      sign_type: "MD5",
    };
    if (notifyUrl) params.notify_url = notifyUrl;
    if (returnUrl) params.return_url = returnUrl;
    params.sign = epaySign(params, key);
    const query = Object.entries(params)
      .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
      .join("&");
    return `${String(gatewayUrl).replace(/\/+$/, "")}/submit.php?${query}`;
  }

  /**
   * 回调验签 + 字段校验。返回 {ok:true, outTradeNo, tradeNo, amount} 或
   * {ok:false, code, reason, acknowledge}。acknowledge=false 的回调不回应
   * success（让渠道继续重试），true 的回应 success（我们收到了，但没有入账）。
   */
  function verifyNotify(params = {}) {
    const state = availability();
    if (!state.available) {
      return { ok: false, code: "channel-unavailable", reason: state.reason, acknowledge: false };
    }
    if (String(params.pid ?? "") !== String(pid)) {
      return { ok: false, code: "merchant-mismatch", reason: `回调 pid ${params.pid} 不是本商户 ${pid}`, acknowledge: false };
    }
    if (params.sign_type && String(params.sign_type).toUpperCase() !== "MD5") {
      return { ok: false, code: "unsupported-sign-type", reason: `不支持的签名类型：${params.sign_type}`, acknowledge: false };
    }
    if (!params.sign) {
      return { ok: false, code: "bad-signature", reason: "回调缺少 sign", acknowledge: false };
    }
    const provided = String(params.sign).trim().toUpperCase();
    const expected = epaySign(params, key);
    if (provided !== expected) {
      return { ok: false, code: "bad-signature", reason: "验签不匹配", acknowledge: false };
    }
    // 验签通过之后才可信地读业务字段。
    if (String(params.trade_status) !== "TRADE_SUCCESS") {
      return {
        ok: false,
        code: "trade-status-not-success",
        reason: `支付状态不是成功：${params.trade_status ?? "(缺失)"}`,
        acknowledge: true,
      };
    }
    if (!params.out_trade_no) {
      return { ok: false, code: "invalid-argument", reason: "回调缺少 out_trade_no", acknowledge: true };
    }
    let amount;
    try {
      amount = parseUsdToMinor(String(params.money));
    } catch (error) {
      return { ok: false, code: "invalid-amount", reason: error.message, acknowledge: true };
    }
    if (amount <= 0) {
      return { ok: false, code: "invalid-amount", reason: `回调金额必须为正：${params.money}`, acknowledge: true };
    }
    return {
      ok: true,
      outTradeNo: String(params.out_trade_no),
      tradeNo: params.trade_no == null ? "" : String(params.trade_no),
      amount,
      tradeStatus: String(params.trade_status),
    };
  }

  return { name: "epay", availability, buildPayUrl, verifyNotify };
}
