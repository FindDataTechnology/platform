// ── Tide human intervention write face (openspec: add-human-tide-board 2.1) ──
//
// WHY: the attention queue can TELL a human what is stuck (failed → blocked →
// 待裁决 → 在跑), but the only way to act was the terminal (`tide rework`,
// `tide ask`). This module is the one write face behind 「要求返工」/「追加指令」:
// POST /api/tide/intervene with {taskId, action: "rework"|"ask", text?}.
//
// POSTURE (design D4/D5, facet-board-hardening D1) — TWO walls, both real:
//   1. facet/index.js mounts this module ONLY inside `if (localPosture.localMode)`;
//   2. `registerTideInterventionRoutes` itself returns BEFORE registering any
//      handler unless `posture.localMode === true`. A hosted deployment must not
//      answer 401/403 from an in-route gate — the route must not exist (404).
//      So a mistaken second mount still cannot open a write path.
//
// ORDER (design D5): validate → write the ledger event (`task.rework` /
// `task.ask`) → trigger the action → 202 {eventId}. Event-first means a click
// that never ran still leaves its trace; a trigger failure rides back in the
// response (`trigger.ok:false`), never as a rollback of the audit row.
//
// The routing classification is NOT re-implemented here: `routeOf` from
// scripts/tide-rework.mjs is the one mechanical rule (acceptance/file-whitelist
// → implementer; ci/openspec → coordinator). It is imported DYNAMICALLY inside
// the rework branch because that module `require`s better-sqlite3 at its top and
// the facet tree may serve without the driver linked — a static import would
// turn "no ledger driver" into "server does not boot".

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import * as ledgerLib from "../packages/facet-runtime/src/index.js";
import { facetLaunchCommand } from "./board-dispatch.js";
import { runCwdOf } from "../packages/facet-runtime/src/index.js";
// PG-first backend resolution (TIDE_PG_* → shared Postgres, otherwise SQLite).
import { tideReadTarget } from "./tide-read-db.js";

export const INTERVENE_ROUTE = "/api/tide/intervene";

/** The two actions the board offers; anything else is a 400, never guessed. */
export const INTERVENE_ACTIONS = Object.freeze(["rework", "ask"]);

/** Prompt budget for the spawned turn; the ledger event keeps its own 200-char summary. */
export const MAX_INTERVENE_TEXT = 4000;

/**
 * Validate a POST body into the one shape the route acts on. Pure.
 *
 * `text` is optional for rework (a human note) and REQUIRED for ask: an empty
 * follow-up turn would spend a worker round saying nothing.
 */
export function validateInterveneBody(body = {}) {
  const taskId = typeof body?.taskId === "string" ? body.taskId.trim() : "";
  if (!taskId) return { ok: false, status: 400, code: "taskId_required", error: "需要 taskId" };
  const action = typeof body?.action === "string" ? body.action.trim() : "";
  if (!INTERVENE_ACTIONS.includes(action)) {
    return { ok: false, status: 400, code: "action_invalid", error: `action 必须是 ${INTERVENE_ACTIONS.join("|")}` };
  }
  const raw = body?.text == null ? null : String(body.text);
  const text = raw == null ? null : raw.trim();
  if (text != null && text.length > MAX_INTERVENE_TEXT) {
    return { ok: false, status: 400, code: "text_too_long", error: `text 超过 ${MAX_INTERVENE_TEXT} 字符` };
  }
  if (action === "ask" && !text) {
    return { ok: false, status: 400, code: "ask_text_required", error: "追加指令需要 text" };
  }
  return { ok: true, taskId, action, text: text || null };
}

/**
 * The worker session a follow-up must resume, or null. Pure over (task, events).
 *
 * Order matches `tide ask` (scripts/tide.mjs): the latest `task.session` event's
 * recorded facetSessionId wins — that is the conversation the worker actually
 * ran — then whatever the task projection still carries. No guessing.
 */
export function sessionOfTask(task = null, events = []) {
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const detail = list[i]?.detail ?? null;
    if (list[i]?.kind === "task.session" && typeof detail?.facetSessionId === "string" && detail.facetSessionId.trim()) {
      return detail.facetSessionId.trim();
    }
  }
  const direct = task?.facetSessionId ?? task?.evidenceRef?.facetSessionId ?? null;
  return typeof direct === "string" && direct.trim() ? direct.trim() : null;
}

/** Latest `task.gate` event detail off one task's trail; null when there is none. */
export function latestGateDetail(events = []) {
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.kind === "task.gate" && list[i]?.detail && typeof list[i].detail === "object") {
      return list[i].detail;
    }
  }
  return null;
}

