// ── 错误码 + HTTP 语义 ───────────────────────────────────────────────────────
//
// 账务层的错误必须自带机器码：调用方（packs/业务线/HTTP 路由）不该靠 message
// 字符串判断发生了什么。HTTP 状态码映射也钉在这里，`http-api.js` 只查表，
// 不各写一份——「对账不平 = 非 0 退出」这类约定只能有一个来源。

export const ERROR_STATUS = {
  // 账本
  "invalid-argument": 400,
  "invalid-amount": 400,
  // 请求体超过服务配置的上限：明确要求调用方改小请求，不与「参数写错」混为一谈。
  "payload-too-large": 413,
  "insufficient-balance": 409,
  "idempotency-conflict": 409,
  "duplicate-idempotency-key": 409,
  "duplicate-order": 409,
  "reconcile-mismatch": 409,
  // 收单
  "channel-unavailable": 503,
  "bad-signature": 400,
  "merchant-mismatch": 400,
  "unsupported-sign-type": 400,
  "trade-status-not-success": 400,
  "unknown-order": 404,
  "order-channel-mismatch": 409,
  "amount-mismatch": 409,
  "order-not-payable": 409,
  "unknown-ledger-entry": 404,
  "unknown-settlement": 404,
  "refund-mismatch": 409,
  // 额度桥
  "unknown-pending-quota": 404,
  "gateway-misconfigured": 503,
  // usage 回填（tasks 2.4）
  "usage-not-wired": 503,
  "store-unavailable": 500,
  // 服务令牌（tasks §37）：钱端点未带/带错服务令牌。401 而不是 403——没证明
  // 自己是谁，就不该知道自己能不能做这件事。
  unauthorized: 401,
};

export class PaymentsError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = "PaymentsError";
    this.code = code;
    this.status = ERROR_STATUS[code] ?? 400;
    if (detail !== undefined) this.detail = detail;
  }
}

export function paymentsError(code, message, detail) {
  return new PaymentsError(code, message, detail);
}

/** 读面统一形状：{ok:false, code, reason}，永远不把失败说成成功。 */
export function refusal(code, reason, extra = {}) {
  return { ok: false, code, reason, ...extra };
}
