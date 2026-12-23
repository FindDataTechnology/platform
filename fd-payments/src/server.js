// ── node:http 薄壳 ───────────────────────────────────────────────────────────
// 所有业务判断都在 http-api.js（纯函数）；这里只做「读请求 → 喂路由 → 写响应」。
// 本 change 不启动它（部署/独立仓在本 change 范围外），但保留一个可直接跑的壳，
// 让上线时「把 facade 挂上端口」是最后一步而不是又发明一套路由。
import { createServer as createHttpServer } from "node:http";
import { createHttpApi } from "./http-api.js";
import { PaymentsError } from "./errors.js";

const readBody = (req, limit) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new PaymentsError("invalid-argument", `请求体超过 ${limit} 字节`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new PaymentsError("invalid-argument", "请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });

export function createServer({ service, maxBodyBytes = 1_000_000 } = {}) {
  const api = createHttpApi({ service });

  return createHttpServer(async (req, res) => {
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
      });
      const contentType = result.text ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
      res.writeHead(result.status, { "content-type": contentType });
      res.end(result.text ?? JSON.stringify(result.body));
    } catch (error) {
      const status = error instanceof PaymentsError ? error.status : 500;
      const payload = { ok: false, code: error?.code ?? "store-unavailable", reason: error?.message ?? "内部错误" };
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    }
  });
}