/**
 * What a human's 「要求返工」 means for THIS card. Pure; classification is
 * `routeOf`'s (injected so the one rule stays in scripts/tide-rework.mjs).
 *
 * transition:"ready" only when re-dispatch is the honest next step:
 *   · every failing check is implementer-owned; `TASK_TRANSITIONS` allows
 *     blocked→ready AND failed→ready, so both statuses requeue;
 *   · no gate evidence at all AND the card is blocked (the legal requeue edge
 *     a human asked for; a `failed` card with no gate gets a record only,
 *     because nothing says re-running would pass).
 * A coordinator-owned failure NEVER requeues — burning an implementer lane
 * against red CI is the exact waste tide-rework was written to stop.
 */
export function reworkPlanOf({ task = null, gateDetail = null, routeOf = null } = {}) {
  if (typeof routeOf !== "function") throw new TypeError("reworkPlanOf requires routeOf(taskId, gateDetail)");
  const status = task?.status ?? null;
  const decision = routeOf(task?.taskId ?? null, gateDetail);
  const failing = Array.isArray(decision?.failing) ? decision.failing : [];
  const route = decision?.route ?? "none";
  if (route === "none") {
    if (status === "blocked" || status === "cancelled") {
      return { route, failing, transition: "ready", note: "无 gate 失败项；blocked/cancelled → ready 重排队" };
    }
    return {
      route,
      failing,
      transition: null,
      note: "无 gate 失败项且 failed 不是可直接重排的状态：只记返工请求，需追加指令或重派 change",
    };
  }
  if (route !== "implementer") {
    return {
      route,
      failing,
      transition: null,
      note: "失败项含协调岗职责（ci/openspec）：不重排队，等协调岗一轮",
    };
  }
  const requeueable = status === "blocked" || status === "failed" || status === "cancelled";
  if (!requeueable) {
    return { route, failing, transition: null, note: `失败项属实施岗，但 ${status ?? "unknown"} 不是可重排状态：只记事件` };
  }
  return { route, failing, transition: "ready", note: "失败项全属实施岗：→ ready 重派" };
}

/**
 * argv for the follow-up turn, or an honest refusal when the worktree is
 * unknown. Pure over injected launch/task: a task dispatched before `runCwd`
 * existed has NO answer and must not be run in the tide repo (that would start
 * a different conversation — the exact failure `resolveAskWork` prevents).
 */
export function buildAskInvocation({ task = null, sessionId = null, text = "", harness = null, bin = null } = {}) {
  if (!sessionId) return { ok: false, code: "session_required", error: "任务没有记录 sessionId，无法投递回合" };
  const work = runCwdOf(task);
  if (!work) return { ok: false, code: "work_unknown", error: "任务无 runCwd 记录（升级前派发）：不猜目录" };
  const launch = facetLaunchCommand({ bin });
  const h = String(harness ?? process.env.FACET_HARNESS ?? "doubao").trim() || "doubao";
  // Flags pinned against `facet chat` (scripts/tide.mjs::facetChatArgs): the
  // builder is NOT imported (importing tide.mjs can run its CLI main in a
  // bundle) — the same reason facet/board-dispatch.js builds its own argv.
  const args = [
    ...launch.prefix,
    "chat",
    "--harness", h,
    "--mode", "solo",
    "--json",
    "--work", String(work),
    "--resume", String(sessionId),
    "--prompt", String(text ?? ""),
  ];
  return { ok: true, command: launch.command, args, cwd: work, harness: h };
}

/** Rework trigger: the ledger transition (the same edge tide-rework --apply walks). */
export function reworkTrigger({ task, plan, ledger = ledgerLib } = {}) {
  if (!plan?.transition) return { ok: true, mode: "record_only", note: plan?.note ?? null };
  const r = ledger.taskTransitionById(task.taskId, plan.transition, {
    reason: "rework_routed",
    detail: { route: plan.route, failing: plan.failing.map((f) => f.id).filter(Boolean), by: "tide-intervene" },
  });
  if (r?.ok === false) {
    return { ok: false, mode: "transition", code: r.code ?? "transition_failed", error: `台账拒绝 ${task.status} → ${plan.transition}` };
  }
  return { ok: true, mode: "transition", from: r.from, to: r.to };
}

/** Ask trigger: one DETACHED facet-chat turn; HTTP must not wait for 180s. */
export function askTrigger({ task, sessionId, text, harness = null, bin = null, spawnImpl = spawn } = {}) {
  const inv = buildAskInvocation({ task, sessionId, text, harness, bin });
  if (!inv.ok) return { ok: false, mode: "not_spawned", code: inv.code, error: inv.error };
  try {
    const child = spawnImpl(inv.command, inv.args, { cwd: inv.cwd, detached: true, stdio: "ignore", env: process.env });
    child?.unref?.();
    return { ok: true, mode: "spawned", pid: child?.pid ?? null, harness: inv.harness, work: inv.cwd };
  } catch (err) {
    return { ok: false, mode: "spawn_failed", code: "spawn_failed", error: String(err?.message ?? err).slice(0, 300) };
  }
}

/**
 * Mount POST /api/tide/intervene — ONLY in local posture.
 *
 * Returns `{mounted:false, reason}` without registering anything when the
 * posture is not local; facet/index.js already keeps this module outside its
 * hosted branch, so this is the second wall (never the only one).
 */
