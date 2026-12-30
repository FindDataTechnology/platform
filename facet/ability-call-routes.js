// ── Ability call telemetry routes（widget 取数 / 动作留痕）────────────────────
// bind-ability-to-dashboard · us-widget-ability-trace
//
//   POST /api/ability-calls                       写一条取数/动作事件
//   GET  /api/ability-calls/stats?dashboardId=&since=   按看板聚合成功/失败计数
//
// 主体一律取自已认证身份（resolveUser）；body 里带的 subject 与身份不一致 = 跨主体
// 伪造，拒绝并落一条 rejected 行。写事件前按事件种类过对应的看板 gate
// （取数 dashboard.read / 动作 dashboard.run）——agent 执行时 gate 由看板动作闸
// 裁决（POST /api/dashboards/actions），这里把"这一次是否真被允许"留在同一份账上。

import { normalizeCallEvent } from "../lib/ability-call-store.js";

/** 已认证身份 → 事件 subject（email 优先，其次 id/sub）。 */
export function subjectOf(user) {
  return String(user?.email ?? user?.id ?? user?.sub ?? "").trim();
}

export function registerAbilityCallRoutes(app, { store, resolveUser, authorizer = null } = {}) {
  if (!store) throw new TypeError("registerAbilityCallRoutes requires an ability call store");
  if (typeof resolveUser !== "function") throw new TypeError("registerAbilityCallRoutes requires resolveUser(req)");

  app.post("/api/ability-calls", async (req, res) => {
    const user = resolveUser(req);
    const subject = subjectOf(user);
    if (!subject) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const base = {
      traceId: body.traceId ?? body.trace_id,
      abilityId: body.abilityId ?? body.ability_id,
      op: body.op,
      dashboardId: body.dashboardId ?? body.dashboard_id,
      widgetId: body.widgetId ?? body.widget_id,
      status: body.status,
      errorCode: body.errorCode ?? body.error_code,
      durationMs: body.durationMs ?? body.duration_ms,
    };
    const claimed = String(body.subject ?? body.subjectId ?? body.subject_id ?? "").trim();
    if (claimed && claimed !== subject) {
      // 跨主体伪造：拒绝并记录（subject 强制取自已认证身份，绝不写对方）。
      try {
        await store.record({
          ...base,
          traceId: base.traceId || `reject-${Date.now()}`,
          abilityId: base.abilityId || "unknown",
          op: base.op || "unknown",
          status: "rejected",
          errorCode: "SUBJECT_MISMATCH",
          subject,
        });
      } catch {
        // 留痕失败不改变裁决：仍然是 403
      }
      return res.status(403).json({
        ok: false,
        error: "subject_mismatch",
        message: "subject 必须等于已认证身份；伪造的 subject 不会被写入",
        subject,
      });
    }

    const kind = String(body.kind ?? "").trim().toLowerCase() === "action" ? "action" : "fetch";
    const gate = kind === "action" ? "dashboard.run" : "dashboard.read";
    if (authorizer) {
      const dashboardId = String(base.dashboardId ?? "").trim() || "unscoped";
      const auth = await authorizer.authorize({
        req,
        resolveUser,
        action: gate,
        resource: `dashboard:${dashboardId}`,
        context: { args: { abilityId: base.abilityId ?? null, op: base.op ?? null, kind } },
        audit: true,
      });
      if (!auth.allowed) {
        try {
          await store.record({
            ...base,
            traceId: base.traceId || `denied-${Date.now()}`,
            abilityId: base.abilityId || "unknown",
            op: base.op || "unknown",
            status: "rejected",
            errorCode: "GATE_DENIED",
            subject,
          });
        } catch {
          // 同上：留痕失败不改变裁决
        }
        return res.status(403).json({
          ok: false,
          error: "gate_denied",
          gate,
          reason: auth.reason,
          decisionId: auth.decisionId ?? null,
        });
      }
    }

    const norm = normalizeCallEvent({ ...base, subject });
    if (!norm.ok) {
      return res.status(400).json({ ok: false, error: "invalid_event", details: norm.errors });
    }
    try {
      const saved = await store.record(norm.event);
      return res.status(201).json({ ok: true, id: saved.id, traceId: saved.traceId, at: saved.at ?? null });
    } catch (err) {
      const status = Number(err?.status) >= 400 && Number(err?.status) < 500 ? Number(err.status) : 503;
      return res.status(status).json({
        ok: false,
        error: String(err?.code || "ability_call_record_failed").toLowerCase(),
        message: String(err?.message ?? err).slice(0, 200),
      });
    }
  });

  app.get("/api/ability-calls/stats", async (req, res) => {
    const user = resolveUser(req);
    if (!subjectOf(user)) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const dashboardId = String(req.query?.dashboardId ?? req.query?.dashboard_id ?? "").trim() || null;
    const since = String(req.query?.since ?? "").trim() || null;
    res.setHeader("cache-control", "no-store");
    try {
      const stats = await store.stats({ dashboardId, since });
      // 包层恒为 ok:true；成功条数单独叫 okCount，别被包层覆盖。
      const { ok: okCount = 0, ...rest } = stats ?? {};
      return res.json({ ok: true, okCount, dashboardId, since, ...rest });
    } catch (err) {
      return res.status(503).json({
        ok: false,
        error: "ability_call_stats_unavailable",
        message: String(err?.message ?? err).slice(0, 200),
      });
    }
  });
}
