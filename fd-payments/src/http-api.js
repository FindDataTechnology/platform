// ── HTTP 形态（D6 端点表）────────────────────────────────────────────────────
//
// 纯函数式路由：`handle({method, pathname, body}) → {status, body, text?}`，
// 不绑端口、不读全局。`server.js` 只负责把 node:http 的请求喂进来、把结果写回去。
// 这样「渠道未配置 = 503 + 原因」「对账不平 = 409」可以在单测里直接断言，
// 不需要起服务、也不需要真数据库。
//
// 端点（与 design D6 对齐，多了几个本 change 已交付的读面）：
//   GET  /wallet/:owner         余额 + 流水 + 额度同步状态
//   POST /debit                 业务扣减（consume）
//   POST /credit                业务入账（recharge，无额度桥）
//   POST /redeem                兑换码入账（兜底）
//   POST /manual-credit         手工入账
//   POST /refund                退款/冲正（consume + subtract）
//   POST /split                 分账出账
//   POST /market/settle         市场成交（买方扣/平台抽/供应商挂）
//   POST /market/refund         市场成交拒付/退款（settle 的反向腿）
//   POST /market/deliver        供应商应收兑现
//   POST /topup/intent          下单意图 → 渠道
//   POST /channels/:name/notify 渠道异步回调（验签+金额+幂等）
//   GET  /reconcile/:owner      对账（不平 → 409）
//   POST /quota/retry/:owner    额度桥重试排水
//   POST /usage/backfill        消费流水回填（sub2api usage 快照 → consume 差额）
//   GET  /usage/drain           回填排水的探针面（未启动也如实答）
//   GET  /usage/:owner          聚合约当天 usage（applied / cumulative / pending 四态）
//   GET  /channels              渠道可用性（如实）
//   GET  /orders/:id            订单读面
//   GET  /health                存活 + 渠道概览
//
// 鉴权（服务令牌）：给了 `serviceToken` 时，除两条**必须能被外部打到**的路由外，
// 一律要求 `Authorization: Bearer <token>`：
//   · `GET /health`              —— 存活探针，没有任何钱面
//   · `* /channels/:name/notify` —— 渠道回调，凭据是渠道签名（verifyNotify），
//     渠道方不可能持有我们的服务令牌；对它要求 Bearer 等于让真实回调永远 401。
// 令牌比对用 `timingSafeEqual`（等长才比），失败一律 401 `unauthorized`，且**在
// 任何 service 调用之前返回**——被拒的请求不产生流水、不留半笔。
//
// 为什么要有这一层：`ledger-client.js` 早就在发 `Authorization: Bearer
// PAYMENTS_SERVICE_TOKEN`，而服务端此前一个字都不读它——令牌是单向装饰，任何
// 能连到端口的人都能 POST /credit 铸钱。客户端那一半早就存在，这里补的是判事
// 的那一半（见 tasks §37）。
import { timingSafeEqual } from "node:crypto";
import { ERROR_STATUS, PaymentsError, paymentsError } from "./errors.js";
import { backfillHealth } from "./usage.js";

const fail = (code, reason, extra = {}) => ({
  status: ERROR_STATUS[code] ?? 400,
  body: { ok: false, code, reason, ...extra },
});

const callbackResponse = (result) => {
  if (result.ok) {
    return { status: 200, body: result, text: "success" };
  }
  if (result.acknowledge) {
    // 验签通过但我们选择不入账（如非成功状态）：回 success 让渠道停止重试，
    // body 里仍如实写 ok:false + code ——「收到」不等于「入账」。
    return { status: 200, body: result, text: "success" };
  }
  return fail(result.code, result.reason, { acknowledge: false });
};

// 钱端点的请求体形状：只接受「普通对象」。
//
// 一条真实的坏输入：POST 一个 JSON `null`（`curl -d null` / 某些 SDK 的
// 「无参数」序列化）。`service.debit(body)` 等门面用解构读字段，`null` 会在
// 门面里抛 TypeError；`server.js` 的兜底把它归成 500 `store-unavailable`——
// 把「调用方发错请求」谎报成「账本库挂了」，运维按 500 去查库，实际请求根本
// 不是对象。数组、字符串、数字同理：`['a']` 会静默丢掉 `owner` 变成别的错。
// 所以在任何 service 调用之前统一判形，坏体一律 400 `invalid-argument`。
const isPlainBody = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// 已知的写路由（与下面 dispatch 的分支一一对应）。只对它们判 body 形状：
// 未知路径必须仍然是 404「没有这个端点」，不能被一个坏 body 抢成 400——
// 否则调用方拼错 URL 时会拿去查请求体，而真正的问题是路由不存在。
const KNOWN_POST_ROUTES = new Set([
  "debit",
  "credit",
  "redeem",
  "manual-credit",
  "refund",
  "split",
  "usage/backfill",
  "market/settle",
  "market/refund",
  "market/deliver",
  "topup/intent",
]);
const isKnownPostRoute = (segments) => KNOWN_POST_ROUTES.has(segments.join("/"));

