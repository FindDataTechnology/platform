// ── Task thread routes (openspec: facet-task-conversations 2.1) ─────────────
//
//   GET  /api/tide/tasks/:id/thread?after=<cursor>&limit=<n>  — messages + state
//   POST /api/tide/tasks/:id/thread        {text, clientMsgId?, reply?}
//   POST /api/tide/tasks/:id/thread/claim  {ref?}     — human take-over
//   POST /api/tide/tasks/:id/thread/release           — hand back to ai
//   POST /api/tide/tasks/:id/thread/read   {cursor}   — advance read cursor
//   POST /api/tide/tasks/:id/thread/handoff {requestedBy?, note?} — seamless handoff
//   POST /api/tide/tasks/:id/thread/ticket/assign {assignee, assignedBy?} — ticket ownership
//   POST /api/tide/tasks/:id/thread/ticket/close  {conclusion, operator?} — close with audit
//   POST /api/tide/service-desk/presence   {ref?}     — agent online heartbeat
//   GET  /api/tide/service-desk/agents                — who is online now
//
// Handoff (blueprint service-desk, us-sd-seamless-handoff): the thread IS the
// service-desk conversation — all agent/customer messages stay in one place, so
// an online human agent opens the same thread and reads the complete history.
// With no agent online the customer gets a truthful waiting/async-ticket notice
// instead of a fake human owner (owner is left unassigned, never human; ticket
// visible in the inbox).
//
// POSTURE follows the sibling tide faces exactly (tide-task-routes.js): reads
// mount in both postures (anonymous → 401); writes answer 403
// `write_face_hosted` unless posture.localMode === true. Sending a message can
// spawn an agent turn (spends money, touches a worktree) — a hosted deployment
// must refuse it by NAME, never pretend.
//
// The thread store lives in facet's own sqlite, NEVER in the tide ledger (see
// task-threads.js header). Message replies run in the background: the POST
// answers 202 with the human row and `reply.state:"running"`; the AI/system
// row lands when the turn settles. One in-flight turn per task (409
// turn_in_flight) — two prompts against one ACP session corrupt its transcript.

import path from "node:path";
import { AGENT_ONLINE_WINDOW_MS, createThreadStore, MAX_MESSAGE_CHARS } from "./task-threads.js";

export const THREAD_ROUTE = "/api/tide/tasks/:id/thread";
export const THREAD_CLAIM_ROUTE = "/api/tide/tasks/:id/thread/claim";
export const THREAD_RELEASE_ROUTE = "/api/tide/tasks/:id/thread/release";
export const THREAD_READ_ROUTE = "/api/tide/tasks/:id/thread/read";
export const THREAD_HANDOFF_ROUTE = "/api/tide/tasks/:id/thread/handoff";
export const THREAD_TICKET_ASSIGN_ROUTE = "/api/tide/tasks/:id/thread/ticket/assign";
export const THREAD_TICKET_CLOSE_ROUTE = "/api/tide/tasks/:id/thread/ticket/close";
export const SERVICE_DESK_PRESENCE_ROUTE = "/api/tide/service-desk/presence";
export const SERVICE_DESK_AGENTS_ROUTE = "/api/tide/service-desk/agents";
/** The inbox: every thread with messages, last row + unread count. */
export const THREADS_INBOX_ROUTE = "/api/tide/threads";

