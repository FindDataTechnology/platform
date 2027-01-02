// 发布出口的另一半（market-official-author 3.x）：跨进程写入的显式敲门。
//
// `createPackRegistry({onPublished})` 只在**本进程内**成立：运维脚本、`kubectl exec`、
// 外部流水线直调 registry 时，写入发生在另一个进程，没有任何调用方能通知本进程的导出
// 调度器（2027-01-02 就是这条漏：改名后条目变了、marketplace.json 与 plaza
// generated/ 仍旧名，只能等周期跑）。所以给写入方一个可显式触发的端点。
//
// 安全姿态：端点由 `FACET_INTERNAL_TOKEN` 关闭式控制——没配 token 时直接 403
// `endpoint_closed`，不会因为漏配就变成匿名可触发的一次重活。
import express from "express";

const HEADER = "x-facet-internal-token";

export function registerMarketExportRefreshRoute(app, { trigger, env = process.env } = {}) {
  if (typeof trigger !== "function") throw new Error("registerMarketExportRefreshRoute: trigger required");
  app.post("/api/market/export/refresh", express.json({ limit: "8kb" }), (req, res) => {
    const expected = String(env.FACET_INTERNAL_TOKEN ?? "").trim();
    const given = String(req.get(HEADER) ?? "").trim();
    if (!expected) {
      return res.status(403).json({ error: "forbidden", reason: "endpoint_closed" });
    }
    if (given !== expected) {
      return res.status(403).json({ error: "forbidden", reason: "invalid_token" });
    }
    // immediate：不等 60s 去抖。导出是耗活动作，返回值只说明「已接受」，
    // 结果去 GET 状态读面看，避免把长任务挂在请求上。
    const scheduled = trigger({ immediate: true, reason: "manual" }) ?? {};
    res.status(202).json({ accepted: true, ...scheduled });
  });
}

export const MARKET_EXPORT_REFRESH_PATH = "/api/market/export/refresh";
export const MARKET_EXPORT_REFRESH_HEADER = HEADER;
