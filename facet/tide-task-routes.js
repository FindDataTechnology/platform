// ── Tide task detail + action + lane aggregation face (us-facet-task-dashboard) ─
//
// The human board could READ cards (/api/tide/tasks, attention, stories) but
// the only way to ACT was the terminal (`tide cancel` / `tide ask`). This
// module is the board's task-detail and action surface:
//
//   GET  /api/tide/tasks/:id          — 卡详情: acceptance / fileWhitelist /
//                                       runCwd / 事件时间线（与 CLI 同读台账）
//   POST /api/tide/tasks/:id/cancel   — 取消: 走 ledger.cancelTask（tide CLI
//                                       取消的同一路径: cancel_requested intent
//                                       + cancelled transition + 审计事件）
//   POST /api/tide/tasks/:id/ask      — 追问续会话: 复用 tide-intervention 的
//                                       sessionOfTask / validateInterveneBody /
//                                       askTrigger（不复制逻辑）
//   GET  /api/tide/lanes              — 按 change 聚合: 卡态分布 / 最近事件 /
//                                       存活（无卡的 change 不出现空分组）
//
// POSTURE: 读面跟随 registerTideOverviewRoutes（两态都挂、匿名 401）; 写动作
// MUST 403 when posture.localMode !== true（spec: 沿用既有写面红线
// write_face_hosted，与 role-prefs 写面同族）——托管面只读，本地面可写。
//
// 复用纪律: cancel 不重写 transition 逻辑（ledger.cancelTask 即 tide CLI 的
// cancel 路径）; ask 不重写会话解析/校验/spawn（tide-intervention-routes 的
// 导出函数直连）。

import { existsSync } from "node:fs";
import * as ledgerLib from "../packages/facet-runtime/src/index.js";
import { runCwdOf } from "../packages/facet-runtime/src/index.js";
// The ask path's pieces live in the intervention module — import, never copy.
import { askTrigger, sessionOfTask, validateInterveneBody } from "./tide-intervention-routes.js";
// PG-first read handle (TIDE_PG_* → shared Postgres, otherwise SQLite readonly).
import { openTideReadDb, tideReadTarget } from "./tide-read-db.js";

export const TASK_DETAIL_ROUTE = "/api/tide/tasks/:id";
export const TASK_CANCEL_ROUTE = "/api/tide/tasks/:id/cancel";
export const TASK_ASK_ROUTE = "/api/tide/tasks/:id/ask";
export const TASK_LANES_ROUTE = "/api/tide/lanes";
/** Session-level rows for the multi-agent grid (facet-multi-agent-surface). */
export const TASK_SESSIONS_ROUTE = "/api/tide/sessions";

/** A lane has no live work when every card is in one of these. */
export const TERMINAL_TASK_STATES = Object.freeze(["done", "failed", "cancelled"]);

/**
 * One card's detail projection: the ledger row's read fields plus the event
 * timeline. Pure — the route only supplies (task, events).
 */
export function buildTaskDetail({ task = null, events = [], now = Date.now() } = {}) {
  if (!task) return { ok: false, code: "task_not_found" };
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    ok: true,
    taskId: task.taskId,
    changeId: task.changeId ?? null,
    waveId: task.waveId ?? null,
    clusterId: task.clusterId ?? null,
    kind: task.kind ?? null,
    status: task.status ?? null,
    attempt: task.attempt ?? 0,
    repo: task.repo ?? null,
    baseSha: task.baseSha ?? null,
    branch: task.branch ?? null,
    deliverable: task.deliverable ?? "required",
    needs: list(task.needs),
    acceptance: list(task.acceptance),
    fileWhitelist: list(task.fileWhitelist),
    runCwd: runCwdOf(task),
    assignTo: task.assignTo ?? null,
    leaseOwner: task.leaseOwner ?? null,
    leaseExpiresAt: task.leaseExpiresAt ?? null,
    heartbeatAt: task.heartbeatAt ?? null,
    evidenceRef: task.evidenceRef ?? null,
    createdAt: task.createdAt ?? null,
    updatedAt: task.updatedAt ?? null,
    events: list(events).map((e) => ({
      id: e.id ?? null,
      kind: e.kind ?? null,
      at: e.at ?? null,
      attempt: e.attempt ?? null,
      detail: e.detail ?? {},
    })),
    sampledAt: now,
  };
}