export function registerTaskThreadRoutes(app, {
  resolveUser,
  posture = null,
  adminGroups = [],
  dbFile = null,
  dataRoot = null,
  // Seams (tests inject; production gets the real store + real turn runner).
  openStore = null,
  runTurn = null,
  // Hosted fallback (task-conversation-surface 2.1): injected by index.js via
  // createHostedTurn; forwarded through to runThreadTurn so a missing worker
  // runCwd (pod ≠ dispatch machine) runs an in-process turn instead.
  runHostedTurn = null,
  turnGate = null,
  getTask = null,
  listEvents = null,
  // Clock + presence window seams (tests inject deterministic time).
  now = () => Date.now(),
  agentOnlineWindowMs = AGENT_ONLINE_WINDOW_MS,
  log = console,
} = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerTaskThreadRoutes requires resolveUser(req)");
  const file = path.join(String(dataRoot ?? path.dirname(dbFile ?? ".")), "threads.db");
  const store = openStore ? openStore({ file }) : createThreadStore({ file });
  const gate = turnGate ?? defaultGate();
  const run = runTurn ?? defaultRunTurn();

  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };
  const fail = (res, status, code, reason) => res.status(status).json({ ok: false, code, error: { reason } });
  // Who may WRITE a thread: the local operator, or a deployment ADMIN. The
  // wave-dispatch wall (local-only) exists because dispatching bends the whole
  // board; a thread turn is the same lane as the hosted /api/session endpoint
  // (any signed-in user runs agent turns there), just scoped to a card — so
  // admins are the right floor: strictly narrower than /api/session, and the
  // production operator (ADMIN_GROUPS=platform) can actually converse.
  const mayWrite = (user) => {
    if (posture?.localMode === true) return true;
    const groups = Array.isArray(user?.groups) ? user.groups : [];
    return (adminGroups ?? []).some((g) => groups.includes(g));
  };
  const writeWall = (res) =>
    fail(res, 403, "write_face_hosted", "托管部署：线程写动作只对管理员开放（本机回环无登录时也开放）");

  const auth = (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  app.options(THREAD_ROUTE, (_req, res) => { corsRead(res); res.sendStatus(204); });

  // ── inbox: which conversations changed ────────────────────────────────────
  app.get(THREADS_INBOX_ROUTE, (req, res) => {
    corsRead(res);
    if (!auth(req, res)) return;
    const limit = Number(req.query?.limit ?? 200) || 200;
    const assignee = req.query?.assignee != null ? String(req.query.assignee) : null;
    const openOnly = req.query?.open === "1" || req.query?.open === "true";
    const status = req.query?.status != null ? String(req.query.status) : null;
    const inbox = store.listThreads({ limit, assignee, openOnly, status });
    res.json({ ...inbox, sampledAt: Date.now() });
  });

  // ── read: messages window + thread state ──────────────────────────────────
  app.get(THREAD_ROUTE, (req, res) => {
    corsRead(res);
    if (!auth(req, res)) return;
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const after = Number(req.query?.after ?? 0) || 0;
    const limit = Number(req.query?.limit ?? 200) || 200;
    const wantAll = req.query?.all === "1" || req.query?.all === "true";
    const page = wantAll ? store.listAllMessages(taskId) : store.listMessages(taskId, { after, limit });
    if (!page.ok) return fail(res, 400, page.code, page.code);
    const ticket = store.getTicket ? store.getTicket(taskId) : store.getHandoff(taskId);
    res.json({
      ok: true,
      taskId,
      state: store.readState(taskId),
      handoff: ticket,
      ticket,
      messages: page.messages,
      ...(wantAll ? { truncated: page.truncated === true } : {}),
      turnRunning: gate.isRunning(taskId),
      sampledAt: Date.now(),
    });
  });

  // ── write: post a message (optionally trigger an AI turn) ─────────────────
  app.post(THREAD_ROUTE, (req, res) => {
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const text = String(req.body?.text ?? "");
    if (!text.trim()) return fail(res, 400, "text_required", "消息不能为空");
    if (text.length > MAX_MESSAGE_CHARS) return fail(res, 400, "text_too_long", `text 超过 ${MAX_MESSAGE_CHARS} 字符`);
    const wantReply = req.body?.reply !== false;
    if (wantReply && gate.isRunning(taskId)) {
      return fail(res, 409, "turn_in_flight", "该任务已有一个 AI 回合在跑，等它结束再发");
    }
    const user = resolveUser(req);
    const who = user?.email ?? "local";
    const appended = store.appendMessage({
      taskId,
      kind: "human",
      author: who,
      body: text,
      clientMsgId: req.body?.clientMsgId ?? null,
    });
    if (!appended.ok) return fail(res, 400, appended.code, appended.code);
    // A live handoff keeps its owner: a waiting ticket must not be flipped to a
    // fake human owner by a customer follow-up, and an assigned thread belongs
    // to the human agent. Speaking in an ai-owned thread is the implicit
    // take-over (zhiyu room semantics); likewise an agent (any writer other
    // than the customer who requested the waiting ticket) speaking in it takes
    // the ticket over instead of leaving it unassigned while a human replies.
    const activeHandoff = (h) => (h && (h.status === "waiting" || h.status === "assigned") ? h : null);
    const beforeHandoff = activeHandoff(store.getHandoff(taskId));
    if (!beforeHandoff) {
      const state = store.readState(taskId);
      if (state.ownerKind !== "human") store.setOwner(taskId, { ownerKind: "human", ownerRef: who, now: now() });
    } else if (beforeHandoff.status === "waiting" && beforeHandoff.requestedBy && who !== beforeHandoff.requestedBy) {
      store.setOwner(taskId, { ownerKind: "human", ownerRef: who, now: now() });
      store.resolveHandoff(taskId, { agentRef: who, now: now() });
    }

    if (!wantReply) {
      res.status(202).json({ ok: true, message: appended.message, duplicate: appended.duplicate, reply: { state: "none" } });
      return;
    }
    const liveHandoff = activeHandoff(store.getHandoff(taskId));
    if (liveHandoff) {
      // Human handoff is active (assigned or waiting on an async ticket): the
      // AI stays silent so it never talks over the human / fakes a takeover.
      res.status(202).json({
        ok: true,
        message: appended.message,
        duplicate: appended.duplicate,
        reply: { state: "none", reason: liveHandoff.status === "waiting" ? "handoff_waiting" : "handoff_assigned" },
      });
      return;
    }
    if (appended.duplicate) {
      // A replay is the same message: the turn already ran (or is running).
      res.status(202).json({ ok: true, message: appended.message, duplicate: true, reply: { state: gate.isRunning(taskId) ? "running" : "already_answered" } });
      return;
    }
    if (!gate.tryStart(taskId)) {
      // Lost a race with another request — the message stays, the turn refuses.
      res.status(202).json({ ok: true, message: appended.message, reply: { state: "refused", code: "turn_in_flight" } });
      return;
    }
    // Fire and forget: the HTTP answer must not wait for a 180s turn.
    void Promise.resolve()
      .then(async () => {
        const task = typeof getTask === "function" ? await getTask(taskId) : null;
        const events = typeof listEvents === "function" ? await listEvents(taskId) : [];
        const r = await run({ task, events, text, runHostedTurn });
        const settledHandoff = activeHandoff(store.getHandoff(taskId));
        if (settledHandoff) {
          // The customer asked for a human while this AI turn was still
          // running: do not append the AI answer after the handoff notice.
          // The human continues from the thread history; the AI must not talk
          // over the handoff / make a waiting ticket look AI-answered.
          store.appendMessage({
            taskId,
            kind: "system",
            author: "tide",
            body:
              settledHandoff.status === "waiting"
                ? "已转人工等待客服，本次 AI 回合结果不再插入对话。"
                : "已转人工，本次 AI 回合结果不再插入对话。",
            meta: {
              code: "turn_suppressed_handoff",
              handoffStatus: settledHandoff.status,
              turnOk: r.ok === true,
              ...(r.ok ? {} : { turnCode: r.code ?? null }),
            },
          });
          return;
        }
        if (r.ok && String(r.text ?? "").trim()) {
          store.appendMessage({ taskId, kind: "ai", author: r.meta?.harness ?? "ai", body: r.text, meta: r.meta ?? null });
        } else if (r.ok) {
          // A settled turn with no text still happened — say so instead of
          // dropping it (an empty body would be refused by the store).
          store.appendMessage({
            taskId,
            kind: "system",
            author: "tide",
            body: "回合结束但未产出文本",
            meta: { code: "empty_reply", ...(r.meta ?? {}) },
          });
        } else {
          store.appendMessage({
            taskId,
            kind: "system",
            author: "tide",
            body: r.reason ?? r.code,
            meta: { code: r.code, durationMs: r.durationMs ?? null },
          });
        }
      })
      .catch((err) => {
        log?.error?.(`[task-thread] turn crashed: ${err?.message ?? err}`);
        store.appendMessage({
          taskId,
          kind: "system",
          author: "tide",
          body: String(err?.message ?? err).slice(0, 500),
          meta: { code: "turn_crashed" },
        });
      })
      .finally(() => gate.finish(taskId));
    res.status(202).json({ ok: true, message: appended.message, reply: { state: "running" } });
  });

  // ── ownership ─────────────────────────────────────────────────────────────
  app.post(THREAD_CLAIM_ROUTE, (req, res) => {
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const r = store.setOwner(taskId, { ownerKind: "human", ownerRef: req.body?.ref ?? resolveUser(req)?.email ?? "local" });
    if (!r.ok) return fail(res, 400, r.code, r.code);
    // Claiming a waiting async ticket assigns it to this human.
    const resolved = store.resolveHandoff(taskId, { agentRef: r.state.ownerRef, now: now() });
    res.json({ ok: true, state: r.state, handoff: resolved.handoff });
  });

  app.post(THREAD_RELEASE_ROUTE, (req, res) => {
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const r = store.setOwner(taskId, { ownerKind: "ai" });
    if (!r.ok) return fail(res, 400, r.code, r.code);
    // Releasing closes an active handoff so the AI may answer again.
    const returned = store.returnHandoff(taskId, { now: now() });
    res.json({ ok: true, state: r.state, handoff: returned.handoff });
  });

  // ── service desk: seamless human handoff ──────────────────────────────────
  app.post(THREAD_HANDOFF_ROUTE, (req, res) => {
    corsRead(res);
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const requestedBy = req.body?.requestedBy != null ? String(req.body.requestedBy) : (user0.email ?? "local");
    const note = req.body?.note != null ? String(req.body.note).slice(0, 1000) : null;
    const r = store.requestHandoff(taskId, { requestedBy, note, now: now(), onlineWindowMs: agentOnlineWindowMs });
    if (!r.ok) return fail(res, r.code === "thread_empty" ? 409 : 400, r.code, r.code);
    res.status(r.mode === "waiting" ? 202 : 200).json({ ok: true, ...r });
  });

  // ── service desk: ticket ownership (us-sd-ticket-ownership) ────────────────
  app.post(THREAD_TICKET_ASSIGN_ROUTE, (req, res) => {
    corsRead(res);
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const assignee = req.body?.assignee ?? req.body?.agentRef ?? req.body?.ref;
    if (assignee == null || !String(assignee).trim()) return fail(res, 400, "assignee_required", "需要指定工单负责人");
    const assignedBy = String(req.body?.assignedBy ?? user0.email ?? "local").trim();
    const note = req.body?.note != null ? String(req.body.note).slice(0, 1000) : null;
    const r = store.assignTicket(taskId, { assignee, assignedBy, note, now: now() });
    if (!r.ok) return fail(res, r.code === "thread_empty" ? 409 : 400, r.code, r.code);
    res.json({ ok: true, ...r });
  });

  app.post(THREAD_TICKET_CLOSE_ROUTE, (req, res) => {
    corsRead(res);
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const conclusion = req.body?.conclusion == null ? "" : String(req.body.conclusion);
    if (!conclusion.trim()) return fail(res, 400, "conclusion_required", "结单必须填写结论");
    const operator = String(req.body?.operator ?? user0.email ?? "local").trim();
    const r = store.closeTicket(taskId, { conclusion, operator, now: now() });
    if (!r.ok) return fail(res, r.code === "ticket_not_found" ? 404 : 400, r.code, r.code);
    res.json({ ok: true, ...r });
  });

  app.post(SERVICE_DESK_PRESENCE_ROUTE, (req, res) => {
    corsRead(res);
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const ref = String(req.body?.ref ?? user0.email ?? "local").trim();
    if (!ref) return fail(res, 400, "agent_ref_required", "需要客服标识");
    const at = now();
    const hb = store.heartbeatAgent(ref, { now: at });
    if (!hb.ok) return fail(res, 400, hb.code, hb.code);
    const online = store.listOnlineAgents({ now: at, withinMs: agentOnlineWindowMs });
    res.json({ ok: true, agent: hb.agent, agents: online.agents, withinMs: online.withinMs });
  });

  app.get(SERVICE_DESK_AGENTS_ROUTE, (req, res) => {
    corsRead(res);
    if (!auth(req, res)) return;
    const online = store.listOnlineAgents({ now: now(), withinMs: agentOnlineWindowMs });
    res.json({ ok: true, agents: online.agents, withinMs: online.withinMs, sampledAt: Date.now() });
  });

  app.post(THREAD_READ_ROUTE, (req, res) => {
    const user0 = auth(req, res);
    if (!user0) return;
    if (!mayWrite(user0)) return writeWall(res);
    const taskId = String(req.params?.id ?? "").trim();
    if (!taskId) return fail(res, 400, "taskId_required", "需要 taskId");
    const cursor = Number(req.body?.cursor ?? 0);
    if (!Number.isFinite(cursor) || cursor < 0) return fail(res, 400, "cursor_invalid", "cursor 必须是非负数");
    const r = store.advanceRead(taskId, cursor);
    if (!r.ok) return fail(res, 400, r.code, r.code);
    res.json({ ok: true, state: r.state });
  });

  return {
    mounted: true,
    store,
    routes: [
      THREAD_ROUTE,
      THREADS_INBOX_ROUTE,
      THREAD_CLAIM_ROUTE,
      THREAD_RELEASE_ROUTE,
      THREAD_READ_ROUTE,
      THREAD_HANDOFF_ROUTE,
      THREAD_TICKET_ASSIGN_ROUTE,
      THREAD_TICKET_CLOSE_ROUTE,
      SERVICE_DESK_PRESENCE_ROUTE,
      SERVICE_DESK_AGENTS_ROUTE,
    ],
  };
}

// Lazy singletons so tests inject deterministic seams without loading the
// real ledger/harness machinery at import time.
function defaultGate() {
  const running = new Set();
  return {
    tryStart(taskId) {
      const id = String(taskId ?? "").trim();
      if (!id || running.has(id)) return false;
      running.add(id);
      return true;
    },
    finish(taskId) {
      running.delete(String(taskId ?? "").trim());
    },
    isRunning(taskId) {
      return running.has(String(taskId ?? "").trim());
    },
  };
}

function defaultRunTurn() {
  return async (args) => {
    const { runThreadTurn } = await import("./task-thread-replier.js");
    return runThreadTurn(args);
  };
}
