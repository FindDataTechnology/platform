// ── Agent message center read API (openspec: add-facet-comm-center) ──────────
//
// Projection over the single `agent_messages` ledger: list (to/state/overdue/
// thread/q/limit), one message + its thread, and three actions (ack/resolve/
// reply) that go through the same store.transition()/createEnvelope() state
// machine as the CLI. No new table, no copied rows, no second state machine.

import { AgentMessageError } from "../../lib/agent-message.js";
import {
  parseListQuery,
  sortForList,
  sortForThread,
  matchesQuery,
  filterOverdue,
  buildReplyEnvelope,
} from "../../lib/agent-message-center.js";
import { openAgentMessageDb, createAgentMessageStore } from "../../lib/agent-message-store.js";

export function registerAgentMessageRoutes(app, ctx = {}) {
  // 身份来源（2026-12-25 接入 facet）：平台应用由 auth 中间件写 req.user；
  // facet 应用没有 req.user，而是每个路由模块自己调 resolveUser(req)。
  // ctx.resolveUser 存在时优先用它，其余口径（authEnabled 关=cell 主人）不变。
  const resolveUser = (req) =>
    req.user ??
    (typeof ctx.resolveUser === "function" ? ctx.resolveUser(req) : null) ??
    (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });

  function getStore() {
    if (ctx.store) return ctx.store;
    if (typeof ctx.getStore === "function") return ctx.getStore();
    const { db } = openAgentMessageDb({ env: ctx.env || process.env, sqlitePath: ctx.sqlitePath || null });
    return createAgentMessageStore(db);
  }

  function requireUser(req, res) {
    const user = resolveUser(req);
    if (!user?.email) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    return user;
  }

  // Requester address for audit fields: user:<email> when authenticated,
  // user:owner on an auth-off host (same posture as /api/inbox).
  // facet 的口径是 ctx.resolveUser(req)（不写 req.user）；只认 req.user 会把
  // reply 的 from 弄成 null → invalid_address（本地 /comm 实测 400，2026-12-25）。
  function actor(req) {
    const user = req.user ?? (typeof ctx.resolveUser === "function" ? ctx.resolveUser(req) : null);
    if (user?.email) return `user:${user.email}`;
    if (ctx?.authEnabled) return null;
    return "user:owner";
  }

  function sendError(res, err) {
    if (err instanceof AgentMessageError) {
      const code = err.code;
      if (code === "not_found") return res.status(404).json({ error: "not_found", message: err.message });
      if (code === "illegal_transition") {
        return res.status(409).json({ error: "illegal_transition", message: err.message });
      }
      if (String(code).startsWith("invalid_address")) {
        return res.status(400).json({ error: "invalid_address", message: err.message });
      }
      if (code === "invalid_state" || code === "unknown_state") {
        return res.status(400).json({ error: "invalid_state", message: err.message });
      }
      if (code === "invalid_limit") return res.status(400).json({ error: "invalid_limit", message: err.message });
      return res.status(400).json({ error: code, message: err.message });
    }
    console.error("[agent-messages] failed:", err?.message || err);
    return res.status(500).json({ error: "internal_error", message: String(err?.message ?? err).slice(0, 200) });
  }

  app.get("/api/agent-messages", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const q = parseListQuery(req.query || {});
      const store = getStore();
      const now = Date.now();
      let messages;
      if (q.overdue) {
        messages = filterOverdue(
          store.overdue(now, { to: q.to, states: q.states, thread: q.thread, q: q.q }),
          {
            now,
            to: q.to,
            state: q.state,
            q: q.q,
            thread: q.thread,
          },
        ).slice(0, q.limit);
      } else if (q.thread) {
        messages = sortForThread(
          store
            .listThread(q.thread, { to: q.to, states: q.states, q: q.q, limit: q.limit })
            .filter((m) => matchesQuery(m, { to: q.to, state: q.state, q: q.q })),
        ).slice(0, q.limit);
      } else if (q.q) {
        messages = sortForList(
          store.searchMessages({ q: q.q, to: q.to, states: q.states, limit: q.limit }),
        ).slice(0, q.limit);
      } else {
        messages = sortForList(store.listAll({ states: q.states, to: q.to, limit: q.limit })).slice(0, q.limit);
      }
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, count: messages.length, messages });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/agent-messages/:id", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const store = getStore();
      const message = store.getById(req.params.id);
      if (!message) return res.status(404).json({ error: "not_found" });
      const thread = sortForThread(store.listThread(message.threadId));
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, message, thread });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/agent-messages/:id/ack", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const store = getStore();
      const message = store.transition(req.params.id, "acked", { by: actor(req), now: Date.now() });
      res.json({ ok: true, message });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/agent-messages/:id/resolve", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const store = getStore();
      const note = req.body && req.body.note != null ? String(req.body.note) : null;
      const message = store.transition(req.params.id, "resolved", {
        by: actor(req),
        now: Date.now(),
        note,
      });
      res.json({ ok: true, message });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/agent-messages/:id/reply", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body.body === "string" ? req.body.body.trim() : "";
      if (!body) return res.status(400).json({ error: "invalid_body", message: "body is required" });
      const store = getStore();
      const parent = store.getById(req.params.id);
      if (!parent) return res.status(404).json({ error: "not_found" });
      const now = Date.now();
      const from = actor(req);
      const title =
        req.body && typeof req.body.title === "string" && req.body.title.trim() ? req.body.title.trim() : null;
      // buildReplyEnvelope checks the state machine BEFORE any write; store.reply
      // then inserts the reply and moves the parent to `answered` in one
      // transaction, so a refused/failed parent transition leaves no orphan.
      const envelope = buildReplyEnvelope(parent, { from, body, title, now });
      const out = store.reply(parent.id, envelope, { by: from, now });
      res.json({ ok: true, reply: out.reply, parent: out.parent });
    } catch (err) {
      sendError(res, err);
    }
  });
}