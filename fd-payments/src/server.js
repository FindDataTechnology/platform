// ── node:http 薄壳 ───────────────────────────────────────────────────────────
// 所有业务判断都在 http-api.js（纯函数）；这里只做「读请求 → 喂路由 → 写响应」。
// 本 change 不启动它（部署/独立仓在本 change 范围外），但保留一个可直接跑的壳，
// 让上线时「把 facade 挂上端口」是最后一步而不是又发明一套路由。
//
// 鉴权：钱端点**拒绝以无鉴权方式启动**。令牌来自 `serviceToken` 或同一个
// `PAYMENTS_SERVICE_TOKEN`（模块侧 `ledger-client.js` 发的就是它），两侧同一个
// 变量、同一份口令；空令牌 + 未显式声明 `allowUnauthenticated` ⇒ 构造期抛错。
// 唯一合法的「无鉴权」是本机 loopback 测试/探针，且必须逐点显式写出来（可 grep）。
import { createServer as createHttpServer } from "node:http";
import { createHttpApi } from "./http-api.js";
import { PaymentsError } from "./errors.js";

// 请求体来自网络：超限的请求必须得到 413 + 可读原因，而不是被 `req.destroy()`
// 直接掐断连接（2026-12-23 真 TCP 实测：客户端拿到空响应，无法区分「服务挂了」
// 与「请求太大」；同时 destroy 后外层仍尝试写响应，双重写会让整条请求路径失序）。
// 超限后停止累积但继续把剩余字节读空，让响应能完整写回去；`settled` 保证只
// resolve/reject 一次。
export const readBody = (req, limit) =>
  new Promise((resolve, reject) => {
    let size = 0;
    let overflow = false;
    let settled = false;
    const chunks = [];
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    req.on("data", (chunk) => {
      if (overflow) return;
      size += chunk.length;
      if (size > limit) {
        overflow = true;
        chunks.length = 0;
        settle(reject, new PaymentsError("payload-too-large", `请求体超过 ${limit} 字节`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (overflow) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return settle(resolve, {});
      try {
        settle(resolve, JSON.parse(raw));
      } catch {
        settle(reject, new PaymentsError("invalid-argument", "请求体不是合法 JSON"));
      }
    });
    req.on("error", (error) => settle(reject, error));
    // 客户端在 body 发完前断开（关页 / 断网）：'end' 永远不会来。不收口的话
    // 这条 promise 永远悬挂，chunks 数组常驻——每一次中断的上传泄漏一份，
    // 未认证的请求就能把账本进程拖死。'close' 在正常读完 body 后也会触发，
    // 所以只对「还没收到 end」的请求判失败；`req.complete` 为 true 表示
    // 请求已被完整接收（Node 在 'end' 之后、'close' 之前置位）。
    req.on("close", () => {
      if (settled || req.complete) return;
      settle(reject, new PaymentsError("invalid-argument", "客户端在请求体发送完成前断开"));
    });
  });

export function createServer({
  service,
  serviceToken = undefined,
  allowUnauthenticated = false,
  maxBodyBytes = 1_000_000,
} = {}) {
  const resolvedToken = serviceToken ?? process.env.PAYMENTS_SERVICE_TOKEN ?? "";
  if (typeof resolvedToken !== "string") {
    throw new Error("PAYMENTS_SERVICE_TOKEN 必须是字符串");
  }
  if (resolvedToken.trim() === "" && allowUnauthenticated !== true) {
    throw new Error(
      "fd-payments 拒绝以无鉴权方式启动：配 PAYMENTS_SERVICE_TOKEN（模块侧 ledger-client 发的同一个变量），" +
        "或在本机 loopback 测试里显式传 allowUnauthenticated: true",
    );
  }
  const api = createHttpApi({ service, serviceToken: resolvedToken.trim() === "" ? null : resolvedToken });

  const server = createHttpServer(async (req, res) => {
    try {
      // 请求目标也来自网络：`new URL` 对畸形 target（如 `//[`）会抛 TypeError。
      // 它必须在 try 里——放在外面时一个未认证的畸形请求就能把整个账本进程打死
      // （2026-12-23 真 TCP 实测：进程 exit，所有在途结算一起丢）。
      let url;
      try {
        url = new URL(req.url ?? "/", "http://fd-payments.local");
      } catch {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, code: "invalid-argument", reason: "请求目标不是合法 URL" }));
        return;
      }
      const body = req.method === "POST" ? await readBody(req, maxBodyBytes) : {};
      const result = await api.handle({
        method: req.method,
        pathname: url.pathname,
        body,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
      });
      const contentType = result.text ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
      res.writeHead(result.status, { "content-type": contentType });
      res.end(result.text ?? JSON.stringify(result.body));
    } catch (error) {
      const status = error instanceof PaymentsError ? error.status : 500;
      const payload = { ok: false, code: error?.code ?? "store-unavailable", reason: error?.message ?? "内部错误" };
      // 超限请求：告诉调用方「这次不处理」，并在响应后关闭连接（客户端可能还在发body）。
      if (status === 413) res.setHeader("connection", "close");
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    }
  });
  // 运维读面：这个端口到底有没有强制鉴权（不许靠猜）。
  server.paymentsAuth = { enforced: resolvedToken.trim() !== "", allowUnauthenticated: allowUnauthenticated === true };
  return server;
}
