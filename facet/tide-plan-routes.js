// ── Tide change plan read face (change-proposal-review-gate 1.3) ───────────
//
// 蓝图与代码之间的人审门需要「人看得见解决方案」：看板方案页签要渲染卡链图、
// 每卡判据、文件面与审批态。本模块是它的纯读面：
//
//   GET /api/tide/changes/:id/plan
//     → { ok, changeId, approvalStatus, cards:[{id,kind,role,needs,
//         acceptance,fileWhitelist,harness}], flow:[{from,to}], sampledAt }
//
// 复用纪律（不 fork 解析器）：
//   · 计划解析走 server/tide-task-plan.js 的 loadTaskPlanFile——与 dispatcher
//     同一个结构校验器、同一条 needs 解析链（review/verify 缺省时按角色链补齐，
//     卡面看到的就是机器明天真会走的图）；
//   · 审批态走 lib/change-approval.js 的 readChangeApproval——与 drive 的门
//     同一个读器（缺 approval 键 = approved，坏文件具名，不静默放行）。
//
// POSTURE: 纯读面，挂载/鉴权规则与 tide-overview-routes 同规（匿名 401，
// CORS 只读头）。未知 change 404 具名，坏计划 422 具名——绝不拿空卡冒充。

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTaskPlanFile } from "../packages/facet-runtime/src/index.js";
import { readChangeApproval } from "../packages/facet-runtime/src/index.js";

export const CHANGE_PLAN_ROUTE = "/api/tide/changes/:id/plan";

/** Default changes root: <repo>/openspec/changes (this module lives in facet/). */
export function defaultChangesDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "openspec", "changes");
}

/**
 * Project ONE validated plan (+ its approval) into the plan face. Pure.
 *
 * `cards[].needs` carries the RESOLVED chain (explicit needs verbatim; review /
 * verify rows without needs get the role chain) — that is the graph the
 * dispatcher will honour, so the reviewer sees the real dependency shape.
 * `flow` is the same graph as edges, ordered by card order.
 */
export function buildChangePlan({ changeId, plan, approval = null, now = Date.now() } = {}) {
  const cards = (Array.isArray(plan?.tasks) ? plan.tasks : []).map((t) => ({
    id: t.id,
    kind: t.kind,
    role: t.role ?? null,
    needs: Array.isArray(t.needs) ? [...t.needs] : [],
    acceptance: Array.isArray(t.acceptance) ? t.acceptance : [],
    fileWhitelist: Array.isArray(t.files) ? [...t.files] : [],
    harness: t.harness ?? null,
  }));
  const flow = cards.flatMap((c) => c.needs.map((from) => ({ from, to: c.id })));
  return {
    ok: true,
    changeId: changeId ?? null,
    approvalStatus: approval?.status ?? "approved",
    ...(approval?.code ? { approvalError: { code: approval.code, ...(approval.error ? { message: approval.error } : {}) } } : {}),
    cards,
    flow,
    sampledAt: now,
  };
}

/**
 * Read one change's approval state off its plan dir. Missing `.openspec.yaml`
 * is a stock change (approved); a malformed file is NAMED — the face never
 * turns a garbled gate into a green "approved".
 */
export function readPlanApproval(changeDir) {
  const file = path.join(changeDir, ".openspec.yaml");
  if (!existsSync(file)) return { status: "approved" };
  try {
    return readChangeApproval(readFileSync(file, "utf8"));
  } catch (e) {
    return { status: "unreadable", code: e?.code ?? "change_approval_unreadable", error: String(e?.message ?? e) };
  }
}

export function registerTidePlanRoutes(app, { resolveUser, changesDir = null } = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerTidePlanRoutes requires resolveUser(req)");
  const root = changesDir ?? defaultChangesDir();

  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };
  app.options(CHANGE_PLAN_ROUTE, (_req, res) => { corsRead(res); res.sendStatus(204); });

  app.get(CHANGE_PLAN_ROUTE, (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    // The id becomes a path segment: a separator or traversal segment must be
    // refused BEFORE path.join. Express has already decoded the param.
    const changeId = String(req.params?.id ?? "").trim();
    if (!changeId || changeId === "." || changeId === ".." || /[/\\]/.test(changeId)) {
      res.status(400).json({ ok: false, code: "changeId_invalid", error: { reason: "changeId_invalid", changeId: changeId || null } });
      return;
    }
    // A flat name only (no leading dot): `npm audit`-style dot dirs are never
    // change ids, and resolving through one would read a sibling of changes/.
    if (changeId.startsWith(".")) {
      res.status(400).json({ ok: false, code: "changeId_invalid", error: { reason: "changeId_invalid", changeId } });
      return;
    }
    const dir = path.join(root, changeId);
    if (!existsSync(dir)) {
      res.status(404).json({ ok: false, code: "change_not_found", error: { reason: "change_not_found", changeId } });
      return;
    }
    const planFile = path.join(dir, "tasks.yaml");
    if (!existsSync(planFile)) {
      // A legacy change (no tasks.yaml) has no plan face — named, not an empty card list.
      res.status(404).json({ ok: false, code: "plan_missing", error: { reason: "plan_missing", changeId, path: planFile } });
      return;
    }
    let plan;
    try {
      plan = loadTaskPlanFile(planFile, { changeId });
    } catch (err) {
      // The validator refused the plan: surface every violation so the reviewer
      // can fix the file, instead of a 500 or a silently empty plan.
      res.status(422).json({
        ok: false,
        code: "plan_invalid",
        error: {
          reason: "plan_invalid",
          changeId,
          errors: Array.isArray(err?.errors) ? err.errors : [],
          message: String(err?.message ?? err).slice(0, 400),
        },
      });
      return;
    }
    res.json(buildChangePlan({ changeId, plan, approval: readPlanApproval(dir), now: Date.now() }));
  });

  return { mounted: true, routes: [CHANGE_PLAN_ROUTE] };
}