/**
 * Lane aggregation by change: 卡态分布 / 最近事件 / 存活. Pure over injected
 * rows. A task row with no changeId is NOT a lane and never appears — a change
 * that has no cards cannot grow an empty group here by construction.
 */
export function buildLaneAggregation({ tasks = [], lastEventAtByTask = {}, now = Date.now() } = {}) {
  const byChange = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    const changeId = typeof t.changeId === "string" ? t.changeId.trim() : "";
    if (!changeId) continue; // no lane for a change-less row
    if (!byChange.has(changeId)) byChange.set(changeId, []);
    byChange.get(changeId).push(t);
  }
  const lanes = [];
  for (const [changeId, rows] of byChange) {
    const counts = {};
    let alive = false;
    let lastEventAt = null;
    const fresher = (candidate) => typeof candidate === "number" && (lastEventAt === null || candidate > lastEventAt);
    for (const r of rows) {
      const status = r.status ?? "unknown";
      counts[status] = (counts[status] ?? 0) + 1;
      if (!TERMINAL_TASK_STATES.includes(status)) alive = true;
      const evAt = lastEventAtByTask[r.taskId] ?? null;
      if (fresher(evAt)) lastEventAt = evAt;
      else if (fresher(r.updatedAt)) lastEventAt = r.updatedAt;
      else if (typeof r.updatedAt === "string" && fresher(Date.parse(r.updatedAt))) lastEventAt = Date.parse(r.updatedAt);
    }
    lanes.push({
      changeId,
      cards: rows.length,
      counts,
      alive,
      lastEventAt,
      lastEventAtIso: lastEventAt == null ? null : new Date(lastEventAt).toISOString(),
    });
  }
  lanes.sort((a, b) => (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0));
  return { ok: true, lanes, sampledAt: now };
}

/** Last event (by row id) per task — the route's one query feeding `buildLaneAggregation`. */
export function readLastEventAtByTask(db) {
  const rows = db
    .prepare("SELECT e.task_id, e.at FROM task_events e JOIN (SELECT task_id, MAX(id) AS mid FROM task_events GROUP BY task_id) m ON e.id = m.mid")
    .all();
  const out = {};
  for (const r of rows) out[r.task_id] = r.at;
  return out;
}

/**
 * Session-level lanes for the multi-agent grid (facet-multi-agent-surface A 层
 * 接线): one row per LIVE segment session, shaped as multi-agent-model.ts's
 * AgentSessionLane. Pure over injected rows; a closed session_budget row is
 * not live and never appears.
 *
 * agent/role come from the latest task.claimed detail of the same task — the
 * same provenance the board's task detail shows, so the grid and the detail
 * never disagree about who is running.
 */
export function buildSessionLanes({ sessions = [], claimedByTask = {}, startedAtByTask = {}, now = Date.now() } = {}) {
  const lanes = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const taskId = typeof s.taskId === "string" && s.taskId.trim() ? s.taskId.trim() : null;
    if (!taskId || !s.sessionId) continue;
    const claim = claimedByTask[taskId] ?? {};
    lanes.push({
      sessionId: s.sessionId,
      taskId,
      changeId: s.changeId ?? null,
      agent: claim.agent ?? s.agent ?? null,
      harness: claim.harness ?? null,
      role: claim.role ?? null,
      status: "running",
      alive: true,
      startedAt: startedAtByTask[taskId] ?? s.openedAt ?? null,
    });
  }
  return { ok: true, sessions: lanes, sampledAt: now };
}

/** Live session rows + their tasks' latest claim/start evidence — one query each. */
export function readLiveSessions(db) {
  const sessions = db
    .prepare(
      // 别名加双引号：PG 会把未引用的 camelCase 别名折叠成小写，
      // 这里必须保大小写才能对上 buildSessionLanes 读的驼峰键。
      `SELECT sb.session_id AS "sessionId", sb.task_id AS "taskId", sb.agent, sb.opened_at AS "openedAt", t.change_id AS "changeId"
         FROM session_budget sb LEFT JOIN task_ledger t ON t.task_id = sb.task_id
        WHERE sb.closed_at IS NULL`,
    )
    .all();
  const claimedByTask = {};
  for (const r of db
    .prepare(
      `SELECT e.task_id, e.detail FROM task_events e
         JOIN (SELECT task_id, MAX(id) AS mid FROM task_events WHERE kind='task.claimed' GROUP BY task_id) m
           ON e.id = m.mid`,
    )
    .all()) {
    try {
      const d = JSON.parse(r.detail ?? "{}");
      claimedByTask[r.task_id] = { agent: d.agent ?? null, role: d.role ?? null, harness: d.harness ?? null };
    } catch { /* malformed detail is not a readable claim */ }
  }
  const startedAtByTask = {};
  for (const r of db
    .prepare(
      `SELECT e.task_id, MIN(e.at) AS at FROM task_events e WHERE e.kind='task.claimed' GROUP BY e.task_id`,
    )
    .all()) {
    if (typeof r.at === "number") startedAtByTask[r.task_id] = r.at;
  }
  return { sessions, claimedByTask, startedAtByTask };
}

