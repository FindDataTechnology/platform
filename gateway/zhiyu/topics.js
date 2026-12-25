// ── Zhiyu topic/issue message center + OpenConnector adapter (zhiyu-topics) ──
//
// A topic is a LONG-LIVED public room: one durable place for a matter that
// people and agents keep returning to. It is deliberately built on the existing
// room kernel (`zy_rooms` + `zy_room_messages` + members + identity links) so
// there is no second message ledger:
//
//   - topic metadata rides on zy_rooms (room_kind='topic', status/tags/refs)
//   - messages are still room messages; the owner can pin one as a conclusion
//   - obligations/requests still belong to the platform `agent_messages` ledger
//     (a topic message may reference them, but this route never invents a
//     second obligation store)
//   - agents post through the existing agent member lane (or the comm adapter),
//     and the inbound webhook attributes posts to an `agent` seat — never human.
//
// Third-party plugins are edge adapters to the internal connector project
// (`open-connector-mt`): this module stores only provider/action routing,
// templates, run logs and a hashed inbound token; provider credentials stay in
// OpenConnector and never pass through Zhiyu.

import crypto from "node:crypto";
import express from "express";
import { createOpenConnectorClient, OpenConnectorError } from "./open-connector.js";

const TOPIC_STATUSES = new Set(["open", "resolved", "archived"]);
const DIRECTIONS = new Set(["outbound", "inbound", "both"]);
const ACTION_RE = /^[a-z0-9_]+\.[A-Za-z0-9_]+$/;
const INBOUND_BODY_LIMIT = "64kb";

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const mintInboundToken = () => `zyt_${crypto.randomBytes(24).toString("hex")}`;

function normalizeList(raw, { maxItems = 12, maxChars = 64 } = {}) {
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === "string") arr = raw.split(/[\n,，]/);
  const out = [];
  for (const item of arr) {
    const s = String(item ?? "").trim().slice(0, maxChars);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseJsonObject(raw, field, { maxChars = 16_000, allowNull = true } = {}) {
  if (raw === null || raw === undefined || raw === "") return { value: allowNull ? null : {} };
  let value = raw;
  if (typeof raw === "string") {
    if (raw.length > maxChars) return { error: `${field} too large` };
    try {
      value = JSON.parse(raw);
    } catch {
      return { error: `${field} 不是合法 JSON` };
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: `${field} 必须是 JSON 对象` };
  }
  if (JSON.stringify(value).length > maxChars) return { error: `${field} too large` };
  return { value };
}

function lookupVar(vars, path) {
  return String(path)
    .split(".")
    .reduce((cur, key) => (cur && typeof cur === "object" ? cur[key] : undefined), vars);
}

function renderTemplate(value, vars, missing) {
  if (typeof value === "string") {
    return value.replace(/\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g, (_m, path) => {
      const v = lookupVar(vars, path);
      if (v === undefined || v === null) {
        missing.add(path);
        return "";
      }
      return String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => renderTemplate(v, vars, missing));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderTemplate(v, vars, missing);
    return out;
  }
  return value;
}

function lastDialogueMessage(store, roomId) {
  const rows = store.messagesTail(roomId, 60);
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i];
    if (m.kind === "human" || m.kind === "agent") return m;
  }
  return null;
}

function topicVars(store, room, message = null) {
  const conclusions = store.pinnedMessages(room.id);
  const last = message ?? lastDialogueMessage(store, room.id);
  const tags = Array.isArray(room.tags) ? room.tags : [];
  const refs = Array.isArray(room.refs) ? room.refs : [];
  const status = room.topicStatus || "open";
  const conclusionsText = conclusions.map((m) => `- ${String(m.content ?? "").trim()}`).join("\n");
  const lines = [
    `${room.title || room.id}（${status}）`,
    tags.length ? `标签：${tags.join("、")}` : null,
    refs.length ? `关联：${refs.join("、")}` : null,
    conclusionsText ? `结论：\n${conclusionsText}` : null,
    last ? `最近消息：\n${String(last.content ?? "").trim()}` : null,
  ].filter(Boolean);
  return {
    topic: {
      id: room.id,
      title: room.title || room.id,
      status,
      tags: tags.join(", "),
      refs: refs.join("\n"),
      url: `/zhiyu/${room.id}`,
    },
    title: room.title || room.id,
    status,
    tags: tags.join(", "),
    refs: refs.join("\n"),
    url: `/zhiyu/${room.id}`,
    ownerEmail: room.ownerEmail,
    message: last ? String(last.content ?? "") : "",
    messageSeq: last?.seq ?? null,
    conclusions: conclusionsText,
    digest: lines.join("\n\n"),
    now: new Date().toISOString(),
  };
}