export function registerTideInterventionRoutes(app, {
  resolveUser,
  dbFile = null,
  posture = null,
  ledger = ledgerLib,
  // Trigger seams (tests inject stubs to assert event-first ordering without
  // spawning a real turn); production passes nothing and gets the defaults.
  trigger = null,
  spawnImpl = spawn,
  loadRouteOf = () => import("../scripts/tide-rework.mjs").then((m) => m.routeOf),
} = {}) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerTideInterventionRoutes requires resolveUser(req)");
  }
  if (!(posture?.localMode === true)) {
    // Hosted / unknown posture: register NOTHING. Express answers 404 — the
    // honest "this route does not exist here", not a 401/403 in-route refusal.
    return { mounted: false, reason: posture?.reason ?? "not_local" };
  }

  const triggers = trigger ?? { rework: reworkTrigger, ask: askTrigger };

  const fail = (res, status, code, reason, detail = null) =>
    res.status(status).json({ ok: false, code, error: { reason, ...(detail ? { detail } : {}) } });

  app.post(INTERVENE_ROUTE, async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, code: "auth_required", error: { reason: "authentication_required" }, loginUrl: "/auth/login" });
        return;
      }
      const v = validateInterveneBody(req.body ?? {});
      if (!v.ok) { fail(res, v.status, v.code, v.error); return; }

      // A missing ledger is the EMPTY world, not a place to write: one honest
      // 5xx beats an "event not recorded" that pretends the card exists.
      const interveneTarget = tideReadTarget(dbFile);
      if (interveneTarget.backend === "sqlite" && dbFile && !existsSync(dbFile)) {
        fail(res, 503, "tide_db_missing", "tide_db_missing", dbFile);
        return;
      }

      const task = ledger.getTask(v.taskId);
      if (!task) { fail(res, 404, "task_not_found", `台账没有这个任务：${v.taskId}`); return; }

      const events = ledger.listTaskEvents(v.taskId);
      const by = user.email ?? null;

      if (v.action === "ask") {
        const sessionId = sessionOfTask(task, events);
        if (!sessionId) {
          // Spec: 无会话的追加指令 MUST 409 and MUST NOT fake delivery — and
          // no "delivered" event is written.
          fail(res, 409, "ask_requires_session", "该任务没有记录 sessionId（worker 会话未知）：先从终端 tide ask --session 指定，或改用要求返工");
          return;
        }
        const recorded = ledger.recordAskEvent(v.taskId, {
          sessionId,
          cwd: runCwdOf(task),
          prompt: v.text,
          source: "board",
        });
        if (recorded?.ok === false) {
          fail(res, 503, "event_not_recorded", `台账未写入 task.ask（${recorded.code ?? "unknown"}）：未触发动作`);
          return;
        }
        const result = await triggers.ask({ task, sessionId, text: v.text, by, ledger, spawnImpl });
        res.status(202).json({
          ok: true,
          taskId: v.taskId,
          action: "ask",
          event: "task.ask",
          eventId: recorded.eventId ?? null,
          trigger: result,
        });
        return;
      }

      // action === "rework"
      const gateDetail = latestGateDetail(events);
      let plan;
      try {
        plan = reworkPlanOf({ task, gateDetail, routeOf: await loadRouteOf() });
      } catch (err) {
        // The classification module could not load (e.g. sqlite driver absent
        // in this tree). Record nothing: an unclassifiable rework must not
        // silently requeue a coordinator-owned failure.
        fail(res, 503, "routing_unavailable", "返工路由规则不可用（tide-rework 未加载）", String(err?.message ?? err).slice(0, 200));
        return;
      }
      const wrote = ledger.taskEventById(v.taskId, "task.rework", {
        detail: {
          source: "board",
          action: "rework",
          by,
          route: plan.route,
          failing: plan.failing,
          transition: plan.transition,
          note: plan.note,
          ...(v.text ? { text: v.text.slice(0, 200) } : {}),
        },
      });
      if (wrote?.ok === false) {
        fail(res, 503, "event_not_recorded", `台账未写入 task.rework（${wrote.code ?? "unknown"}）：未触发动作`);
        return;
      }
      const after = ledger.listTaskEvents(v.taskId);
      const eventId = after.length ? after[after.length - 1].id : null;
      const result = await triggers.rework({ task, plan, by, ledger, spawnImpl });
      res.status(202).json({
        ok: true,
        taskId: v.taskId,
        action: "rework",
        event: "task.rework",
        eventId,
        route: plan.route,
        trigger: result,
      });
    } catch (err) {
      // A thrown write (driver gone, DB locked) must answer, not hang the SPA.
      console.error("[tide-intervene] write failed:", err?.message ?? err);
      fail(res, 503, "intervene_failed", "介入写面失败", String(err?.message ?? err).slice(0, 200));
    }
  });

  return { mounted: true, route: INTERVENE_ROUTE };
}