/**
 * Mount the task detail/action/lane face.
 *
 * Reads mount in BOTH postures (anonymous → 401, like the overview face).
 * Writes answer 403 write_face_hosted unless posture.localMode === true — the
 * hosted deployment must refuse with a named code (spec), never pretend.
 */
export function registerTideTaskRoutes(app, {
  resolveUser,
  dbFile = null,
  posture = null,
  ledger = ledgerLib,
  // Seams for tests only; production keeps the defaults (the real ask spawn).
  askTriggerFn = askTrigger,
  sessionOf = sessionOfTask,
  executorStop = null,
} = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerTideTaskRoutes requires resolveUser(req)");

  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };
  const fail = (res, status, code, reason, detail = null) =>
    res.status(status).json({ ok: false, code, error: { reason, ...(detail ? { detail } : {}) } });

  const ledgerMissing = (res) => fail(res, 503, "tide_db_missing", "tide_db_missing", dbFile);
  const writeWall = (res) =>
    fail(res, 403, "write_face_hosted", "task 写动作只在 local 模式开放（本机回环、无登录配置）——托管看板只读");

  app.options(TASK_DETAIL_ROUTE, (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.options(TASK_LANES_ROUTE, (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.options(TASK_SESSIONS_ROUTE, (_req, res) => { corsRead(res); res.sendStatus(204); });

  // ── GET /api/tide/sessions ─────────────────────────────────────────────────
  // 会话级活行（多智能体网格的数据源）：一行 = 一段活会话；agent/role 取自同
  // task 的最新 claim（与卡详情同源，不另造）。
  app.get(TASK_SESSIONS_ROUTE, (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) { res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }); return; }
    let opened = null;
    const sessionsTarget = tideReadTarget(dbFile);
    if (sessionsTarget.backend === "sqlite" && dbFile && !existsSync(dbFile)) { ledgerMissing(res); return; }
    try {
      opened = openTideReadDb(dbFile);
      res.json(buildSessionLanes({ ...readLiveSessions(opened.db), now: Date.now() }));
    } catch (err) {
      console.error("[tide-sessions] read failed:", err?.message ?? err);
      fail(res, 503, "tide_db_unreadable", "台账不可读", String(err?.message ?? err).slice(0, 200));
    } finally {
      opened?.close();
    }
  });

  // ── GET /api/tide/tasks/:id ────────────────────────────────────────────────
  app.get(TASK_DETAIL_ROUTE, (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) { res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }); return; }
    if (tideReadTarget(dbFile).backend === "sqlite" && dbFile && !existsSync(dbFile)) { ledgerMissing(res); return; }
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) { fail(res, 400, "taskId_required", "需要 taskId"); return; }
    try {
      const task = ledger.getTask(taskId);
      if (!task) { fail(res, 404, "task_not_found", `台账没有这个任务：${taskId}`); return; }
      res.json(buildTaskDetail({ task, events: ledger.listTaskEvents(taskId), now: Date.now() }));
    } catch (err) {
      console.error("[tide-task-detail] read failed:", err?.message ?? err);
      fail(res, 503, "tide_db_unreadable", "台账不可读", String(err?.message ?? err).slice(0, 200));
    }
  });

  // ── GET /api/tide/lanes ────────────────────────────────────────────────────
  app.get(TASK_LANES_ROUTE, (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) { res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }); return; }
    let opened = null;
    const lanesTarget = tideReadTarget(dbFile);
    if (lanesTarget.backend === "sqlite" && dbFile && !existsSync(dbFile)) { ledgerMissing(res); return; }
    try {
      opened = openTideReadDb(dbFile);
      const db = opened.db;
      const tasks = db
        .prepare("SELECT task_id, change_id, status, updated_at FROM task_ledger")
        .all()
        .map((r) => ({ taskId: r.task_id, changeId: r.change_id, status: r.status, updatedAt: r.updated_at }));
      res.json(buildLaneAggregation({ tasks, lastEventAtByTask: readLastEventAtByTask(db), now: Date.now() }));
    } catch (err) {
      console.error("[tide-lanes] read failed:", err?.message ?? err);
      fail(res, 503, "tide_db_unreadable", "台账不可读", String(err?.message ?? err).slice(0, 200));
    } finally {
      opened?.close();
    }
  });

  // ── POST /api/tide/tasks/:id/cancel ────────────────────────────────────────
  // The tide CLI cancel path itself (ledger.cancelTask writes cancel_requested
  // intent + claim close + cancelled transition + audit), NOT a copy.
  app.post(TASK_CANCEL_ROUTE, async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) { res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }); return; }
      if (!(posture?.localMode === true)) { writeWall(res); return; }
      if (tideReadTarget(dbFile).backend === "sqlite" && dbFile && !existsSync(dbFile)) { ledgerMissing(res); return; }
      const taskId = String(req.params?.id ?? "").trim();
      if (!taskId) { fail(res, 400, "taskId_required", "需要 taskId"); return; }
      const result = await ledger.cancelTask(taskId, { executorStop: executorStop ?? (async () => {}) });
      if (result?.ok === false) {
        if (result.code === "not_found") { fail(res, 404, "task_not_found", `台账没有这个任务：${taskId}`); return; }
        fail(res, 409, result.code ?? "cancel_failed", result.error ?? "取消失败", result.status ? { status: result.status } : null);
        return;
      }
      res.status(202).json({
        ok: true,
        taskId,
        action: "cancel",
        event: "task.cancelled",
        noop: result.noop === true,
        status: result.task?.status ?? "cancelled",
        waveAutoClosed: result.waveAutoClosed === true,
      });
    } catch (err) {
      console.error("[tide-task-cancel] write failed:", err?.message ?? err);
      fail(res, 503, "cancel_failed", "取消失败", String(err?.message ?? err).slice(0, 200));
    }
  });

  // ── POST /api/tide/tasks/:id/ask ───────────────────────────────────────────
  // 追问续会话: 解析/校验/spawn 全部复用 tide-intervention-routes 的导出函数。
  // 无 sessionId → 409 具名拒绝, 且不写任何 "delivered" 事件（与 intervene 同规）。
  app.post(TASK_ASK_ROUTE, async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) { res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }); return; }
      if (!(posture?.localMode === true)) { writeWall(res); return; }
      if (tideReadTarget(dbFile).backend === "sqlite" && dbFile && !existsSync(dbFile)) { ledgerMissing(res); return; }
      const taskId = String(req.params?.id ?? "").trim();
      const v = validateInterveneBody({ taskId, action: "ask", text: req.body?.text });
      if (!v.ok) { fail(res, v.status, v.code, v.error); return; }
      const task = ledger.getTask(taskId);
      if (!task) { fail(res, 404, "task_not_found", `台账没有这个任务：${taskId}`); return; }
      const sessionId = sessionOf(task, ledger.listTaskEvents(taskId));
      if (!sessionId) {
        fail(res, 409, "ask_requires_session", "该任务没有记录 sessionId（worker 会话未知）：先从终端 tide ask --session 指定，或改用取消");
        return;
      }
      const recorded = ledger.recordAskEvent(taskId, {
        sessionId,
        cwd: runCwdOf(task),
        prompt: v.text,
        source: "board",
      });
      if (recorded?.ok === false) {
        fail(res, 503, "event_not_recorded", `台账未写入 task.ask（${recorded.code ?? "unknown"}）：未触发动作`);
        return;
      }
      const trigger = await askTriggerFn({ task, sessionId, text: v.text, by: user.email ?? null, ledger });
      res.status(202).json({
        ok: true,
        taskId,
        action: "ask",
        event: "task.ask",
        sessionId,
        eventId: recorded.eventId ?? null,
        trigger,
      });
    } catch (err) {
      console.error("[tide-task-ask] write failed:", err?.message ?? err);
      fail(res, 503, "ask_failed", "追问失败", String(err?.message ?? err).slice(0, 200));
    }
  });

  return { mounted: true, routes: [TASK_DETAIL_ROUTE, TASK_LANES_ROUTE, TASK_CANCEL_ROUTE, TASK_ASK_ROUTE] };
}
