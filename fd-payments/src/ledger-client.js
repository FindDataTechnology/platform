// ── 账本端点客户端（tasks 5.1 / 8.3 的钱路）─────────────────────────────────
//
// 业务模块（gateway/market.js、gateway/packs-internal-routes.js、server/*）只经
// 这个端口记账与查余额；它们不持渠道凭据、不持网关 admin 凭据、也不 import
// 网关客户端。端口背后是 fd-payments 的 HTTP 形态（./http-api.js）：
//
//   GET  /wallet/:owner          余额闸（读面）
//   POST /debit                  业务扣减（回合/部署闸结算）
//   POST /market/settle          市场成交（买家扣/平台抽/供应商挂，同成交记）
//   POST /market/refund          市场成交拒付（settle 的反向腿）
//   POST /market/deliver         供应商应收兑现
//
// 金额一律整数「分」（与账本同一单位）；模块自己把 USD 字面量换成 minor，端口
// 不再做第二次浮点运算。**没配 baseUrl 即 degraded**：调用方必须如实拒绝
// （502/503 + 原因），不能退化成「先记在本进程」——那就是第二本账。
//
// 迁移纪律（tasks 5.3「语义不变，只换底座」）：金额、幂等键派生、余额闸的
// 拒绝形状（402 + shortfallUsd）在模块侧一行不改；变的只是「钱从哪里扣」——
// 从 sub2api 余额换成钱包账本。

const DEFAULT_TIMEOUT_MS = 5000;

export class LedgerClientError extends Error {
  constructor(code, message, status, body) {
    super(message);
    this.name = "LedgerClientError";
    this.code = code;
    this.status = status;
    this.body = body;
  }
}

export function resolveLedgerClientConfig(config = null, { env = process.env } = {}) {
  const given = config && typeof config === "object" ? config : {};
  const baseUrl = String(given.baseUrl ?? env.PAYMENTS_BASE_URL ?? "").replace(/\/+$/, "");
  return {
    baseUrl,
    token: given.token ?? env.PAYMENTS_SERVICE_TOKEN ?? "",
    fetchImpl: given.fetchImpl ?? null,
    timeoutMs: Number(given.timeoutMs ?? env.PAYMENTS_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
  };
}

/**
 * 建账本端点。config 为空 ⇒ 从 env 解析（PAYMENTS_BASE_URL / PAYMENTS_SERVICE_TOKEN）。
 * 没配 baseUrl 时 degraded() 为 true；任何调用都会响亮抛错（不静默成功）。
 */
export function createLedgerClient(config = null, { env = process.env } = {}) {
  const resolved = resolveLedgerClientConfig(config, { env });
  const doFetch = resolved.fetchImpl ?? globalThis.fetch;

  const call = async (method, path, body) => {
    if (!resolved.baseUrl) {
      throw new LedgerClientError(
        "payments-unavailable",
        "fd-payments 未配置（PAYMENTS_BASE_URL 为空）：钱路不可用，拒绝在本进程记第二本账",
        503,
        null,
      );
    }
    let response;
    try {
      response = await doFetch(`${resolved.baseUrl}${path}`, {
        method,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(resolved.token ? { authorization: `Bearer ${resolved.token}` } : {}),
          connection: "close",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: resolved.timeoutMs > 0 ? AbortSignal.timeout(resolved.timeoutMs) : undefined,
      });
    } catch (error) {
      throw new LedgerClientError("payments-unreachable", `fd-payments 不可达：${error?.message || error}`, 502, null);
    }
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const code = payload?.code ?? `payments-http-${response.status}`;
      const reason = payload?.reason ?? payload?.error ?? text.slice(0, 300);
      throw new LedgerClientError(code, reason || `fd-payments ${response.status}`, response.status, payload);
    }
    return payload;
  };

  return {
    degraded: () => !resolved.baseUrl,
    // 只报「配没配」与地址；token 永不回显。
    describe: () => ({ configured: Boolean(resolved.baseUrl), baseUrl: resolved.baseUrl || null }),

    /** 余额读面：{owner, balance(分), available(分), parked, quota, entries…}。 */
    wallet: (owner) => call("GET", `/wallet/${encodeURIComponent(owner)}`),

    /** 业务扣减：owner 的钱包按 dimension 记一笔 consume。 */
    debit: ({ owner, amount, dimension = "", ref = "", idempotencyKey }) =>
      call("POST", "/debit", { owner, amount, dimension, ref, idempotencyKey }),

    /**
     * 市场成交（金额全为整数「分」）。creditUsed = 买家动用**收益池**的部分，
     * `creditSupplier` 是那个池子的属主（缺省 = 本单 `supplier`；跨供应商抵扣时
     * 二者不同，抵扣腿按 `creditSupplier` 记）；全部腿在同一事务、同一成交记
     * （settleId）下落地。
     */
    settleMarket: ({ settleId, buyer, price, shareRate, supplier = null, creditUsed = 0, creditSupplier = null }) =>
      call("POST", "/market/settle", { settleId, buyer, price, shareRate, supplier, creditUsed, creditSupplier }),

    /** 市场成交的拒付/裁定退款（settle 的反向腿，同成交记，抵扣腿同样按 `creditSupplier`）。 */
    refundMarket: ({ settleId, buyer, price, shareRate, supplier = null, creditUsed = 0, creditSupplier = null }) =>
      call("POST", "/market/refund", { settleId, buyer, price, shareRate, supplier, creditUsed, creditSupplier }),

    /** 供应商应收兑现（pending → 余额）。 */
    deliverSupplierShare: ({ settleId }) => call("POST", "/market/deliver", { settleId }),
  };
}
