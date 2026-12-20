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
    const url = new URL(req.url, "http://fd-payments.local");
    try {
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