function errorPayload(err) {
  const status =
    err instanceof OpenConnectorError
      ? err.code === "open_connector_unconfigured"
        ? 503
        : err.code === "invalid_input"
          ? 400
          : err.code === "unknown_action"
            ? 404
            : err.code === "connection_not_allowed"
              ? 403
              : 502
      : 500;
  return { status, body: { error: String(err?.message ?? err), code: err?.code ?? "internal_error" } };
}

export function registerZhiyuTopics(
  app,
  { store, resolveUser, rejectUnauthenticated, env = process.env, connector = null, fetchImpl = null } = {},
) {
  if (!store) throw new Error("registerZhiyuTopics requires store");
  const client =
    connector ??
    createOpenConnectorClient({
      baseUrl: env.OPEN_CONNECTOR_URL || env.ZHIYU_OPEN_CONNECTOR_URL || "",
      token: env.OPEN_CONNECTOR_TOKEN || env.OOMOL_CONNECT_TOKEN || "",
      fetchImpl: fetchImpl ?? globalThis.fetch,
    });

  function access(req, res, roomId) {
    const user = resolveUser(req);
    if (!user) {
      rejectUnauthenticated(req, res);
      return null;
    }
    const room = store.roomGet(roomId);
    if (!room || room.kind !== "topic") {
      res.status(404).json({ error: "not found" });
      return null;
    }
    const members = store.membersOf(roomId);
    const email = String(user.email ?? "").trim().toLowerCase();
    const lower = (v) => String(v ?? "").trim().toLowerCase();
    const myUser = members.find((m) => m.kind === "user" && lower(m.ref) === email && m.state === "active");
    const myFacade = members.find((m) => m.kind === "facade" && lower(m.onBehalfOf) === email && m.state === "active");
    const isOwner = lower(room.ownerEmail) === email;
    if (!isOwner && !myUser && !myFacade) {
      res.status(404).json({ error: "not found" });
      return null;
    }
    return { user, room, members, myUser, myFacade, isOwner };
  }

  const topicView = (room) => ({ ...room, stats: store.topicStats(room.id) });

  // ── Connector catalog / status (read-only proxy) ────────────────────────────
  app.get("/api/zhiyu/connectors/status", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    const status = await client.status();
    res.json({ ok: true, ...status });
  });

  app.get("/api/zhiyu/connectors/providers", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    try {
      const out = await client.listProviders({ q: req.query.q, limit: req.query.limit });
      res.json({ ok: true, ...out });
    } catch (err) {
      const e = errorPayload(err);
      res.status(e.status).json(e.body);
    }
  });

  app.get("/api/zhiyu/connectors/actions", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    try {
      const out = await client.searchActions({ q: req.query.q, service: req.query.service, limit: req.query.limit });
      res.json({ ok: true, ...out });
    } catch (err) {
      const e = errorPayload(err);
      res.status(e.status).json(e.body);
    }
  });

  app.get("/api/zhiyu/connectors/actions/:actionId", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    try {
      const action = await client.getAction(req.params.actionId);
      res.json({ ok: true, action });
    } catch (err) {
      const e = errorPayload(err);
      res.status(e.status).json(e.body);
    }
  });

  // ── Inbound webhook (token-authenticated, no human session) ────────────────
  // A connector trigger, mailbox bridge, or third-party webhook posts here.
  // The message is attributed to an `agent` seat named after the plugin, never
  // to a human, and externalId makes retries idempotent.
  app.post("/api/zhiyu/topics/inbound/:token", express.json({ limit: INBOUND_BODY_LIMIT }), (req, res) => {
    const token = String(req.params.token ?? "").trim();
    if (!/^zyt_[0-9a-f]{48}$/.test(token)) return res.status(404).json({ error: "not found" });
    const pluginRow = store.pluginByTokenHash(sha256(token));
    if (!pluginRow || !pluginRow.enabled || (pluginRow.direction !== "inbound" && pluginRow.direction !== "both")) {
      return res.status(404).json({ error: "not found" });
    }
    const room = store.roomGet(pluginRow.room_id);
    if (!room || room.kind !== "topic") return res.status(404).json({ error: "not found" });

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const text = String(body.text ?? body.content ?? "").trim();
    const subject = String(body.subject ?? "").trim().slice(0, 300);
    const from = String(body.from ?? body.sender ?? "").trim().slice(0, 200);
    const externalId = String(body.externalId ?? body.id ?? "").trim().slice(0, 200) || null;
    if (!text) return res.status(400).json({ error: "text required" });
    if (text.length > 16_000) return res.status(400).json({ error: "text too long" });

    if (externalId) {
      const existing = store.inboundGet(pluginRow.id, externalId);
      if (existing) return res.json({ ok: true, seq: existing.seq, duplicate: true });
    }

    const plugin = store.pluginPublic(pluginRow);
    try {
      const member = store.memberEnsure({
        roomId: room.id,
        kind: "agent",
        ref: `connector:${plugin.provider}`,
        display: `${plugin.name || plugin.provider}（连接器插件）`,
        historyGrant: "join_from",
        invitedBy: `topic-plugin:${plugin.id}`,
      });
      const content = subject ? `**${subject}**\n\n${text}` : text;
      const appended = store.messageAppend({
        roomId: room.id,
        kind: "agent",
        senderMemberId: member.id,
        fromAgent: 1,
        content,
        // No `provenance` here: that flag means "carried history" in the room
        // UI. An inbound mail/connector post is a live agent-seat message; its
        // source stays in meta.source for traceability.
        clientMsgId: externalId ? `inbound:${plugin.id}:${externalId}` : null,
        meta: {
          source: {
            channel: "connector_inbound",
            provider: plugin.provider,
            pluginId: plugin.id,
            pluginName: plugin.name,
            from: from || null,
            subject: subject || null,
            externalId,
          },
        },
      });
      if (externalId) store.inboundAdd({ pluginId: plugin.id, externalId, roomId: room.id, seq: appended.seq });
      store.pluginRunAdd({
        pluginId: plugin.id,
        roomId: room.id,
        direction: "inbound",
        status: "ok",
        seq: appended.seq,
        request: { from: from || null, subject: subject || null, externalId, chars: text.length },
        response: { seq: appended.seq, duplicate: Boolean(appended.duplicate) },
      });
      store.pluginMarkRun(plugin.id, { status: "ok", direction: "inbound" });
      res.json({ ok: true, seq: appended.seq, duplicate: Boolean(appended.duplicate) });
    } catch (err) {
      console.error(`[zhiyu:topics] inbound ingest failed for ${room.id}:`, err?.message || err);
      res.status(500).json({ error: "inbound ingest failed" });
    }
  });

  // ── Topics CRUD ─────────────────────────────────────────────────────────────
  app.post("/api/zhiyu/topics", express.json({ limit: "32kb" }), (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    const title = String(req.body?.title ?? "").trim().slice(0, 120);
    if (!title) return res.status(400).json({ error: "title required" });
    const tags = normalizeList(req.body?.tags, { maxItems: 12, maxChars: 32 });
    const refs = normalizeList(req.body?.refs, { maxItems: 20, maxChars: 200 });
    const description = String(req.body?.description ?? "").trim().slice(0, 4000);
    const room = store.roomCreate({
      title,
      ownerEmail: user.email,
      idleMinutes: 0, // long-lived: never auto-close on idle
      kind: "topic",
      topicStatus: "open",
      tags,
      refs,
    });
    const ownerMember = store.memberAdd({
      roomId: room.id,
      kind: "user",
      ref: user.email,
      display: user.email,
      invitedBy: user.email,
    });
    if (description) {
      store.messageAppend({
        roomId: room.id,
        kind: "human",
        senderMemberId: ownerMember.id,
        content: description,
      });
    }
    store.messageAppend({
      roomId: room.id,
      kind: "system",
      content: "",
      meta: { event: "topic_created", by: user.email, status: "open", tags, refs },
    });
    res.json({
      ok: true,
      topic: topicView(room),
      room: store.roomGet(room.id),
      members: store.membersOf(room.id),
      myMemberId: ownerMember.id,
    });
  });

  app.get("/api/zhiyu/topics", (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    const wanted = String(req.query.status ?? "").trim();
    const q = String(req.query.q ?? "").trim().toLowerCase();
    let topics = store
      .roomListFor(user.email)
      .filter((r) => r.kind === "topic")
      .map(topicView);
    if (wanted && wanted !== "all") topics = topics.filter((t) => (t.topicStatus || "open") === wanted);
    if (q) {
      topics = topics.filter((t) =>
        `${t.title} ${(t.tags || []).join(" ")} ${(t.refs || []).join(" ")} ${t.ownerEmail}`.toLowerCase().includes(q),
      );
    }
    res.json({ ok: true, topics });
  });

  app.get("/api/zhiyu/topics/:id", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    res.json({
      ok: true,
      topic: topicView(auth.room),
      room: auth.room,
      members: auth.members,
      myMemberId: auth.myUser?.id ?? null,
      isOwner: auth.isOwner,
      plugins: store.pluginsOf(auth.room.id),
      conclusions: store.pinnedMessages(auth.room.id),
    });
  });

  app.patch("/api/zhiyu/topics/:id", express.json({ limit: "32kb" }), (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const patch = {};
    const changed = [];
    if (req.body?.title !== undefined) {
      const title = String(req.body.title).trim().slice(0, 120);
      if (!title) return res.status(400).json({ error: "title required" });
      if (title !== auth.room.title) {
        patch.title = title;
        changed.push("title");
      }
    }
    if (req.body?.status !== undefined) {
      const status = String(req.body.status).trim();
      if (!TOPIC_STATUSES.has(status)) return res.status(400).json({ error: "status must be open|resolved|archived" });
      if (status !== (auth.room.topicStatus || "open")) {
        patch.status = status;
        changed.push("status");
      }
    }
    if (req.body?.tags !== undefined) {
      patch.tags = normalizeList(req.body.tags, { maxItems: 12, maxChars: 32 });
      changed.push("tags");
    }
    if (req.body?.refs !== undefined) {
      patch.refs = normalizeList(req.body.refs, { maxItems: 20, maxChars: 200 });
      changed.push("refs");
    }
    const room = Object.keys(patch).length ? store.topicPatch(auth.room.id, patch) : auth.room;
    if (changed.length) {
      store.messageAppend({
        roomId: room.id,
        kind: "system",
        content: "",
        meta: {
          event: "topic_updated",
          by: auth.user.email,
          changed,
          ...(patch.status ? { status: patch.status } : {}),
          ...(patch.title ? { title: patch.title } : {}),
        },
      });
    }
    res.json({ ok: true, topic: topicView(room), room });
  });

  // Pin / unpin one message as a conclusion (owner only).
  app.post("/api/zhiyu/topics/:id/messages/:seq/pin", express.json({ limit: "8kb" }), (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const seq = Number(req.params.seq);
    if (!Number.isInteger(seq) || seq <= 0) return res.status(400).json({ error: "invalid seq" });
    const pinned = req.body?.pinned === undefined ? true : Boolean(req.body.pinned);
    const kind = req.body?.kind === "important" ? "important" : "conclusion";
    const message = store.messagePin(auth.room.id, seq, { pinned, kind, by: auth.user.email });
    if (!message) return res.status(404).json({ error: "message not found" });
    res.json({ ok: true, message, conclusions: store.pinnedMessages(auth.room.id) });
  });

  app.get("/api/zhiyu/topics/:id/conclusions", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    res.json({ ok: true, conclusions: store.pinnedMessages(auth.room.id) });
  });

  // ── Topic plugins (OpenConnector actions + inbound webhook) ─────────────────
  app.get("/api/zhiyu/topics/:id/plugins", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    res.json({ ok: true, plugins: store.pluginsOf(auth.room.id), connectorConfigured: Boolean(client.configured) });
  });

  app.post("/api/zhiyu/topics/:id/plugins", express.json({ limit: "32kb" }), async (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const actionId = String(req.body?.actionId ?? "").trim();
    if (!ACTION_RE.test(actionId)) {
      return res.status(400).json({ error: "actionId 格式应为 provider.action" });
    }
    const rawDirection = String(req.body?.direction ?? "outbound").trim();
    if (!DIRECTIONS.has(rawDirection)) {
      return res.status(400).json({ error: "direction must be outbound|inbound|both" });
    }
    const templateParsed = parseJsonObject(req.body?.inputTemplate, "inputTemplate", { maxChars: 16_000 });
    if (templateParsed.error) return res.status(400).json({ error: templateParsed.error });
    const configParsed = parseJsonObject(req.body?.config, "config", { maxChars: 8_000 });
    if (configParsed.error) return res.status(400).json({ error: configParsed.error });

    let action;
    try {
      action = await client.getAction(actionId);
    } catch (err) {
      const e = errorPayload(err);
      return res.status(e.status).json(e.body);
    }
    const provider = String(req.body?.provider || action?.service || actionId.split(".")[0])
      .trim()
      .slice(0, 80);
    const inboundToken = rawDirection === "inbound" || rawDirection === "both" ? mintInboundToken() : null;
    const plugin = store.pluginCreate({
      roomId: auth.room.id,
      name: String(req.body?.name ?? "").trim() || `${action?.service || provider} · ${actionId.split(".").pop()}`,
      provider,
      actionId,
      connectionName: req.body?.connectionName ? String(req.body.connectionName).trim() : null,
      direction: rawDirection,
      inputTemplate: templateParsed.value ?? (rawDirection === "inbound" ? null : {}),
      config: configParsed.value,
      inboundTokenHash: inboundToken ? sha256(inboundToken) : null,
      createdBy: auth.user.email,
    });
    store.messageAppend({
      roomId: auth.room.id,
      kind: "system",
      content: "",
      meta: {
        event: "topic_plugin_added",
        by: auth.user.email,
        pluginId: plugin.id,
        provider: plugin.provider,
        actionId: plugin.actionId,
        direction: plugin.direction,
      },
    });
    const base = `${req.protocol}://${req.get("host")}`;
    res.json({
      ok: true,
      plugin,
      ...(inboundToken
        ? {
            inboundToken,
            inboundPath: `/api/zhiyu/topics/inbound/${inboundToken}`,
            inboundUrl: `${base}/api/zhiyu/topics/inbound/${inboundToken}`,
          }
        : {}),
      action: {
        id: action?.id,
        service: action?.service,
        description: action?.description,
        inputSchema: action?.inputSchema,
      },
    });
  });

  app.patch("/api/zhiyu/topics/:id/plugins/:pluginId", express.json({ limit: "32kb" }), (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.pluginRaw(req.params.pluginId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    const patch = {};
    if (req.body?.name !== undefined) patch.name = String(req.body.name).trim();
    if (req.body?.connectionName !== undefined) {
      patch.connectionName = req.body.connectionName ? String(req.body.connectionName).trim() : null;
    }
    if (req.body?.enabled !== undefined) patch.enabled = Boolean(req.body.enabled);
    if (req.body?.inputTemplate !== undefined) {
      const t = parseJsonObject(req.body.inputTemplate, "inputTemplate", { maxChars: 16_000 });
      if (t.error) return res.status(400).json({ error: t.error });
      patch.inputTemplate = t.value;
    }
    if (req.body?.config !== undefined) {
      const c = parseJsonObject(req.body.config, "config", { maxChars: 8_000 });
      if (c.error) return res.status(400).json({ error: c.error });
      patch.config = c.value;
    }
    let minted = null;
    if (req.body?.direction !== undefined) {
      const dir = String(req.body.direction).trim();
      if (!DIRECTIONS.has(dir)) return res.status(400).json({ error: "direction must be outbound|inbound|both" });
      patch.direction = dir;
      if (dir === "outbound") {
        patch.inboundTokenHash = null;
      } else if (!existing.inbound_token_hash) {
        minted = mintInboundToken();
        patch.inboundTokenHash = sha256(minted);
      }
    }
    const plugin = store.pluginUpdate(existing.id, patch);
    const base = `${req.protocol}://${req.get("host")}`;
    res.json({
      ok: true,
      plugin,
      ...(minted
        ? {
            inboundToken: minted,
            inboundPath: `/api/zhiyu/topics/inbound/${minted}`,
            inboundUrl: `${base}/api/zhiyu/topics/inbound/${minted}`,
          }
        : {}),
    });
  });

  app.post("/api/zhiyu/topics/:id/plugins/:pluginId/inbound-token/rotate", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.pluginRaw(req.params.pluginId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    if (existing.direction === "outbound") {
      return res.status(400).json({ error: "outbound plugin has no inbound token; set direction to inbound or both first" });
    }
    const token = mintInboundToken();
    const plugin = store.pluginUpdate(existing.id, { inboundTokenHash: sha256(token) });
    const base = `${req.protocol}://${req.get("host")}`;
    res.json({
      ok: true,
      plugin,
      inboundToken: token,
      inboundPath: `/api/zhiyu/topics/inbound/${token}`,
      inboundUrl: `${base}/api/zhiyu/topics/inbound/${token}`,
    });
  });

  app.delete("/api/zhiyu/topics/:id/plugins/:pluginId", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.pluginRaw(req.params.pluginId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    store.pluginDelete(existing.id);
    store.messageAppend({
      roomId: auth.room.id,
      kind: "system",
      content: "",
      meta: { event: "topic_plugin_removed", by: auth.user.email, pluginId: existing.id },
    });
    res.json({ ok: true });
  });

  app.get("/api/zhiyu/topics/:id/plugins/:pluginId/runs", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    const existing = store.pluginRaw(req.params.pluginId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    res.json({ ok: true, runs: store.pluginRunsOf(existing.id, req.query.limit) });
  });

  app.post("/api/zhiyu/topics/:id/plugins/:pluginId/run", express.json({ limit: "16kb" }), async (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.pluginRaw(req.params.pluginId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    const plugin = store.pluginPublic(existing);
    if (!plugin.enabled) return res.status(409).json({ error: "plugin disabled" });
    if (plugin.direction === "inbound") {
      return res.status(400).json({ error: "inbound-only plugin cannot be executed outbound" });
    }

    let message = null;
    if (req.body?.seq !== undefined && req.body.seq !== null) {
      const seq = Number(req.body.seq);
      if (!Number.isInteger(seq) || seq <= 0) return res.status(400).json({ error: "invalid seq" });
      message = store.messageAt(auth.room.id, seq);
      if (!message) return res.status(404).json({ error: "message not found" });
    }
    const vars = topicVars(store, auth.room, message);
    const template = plugin.inputTemplate && typeof plugin.inputTemplate === "object" ? plugin.inputTemplate : {};
    const missing = new Set();
    const input = renderTemplate(template, vars, missing);
    if (missing.size > 0) {
      return res.status(400).json({ error: `模板包含未知变量：${[...missing].join(", ")}`, missing: [...missing] });
    }

    try {
      const data = await client.executeAction(plugin.actionId, input, { connectionName: plugin.connectionName });
      const run = store.pluginRunAdd({
        pluginId: plugin.id,
        roomId: auth.room.id,
        direction: "outbound",
        status: "ok",
        seq: message?.seq ?? vars.messageSeq ?? null,
        request: { actionId: plugin.actionId, connectionName: plugin.connectionName, input },
        response: data,
      });
      store.pluginMarkRun(plugin.id, { status: "ok", direction: "outbound" });
      const sys = store.messageAppend({
        roomId: auth.room.id,
        kind: "system",
        content: "",
        provenance: `plugin:${plugin.id}`,
        meta: {
          event: "topic_plugin_run",
          pluginId: plugin.id,
          pluginName: plugin.name,
          provider: plugin.provider,
          actionId: plugin.actionId,
          status: "ok",
          runId: run.id,
          seq: message?.seq ?? null,
        },
      });
      const serialized = JSON.stringify(data ?? null);
      res.json({
        ok: true,
        run,
        seq: sys.seq,
        result: serialized && serialized.length > 16_000 ? { truncated: true, preview: serialized.slice(0, 16_000) } : (data ?? null),
      });
    } catch (err) {
      const e = errorPayload(err);
      const messageText = e.body.error;
      const run = store.pluginRunAdd({
        pluginId: plugin.id,
        roomId: auth.room.id,
        direction: "outbound",
        status: "failed",
        seq: message?.seq ?? vars.messageSeq ?? null,
        request: { actionId: plugin.actionId, connectionName: plugin.connectionName, input },
        error: messageText,
      });
      store.pluginMarkRun(plugin.id, { status: "failed", error: messageText, direction: "outbound" });
      res.status(e.status === 500 ? 502 : e.status).json({ error: messageText, code: e.body.code, run });
    }
  });
}