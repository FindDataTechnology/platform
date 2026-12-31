// Chat history endpoints. Sessions are persisted to SQLite; the UI lists and
// views them read-only. Every session-scoped route is ownership-gated
// (add-session-ownership): the list is scoped to the requester, and
// read/delete/rename refuse a session the requester neither owns nor is
// admin for. With auth off there is one user (the machine owner) and the
// routes behave exactly as before.

import express from "express";
import { publicError } from "../../lib/error-redaction.js";

export function registerChatHistoryRoutes(ctx) {
  const { app, chatHistory } = ctx;

  // The REST gate: 403 on a foreign session, 404 on an unknown id. Auth-off
  // always passes (single-user contract).
  const gate = (req, id) => {
    const access = chatHistory.accessSession(req.user, id, {
      authEnabled: ctx.authEnabled,
      isAdmin: ctx.isAdminUser?.(req.user),
    });
    if (access.ok) return null;
    return access.reason === "forbidden"
      ? { status: 403, body: { error: "Session owner required" } }
      : { status: 404, body: { error: "session not found" } };
  };

  app.get("/api/chat-history/sessions", async (req, res) => {
    try {
      const scope = ctx.authEnabled
        ? ctx.isAdminUser?.(req.user)
          ? { includeAll: true }
          : { owner: req.user?.email ?? "" }
        : undefined;
      // Same feed semantics as the WS `sessions` event (slim-session-list-feed):
      // automation rounds are execution records, not conversations. The current
      // session stays listed so its row/title resolves.
      //
      // `?includeAutomated=1` is the ONE way back in, for verification only:
      // a test (or an operator) asking "did the cron round actually record its
      // session?" has no other read surface once both the sidebar and this feed
      // drop automated rows — asserting "it lands" through the filtered feed
      // would pass for the wrong reason (it can never land there).
      const includeAutomated = String(req.query.includeAutomated ?? "") === "1";
      const rows = await chatHistory.listSessions({
        ...scope,
        excludeAutomated: !includeAutomated,
      });
      const listed = chatHistory.ensureSessionInList(rows, chatHistory.currentSessionId(), scope);
      res.json({
        sessions: ctx.withTurnStatus(listed),
        current: chatHistory.currentSessionId(),
      });
    } catch (err) {
      console.error("[chat-history] list error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  app.get("/api/chat-history/sessions/:id", async (req, res) => {
    const denial = gate(req, req.params.id);
    if (denial) return res.status(denial.status).json(denial.body);
    try {
      const sess = await chatHistory.getSession(req.params.id);
      if (!sess) return res.status(404).json({ error: "Not found" });
      res.json(sess);
    } catch (err) {
      console.error("[chat-history] get error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Read-only export for zhiyu room hatching (add-zhiyu-room group 2): the
  // owner (or admin) pulls a bounded transcript window out of a session; the
  // gateway's room router seeds the new room from this. The session is only
  // ever READ here — hatching never writes back into the 1:1 stack.
  // window=last:<N> (1..1000) or window=all; a missing/malformed window is a
  // readable 400, because silently exporting "something" would hide the
  // caller's choice of what history to carry.
  app.get("/api/chat-history/sessions/:id/export", async (req, res) => {
    const denial = gate(req, req.params.id);
    if (denial) return res.status(denial.status).json(denial.body);
    const raw = String(req.query.window ?? "").trim();
    let window = null;
    if (raw === "all") {
      window = { kind: "all" };
    } else {
      const m = /^last:(\d+)$/.exec(raw);
      if (m) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 1000) window = { kind: "last", n };
      }
    }
    if (!window) {
      return res.status(400).json({ error: "window required: 'all' or 'last:<1..1000>'" });
    }
    try {
      const sess = await chatHistory.getSession(req.params.id);
      if (!sess) return res.status(404).json({ error: "Not found" });
      const all = sess.messages ?? [];
      const messages = window.kind === "last" ? all.slice(-window.n) : all;
      res.json({
        sessionId: sess.id,
        title: sess.title,
        window,
        totalMessages: all.length,
        messages,
      });
    } catch (err) {
      console.error("[chat-history] export error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  app.post("/api/chat-history/sessions", async (req, res) => {
    try {
      // Stamp the requester as owner (add-session-ownership): an ownerless
      // row is admin-only under auth-on, so an identity-less create would
      // hand back a session its own requester can never open.
      const owner = ctx.authEnabled ? req.user?.email ?? null : null;
      const id = await ctx.startNewSession(null, owner);
      res.json({ id });
    } catch (err) {
      console.error("[chat-history] new error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Hard-delete a session by id. 409 if the id is the currently-active session
  // (caller must switch first). 404 if the id does not exist. 403 if the
  // requester neither owns the session nor is admin. On success, every
  // connected client receives a refreshed, per-user-scoped `sessions` list so
  // the sidebar row disappears without a manual refetch.
  app.delete("/api/chat-history/sessions/:id", async (req, res) => {
    const { id } = req.params;
    const denial = gate(req, id);
    if (denial) return res.status(denial.status).json(denial.body);
    try {
      await chatHistory.deleteSession(id);
      ctx.sessionVersion = (ctx.sessionVersion || 0) + 1;
      res.json({ ok: true });
      void ctx.broadcastSessions();
    } catch (err) {
      if (err?.code === "active") return res.status(409).json({ error: err.message });
      if (err?.code === "not_found") return res.status(404).json({ error: err.message });
      console.error("[chat-history] delete error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Rename a session's title. 400 on validation (empty / overlong / control
  // chars); 404 if the id is unknown; 403 on a foreign session. The
  // `session_renamed` event reaches the connections viewing that session.
  app.patch("/api/chat-history/sessions/:id", express.json(), async (req, res) => {
    const { id } = req.params;
    const denial = gate(req, id);
    if (denial) return res.status(denial.status).json(denial.body);
    // Pin / unpin (sidebar-pinned-and-recent): same route, dispatched on the
    // body — a rename never carries `pinned`, so the two cannot collide.
    if (req.body && Object.hasOwn(req.body, "pinned")) {
      if (typeof req.body.pinned !== "boolean") {
        return res.status(400).json({ error: "pinned must be a boolean", code: "invalid_pinned" });
      }
      if (!chatHistory.setSessionPinned(id, req.body.pinned)) {
        return res.status(404).json({ error: `session ${id} not found`, code: "not_found" });
      }
      ctx.sessionVersion = (ctx.sessionVersion || 0) + 1;
      return res.json({ id, pinned: req.body.pinned });
    }
    try {
      const title = chatHistory.setTitle(id, req.body?.title);
      ctx.sessionVersion = (ctx.sessionVersion || 0) + 1;
      res.json({ id, title });
      ctx.sendToViewers(id, { type: "session_renamed", id, title });
    } catch (err) {
      if (err?.code === "not_found") return res.status(404).json({ error: err.message, code: err.code });
      if (err?.code === "empty" || err?.code === "too_long" || err?.code === "control_chars") {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      console.error("[chat-history] rename error:", err.message);
      res.status(500).json(publicError(err));
    }
  });
}
