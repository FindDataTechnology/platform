// server/routes/securities-quant.js
//
// 证券确定性量化工具的 REST 面（product-blueprints/securities-trading.yaml
// us-sec-quant-evidence）。规则都在 lib/securities-quant-evidence.js 的纯逻辑里：
//   GET  /api/securities-trading/quant/tools            —— 工具清单可读（工具名、参数、evidence 语义）
//   POST /api/securities-trading/quant/tools/compute_sma —— 调确定性量化工具（也支持 compute_ema / compute_rsi）
//        200 { ok:true, schema, tool, caller, caller_source, as_of, input_start, input_end,
//              input_length, evidence:[{evidence_id,label,value,unit,as_of,source}],
//              value:[...], params:{window}, warmup:{value} }
//   POST /api/securities-trading/quant/tools/:toolName  —— 同上（未知工具 404 UNKNOWN_TOOL）
//        入参非法（缺 as_of / window 非正整数 / 日期非递增 / 数据晚于 as_of）：
//        400 { ok:false, schema, error:{ code, message, field? } }
//
// 调用者身份逐请求从请求上下文解析（req.user / x-forwarded-email / x-fd-caller /
// FD_QUANT_CALLER，回落 anonymous）；入参里的 caller 声明不参与身份解析。
// 计数冲突（domains 52 vs market-catalog「58 commercial tools」）在清单里原样带出，
// 不裁决。

import {
  SCHEMA,
  QuantError,
  callQuantTool,
  listQuantTools,
  resolveCaller,
} from "../../lib/securities-quant-evidence.js";

const NOT_FOUND_CODES = new Set(["UNKNOWN_TOOL"]);

function sendError(res, err) {
  if (err instanceof QuantError || err?.name === "QuantError") {
    const status = NOT_FOUND_CODES.has(err.code) ? 404 : 400;
    return res.status(status).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerSecuritiesQuantRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerSecuritiesQuantRoutes requires app");
  const env = ctx.env ?? process.env;

  app.get("/api/securities-trading/quant/tools", (req, res) => {
    try {
      const { caller, source } = resolveCaller(req, env);
      res.json({ ok: true, ...listQuantTools(), caller, caller_source: source });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/securities-trading/quant/tools/:toolName", (req, res) => {
    try {
      const toolName = String(req.params?.toolName ?? "");
      // 入参整体传入，但 caller 只从请求上下文解析（body.caller 永远不生效）。
      const { caller, source } = resolveCaller(req, env);
      const result = callQuantTool(toolName, req.body ?? {});
      res.json({
        ok: true,
        schema: SCHEMA,
        tool: toolName,
        caller,
        caller_source: source,
        ...result,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  return { listQuantTools, callQuantTool };
}

export default { registerSecuritiesQuantRoutes };