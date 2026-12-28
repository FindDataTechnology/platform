// server/routes/investment-readonly-guard.js
//
// 投研只读访问守卫的 REST 面（product-blueprints/investment-research.yaml
// us-inv-readonly-write-guard）：
//   GET  /api/investment-research/readonly-guard/policy
//        返回策略：默认只读、写入需单独授权、错误码 WRITE_REQUIRES_AUTHORIZATION 与提示「写入需要单独授权」。
//   POST /api/investment-research/readonly-guard/tools/call
//        body { tool, arguments?, grant?, tool_def? }
//        只读工具（如 alerts_list_series）放行并透传注入的 toolInvoker；写工具在调用上游前被拒绝：
//        403 { ok:false, schema, error:{ code:"WRITE_REQUIRES_AUTHORIZATION", message:"写入需要单独授权" }, denial:{...} }
//   GET  /api/investment-research/readonly-guard/alert-subscriptions/status
//        只读读回订阅告警状态（默认只读凭证），响应带 read_only:true / write_side_effects:false /
//        state_unchanged:true 与读前后订阅状态快照。
//   POST /api/investment-research/readonly-guard/alert-subscriptions
//   POST /api/investment-research/readonly-guard/alert-subscriptions/evaluate
//   POST /api/investment-research/readonly-guard/alert-subscriptions/retry
//        订阅写入动作：未带单独写授权时 403 具名拒绝且不调用订阅服务；带
//        grant:{ scope:"write", write_authorized:true, authorization_id? } 才执行。
//   GET  /api/investment-research/readonly-guard/denials
//        列出带日期的拒绝回执（错误码 + 响应文本 + 未执行/无上游调用标记）。
//
// 入参非法（缺工具名等）回 400 具名错误；订阅服务校验错误保持其 400 具名 error.code。

import {
  SCHEMA,
  createReadOnlyGuard,
} from "../../lib/investment-readonly-guard.js";
import { defaultReadonlySubscriptionService } from "../../lib/investment-readonly-subscriptions.js";

function grantFromRequest(req, body) {
  if (body && typeof body === "object") {
    if (body.grant !== undefined) return body.grant;
    if (body.authorization !== undefined) return body.authorization;
    if (body.write_authorization !== undefined) return body.write_authorization;
  }
  const headerGrant = req?.headers?.["x-investment-write-grant"] ?? req?.headers?.["x-investment-grant"];
  if (typeof headerGrant === "string" && headerGrant.trim()) {
    const raw = headerGrant.trim();
    if (raw === "write" || raw === "read") return { scope: raw };
    try {
      return JSON.parse(raw);
    } catch {
      return { scope: raw };
    }
  }
  return undefined;
}

function toolDefFor(toolDefs, bodyToolDef, tool) {
  if (bodyToolDef && typeof bodyToolDef === "object") return bodyToolDef;
  if (!toolDefs) return undefined;
  if (typeof toolDefs.get === "function") return toolDefs.get(tool);
  if (typeof toolDefs === "object" && tool) return toolDefs[tool];
  return undefined;
}

function sendError(res, err) {
  const named =
    err?.name === "ReadonlySubscriptionValidationError" ||
    err?.name === "AlertSubscribeValidationError" ||
    typeof err?.code === "string";
  if (named) {
    const body = typeof err.toJSON === "function" ? err.toJSON() : { code: err.code, message: err.message };
    return res.status(400).json({ ok: false, schema: SCHEMA, error: body });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentReadonlyGuardRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentReadonlyGuardRoutes requires app");
  const guard = ctx.readonlyGuard ?? createReadOnlyGuard();
  const subscriptionService = ctx.alertSubscriptionService ?? defaultReadonlySubscriptionService;
  const toolDefs = ctx.toolDefs ?? null;
  const toolInvoker = typeof ctx.toolInvoker === "function" ? ctx.toolInvoker : null;

  app.get("/api/investment-research/readonly-guard/policy", (_req, res) => {
    res.json(guard.policy());
  });

  app.get("/api/investment-research/readonly-guard/denials", (req, res) => {
    try {
      res.json(guard.listDenials(req.query ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/readonly-guard/tools/call", async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const tool = typeof body.tool === "string" ? body.tool.trim() : "";
      if (!tool) {
        return res.status(400).json({
          ok: false,
          schema: SCHEMA,
          error: { code: "INVALID_TOOL", message: "tool 必须是非空字符串" },
        });
      }
      const decision = await guard.callTool({
        tool,
        arguments: body.arguments ?? body.args ?? {},
        grant: grantFromRequest(req, body),
        toolDef: toolDefFor(toolDefs, body.tool_def ?? body.toolDef, tool),
        invoke: toolInvoker
          ? (name, args) => toolInvoker(name, args)
          : async () => {
              const err = new Error("工具执行器不可用");
              err.code = "TOOL_INVOKER_UNAVAILABLE";
              throw err;
            },
      });
      const status = decision.ok ? 200 : decision.status ?? (decision.error?.code === "TOOL_INVOKER_UNAVAILABLE" ? 503 : 500);
      return res.status(status).json(decision);
    } catch (err) {
      if (err?.code === "TOOL_INVOKER_UNAVAILABLE") {
        return res.status(503).json({
          ok: false,
          schema: SCHEMA,
          error: { code: "TOOL_INVOKER_UNAVAILABLE", message: "工具执行器不可用" },
        });
      }
      return res.status(502).json({
        ok: false,
        schema: SCHEMA,
        error: { code: "TOOL_CALL_FAILED", message: (err && err.message) || String(err) },
      });
    }
  });

  app.get("/api/investment-research/readonly-guard/alert-subscriptions/status", (req, res) => {
    try {
      const decision = guard.readSubscriptionStatus({
        service: subscriptionService,
        query: req.query ?? {},
        grant: grantFromRequest(req, null),
      });
      const status = decision.ok ? 200 : decision.status ?? 500;
      res.status(status).json(decision);
    } catch (err) {
      sendError(res, err);
    }
  });

  const handleSubscriptionWrite = (action) => async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const grant = grantFromRequest(req, body);
      const payload = { ...body };
      delete payload.grant;
      delete payload.authorization;
      delete payload.write_authorization;
      const decision = await guard.writeSubscription({
        service: subscriptionService,
        action,
        payload,
        grant,
      });
      const status = decision.ok ? 200 : decision.status ?? 500;
      res.status(status).json(decision);
    } catch (err) {
      sendError(res, err);
    }
  };

  app.post("/api/investment-research/readonly-guard/alert-subscriptions", handleSubscriptionWrite("create"));
  app.post("/api/investment-research/readonly-guard/alert-subscriptions/evaluate", handleSubscriptionWrite("evaluate"));
  app.post("/api/investment-research/readonly-guard/alert-subscriptions/retry", handleSubscriptionWrite("retry"));

  return guard;
}

export default { registerInvestmentReadonlyGuardRoutes };