/** `Authorization: Bearer <token>` → token；没有/别的 scheme → null。 */
const bearerOf = (headers) => {
  const raw = headers?.authorization ?? headers?.Authorization ?? "";
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const matched = /^Bearer +(.+)$/i.exec(value.trim());
  return matched ? matched[1].trim() : null;
};

/** 等长才比，走 `timingSafeEqual`：不让响应时间成为令牌的旁路。 */
const sameSecret = (presented, expected) => {
  if (typeof presented !== "string" || presented === "") return false;
  if (typeof expected !== "string" || expected === "") return false;
  const left = Buffer.from(presented, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
};

// 免鉴权的两条：存活探针、渠道回调（凭据是渠道签名，不是我们的服务令牌）。
const isLiveness = (segments) => segments.length === 1 && segments[0] === "health";
const isChannelCallback = (segments) =>
  segments.length === 3 && segments[0] === "channels" && segments[2] === "notify";

export function createHttpApi({ service, serviceToken = null } = {}) {
  if (!service || typeof service.getWallet !== "function") {
    throw new Error("createHttpApi 需要 payments service");
  }
  let token = null;
  if (serviceToken != null) {
    if (typeof serviceToken !== "string" || serviceToken.trim() === "") {
      throw paymentsError(
        "invalid-argument",
        "serviceToken 只能是空（不鉴权，仅限本机测试）或非空字符串（= PAYMENTS_SERVICE_TOKEN）",
      );
    }
    token = serviceToken;
  }

  function assertAuthorized(segments, headers) {
    if (!token) return;
    if (isLiveness(segments) || isChannelCallback(segments)) return;
    if (!sameSecret(bearerOf(headers), token)) {
      throw paymentsError(
        "unauthorized",
        "缺少或错误的服务令牌：钱端点只接受带 Authorization: Bearer <PAYMENTS_SERVICE_TOKEN> 的调用",
      );
    }
  }

  async function dispatch({ method = "GET", pathname = "/", body = {}, query = {}, headers = {} } = {}) {
    const verb = String(method).toUpperCase();
    // 路径段来自网络：坏百分号编码（`%E0%A4%A`）会让 decodeURIComponent 抛
    // URIError。不接住的话它穿过 handle() 的 PaymentsError 分支，在 HTTP 层被
    // 当成 500 store-unavailable —— 把「调用方发了坏 URL」谎报成「账本库挂了」，
    // 直接调用 api.handle 的调用方还会拿到裸异常。
    let segments;
    try {
      segments = String(pathname)
        .split("?")[0]
        .split("/")
        .filter(Boolean)
        .map((segment) => decodeURIComponent(segment));
    } catch {
      return fail("invalid-argument", "路径含非法百分号编码");
    }

    // 鉴权在任何 service 调用之前：被拒的请求不产生流水、不留半笔。
    assertAuthorized(segments, headers);

    // GET /wallet/:owner
    if (verb === "GET" && segments.length === 2 && segments[0] === "wallet") {
      return { status: 200, body: await service.getWallet(segments[1]) };
    }

    // GET /reconcile/:owner —— 不平不是 500，是 409 + problems
    if (verb === "GET" && segments.length === 2 && segments[0] === "reconcile") {
      const report = await service.checkReconcile(segments[1]);
      if (!report.ok) {
        return { status: 409, body: { ok: false, code: "reconcile-mismatch", report } };
      }
      return { status: 200, body: report };
    }

    // POST /quota/retry/:owner
    if (verb === "POST" && segments.length === 3 && segments[0] === "quota" && segments[1] === "retry") {
      return { status: 200, body: await service.retryQuotaPushes(segments[2]) };
    }

    // GET /usage/drain —— 排水探针：定时读者读这里；没启动/没接线就说没启动（不假绿）。
    // `ok` 由服务派生（没接线 = false），不是端点无条件盖章。
    if (verb === "GET" && segments.length === 2 && segments[0] === "usage" && segments[1] === "drain") {
      return { status: 200, body: service.usageDrainStatus() };
    }

    // GET /usage/:owner —— 聚合约当天 usage，只读不写；给了 gatewayUserId 才取网关快照。
    if (verb === "GET" && segments.length === 2 && segments[0] === "usage") {
      return {
        status: 200,
        body: await service.usageReport({
          owner: segments[1],
          day: query?.day ?? null,
          // 查询串里 `gatewayUserId=`（空值）与「没给」不是一回事：`??` 会把空串
          // 原样放进读端，端口再 Number("") → 0，读成 0 号账号的用量。服务门面
          // 现在会拒绝非法值；这里把空串/纯空白显式当成「没给」，其余交给门面校验。
          gatewayUserId:
            typeof query?.gatewayUserId === "string" && query.gatewayUserId.trim() === ""
              ? null
              : (query?.gatewayUserId ?? null),
        }),
      };
    }

    // GET /channels —— 未配置渠道也要列出来并说明原因
    if (verb === "GET" && segments.length === 1 && segments[0] === "channels") {
      return { status: 200, body: { ok: true, channels: service.listChannels() } };
    }

    // GET /health
    if (verb === "GET" && segments.length === 1 && segments[0] === "health") {
      return { status: 200, body: { ok: true, channels: service.listChannels() } };
    }

    // GET /orders/:id
    if (verb === "GET" && segments.length === 2 && segments[0] === "orders") {
      const order = await service.getOrder(segments[1]);
      if (!order) return { status: 404, body: { ok: false, code: "unknown-order", reason: `订单不存在：${segments[1]}` } };
      return { status: 200, body: { ok: true, order } };
    }

    // 渠道回调：易支付的异步通知是 GET query，Stripe 是 POST body —— 两种都收。
    // 参数合并顺序 body 覆盖 query（同名时以显式 body 为准）。
    if ((verb === "GET" || verb === "POST") && segments.length === 3 && segments[0] === "channels" && segments[2] === "notify") {
      return callbackResponse(
        await service.handlePaymentCallback({
          channel: segments[1],
          params: { ...(query ?? {}), ...(body ?? {}) },
        }),
      );
    }

    if (verb !== "POST") {
      return { status: 404, body: { ok: false, code: "invalid-argument", reason: `没有这个端点：${verb} ${pathname}` } };
    }

    // 写钱端点的请求体先判形（见 isPlainBody 的注释）：`null` / 数组 / 标量
    // 在门面里会解构成 TypeError，被 server.js 兜底成 500 store-unavailable。
    // 统一在 service 之前拒绝，坏请求就不能伪装成「账本库故障」。
    // `/usage/backfill` 例外：它的 body 本来就是可选的（空 = 用配置里的账户表），
    // 下游自己按 `body ?? {}` 处理，老调用方的 `null` 语义保持不变。
    const backfillRoute = segments.length === 2 && segments[0] === "usage" && segments[1] === "backfill";
    if (isKnownPostRoute(segments) && !backfillRoute && !isPlainBody(body)) {
      return fail("invalid-argument", "请求体必须是 JSON 对象（不能是 null / 数组 / 标量）");
    }

    if (segments.length === 1 && segments[0] === "debit") {
      return { status: 200, body: await service.debit(body) };
    }
    if (segments.length === 1 && segments[0] === "credit") {
      // 业务入账默认不推额度：只有「充值类」的钱需要落到网关（design D3）。
      return {
        status: 200,
        body: await service.deposit({ ...body, dimension: body?.dimension ?? "business", needsPush: body?.needsPush === true }),
      };
    }
    if (segments.length === 1 && segments[0] === "redeem") {
      return { status: 200, body: await service.redeem(body) };
    }
    if (segments.length === 1 && segments[0] === "manual-credit") {
      return { status: 200, body: await service.manualCredit(body) };
    }
    if (segments.length === 1 && segments[0] === "refund") {
      return { status: 200, body: await service.refund(body) };
    }
    if (segments.length === 1 && segments[0] === "split") {
      return { status: 200, body: await service.split(body) };
    }
    if (segments.length === 2 && segments[0] === "usage" && segments[1] === "backfill") {
      const result = await service.runUsageBackfill(body ?? {});
      // 账户级健康度与 `GET /usage/drain` 共用 `backfillHealth` 一份判定：
      // 全账户失败、或全账户在网关侧都查不到（null 快照）都不是「成功」。
      // body 如实保留每条原因，状态码只做适配——只判 `curl -f` 的脚本不能
      // 把「一个都没回填」记成绿（审核 round 3 nice-to-have 3 + should-fix 2）。
      const health = backfillHealth(result);
      return { status: health.ok ? 200 : 502, body: result };
    }
    if (segments.length === 2 && segments[0] === "market" && segments[1] === "settle") {
      return { status: 200, body: await service.settleMarket(body) };
    }
    // 拒付/裁定退款：settleMarket 的反向腿（同一成交记、同一本账）。
    if (segments.length === 2 && segments[0] === "market" && segments[1] === "refund") {
      return { status: 200, body: await service.refundMarket(body) };
    }
    if (segments.length === 2 && segments[0] === "market" && segments[1] === "deliver") {
      return { status: 200, body: await service.deliverSupplierShare(body) };
    }
    if (segments.length === 2 && segments[0] === "topup" && segments[1] === "intent") {
      const result = await service.createTopupIntent(body);
      if (!result.ok) return fail(result.code, result.reason, { available: false, channel: result.channel });
      return { status: 201, body: result };
    }

    return { status: 404, body: { ok: false, code: "unknown-order", reason: `没有这个端点：${verb} ${pathname}` } };
  }

  return {
    async handle(args) {
      try {
        return await dispatch(args ?? {});
      } catch (error) {
        if (error instanceof PaymentsError) {
          return {
            status: error.status,
            body: { ok: false, code: error.code, reason: error.message, detail: error.detail },
          };
        }
        throw error;
      }
    },
  };
}
