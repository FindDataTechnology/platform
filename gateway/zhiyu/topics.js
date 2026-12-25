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

function topicExportFilename(room) {
  const safe = String(room.title || "topic")
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return `${safe || "topic"}-${room.id}.md`;
}

// Long-term public record of one topic: metadata, pinned conclusions/important
// marks, and the human/agent dialogue. System events stay out of the export
// (they are operational noise, not the shared record).
export function buildTopicExportMarkdown({ room, members = [], messages = [], now = Date.now() }) {
  const status = room.topicStatus || "open";
  const tags = Array.isArray(room.tags) ? room.tags : [];
  const refs = Array.isArray(room.refs) ? room.refs : [];
  const byId = new Map(members.map((m) => [m.id, m]));
  const labelOf = (m) => {
    const member = byId.get(m.senderMemberId);
    if (member?.display) return String(member.display);
    if (member?.ref) return String(member.ref);
    if (m.kind === "human") return room.ownerEmail || "human";
    return m.kind === "agent" ? "agent" : "system";
  };
  const dialogue = messages.filter((m) => m.kind === "human" || m.kind === "agent");
  const pinned = messages.filter((m) => m.pinned);
  const conclusions = pinned.filter((m) => m.pinKind !== "important");
  const important = pinned.filter((m) => m.pinKind === "important");
  const lines = [
    `# ${room.title || room.id}`,
    "",
    `> 导出时间：${new Date(now).toISOString()}`,
    `> 状态：${status}`,
    `> 负责人：${room.ownerEmail || "—"}`,
    `> 标签：${tags.length ? tags.map((t) => `#${t}`).join(" ") : "无"}`,
    `> 引用：${refs.length ? refs.join("、") : "无"}`,
    `> 消息：${dialogue.length} 条（结论 ${conclusions.length} · 重要 ${important.length}）`,
    "",
    `## 置顶结论（${pinned.length}）`,
    "",
  ];
  if (!pinned.length) lines.push("_暂无置顶结论或重要标记。_", "");
  else {
    for (const m of pinned) {
      const badge = m.pinKind === "important" ? "重要" : "结论";
      lines.push(`- **#${m.seq} · ${badge} · ${labelOf(m)}**：${String(m.content ?? "").replace(/\s+/g, " ").trim() || "（无正文）"}`);
    }
    lines.push("");
  }
  lines.push("## 时间线", "");
  if (!dialogue.length) lines.push("_暂无对话消息。_", "");
  else {
    for (const m of dialogue) {
      const badge = m.pinned ? ` · ${m.pinKind === "important" ? "重要" : "结论"}` : "";
      lines.push(`### #${m.seq} · ${labelOf(m)}（${m.kind === "agent" ? "智能体" : "人类"}）${badge} · ${new Date(Number(m.createdAt ?? now)).toISOString()}`);
      lines.push("");
      lines.push(String(m.content ?? "").trim() || "（无正文）");
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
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

const SUB_MODES = new Set(["triage", "digest"]);
const SUB_SOURCES = new Set(["human", "agent", "inbound"]);
const SUB_KEYWORDS_MAX = 12;
const SUB_KEYWORD_MAX_CHARS = 40;

function normalizeKeywords(raw) {
  if (raw === undefined || raw === null) return { value: [] };
  let items;
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === "string") items = raw.split(/[\n,，、;；]+/);
  else return { error: "keywords must be an array or comma-separated string" };
  const out = [];
  for (const item of items) {
    const key = String(item ?? "").trim();
    if (!key) continue;
    if (key.length > SUB_KEYWORD_MAX_CHARS) {
      return { error: `each keyword must be at most ${SUB_KEYWORD_MAX_CHARS} characters` };
    }
    const lower = key.toLowerCase();
    if (!out.includes(lower)) out.push(lower);
    if (out.length > SUB_KEYWORDS_MAX) {
      return { error: `keywords allow at most ${SUB_KEYWORDS_MAX} items` };
    }
  }
  return { value: out };
}

// Search-hit excerpt for the topic board: plain text, centered around the
// first case-insensitive occurrence, with ellipses when the body was trimmed.
function buildMatchSnippet(content, q) {
  const text = String(content ?? "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const needle = String(q ?? "").trim().toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return text.length > 140 ? `${text.slice(0, 140)}…` : text;
  const start = Math.max(0, at - 36);
  const end = Math.min(text.length, at + needle.length + 84);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

function normalizeSources(raw, fallback = ["inbound", "agent"]) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\s,，]+/)
      : fallback;
  const out = [];
  for (const item of arr) {
    const v = String(item ?? "").trim().toLowerCase();
    if (SUB_SOURCES.has(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

function sourceOfMessage(m) {
  if (m.kind === "human") return "human";
  if (m.kind === "agent") {
    return m.meta?.source?.channel === "connector_inbound" ? "inbound" : "agent";
  }
  return null;
}

const GMAIL_TRIGGER_CONFIG_KEYS = new Set([
  "includeDrafts",
  "includeSpamAndTrash",
  "labelNamesOrIds",
  "maxMessagesPerPoll",
  "readStatus",
  "search",
  "sender",
]);

function normalizeGmailTriggerConfig(input) {
  const out = {};
  for (const key of Object.keys(input)) {
    if (!GMAIL_TRIGGER_CONFIG_KEYS.has(key)) {
      return { error: `autoInbound.triggerConfig 包含不支持的字段：${key}` };
    }
  }
  if (input.includeDrafts !== undefined) {
    if (typeof input.includeDrafts !== "boolean") return { error: "autoInbound.triggerConfig.includeDrafts 必须是布尔值" };
    out.includeDrafts = input.includeDrafts;
  }
  if (input.includeSpamAndTrash !== undefined) {
    if (typeof input.includeSpamAndTrash !== "boolean") {
      return { error: "autoInbound.triggerConfig.includeSpamAndTrash 必须是布尔值" };
    }
    out.includeSpamAndTrash = input.includeSpamAndTrash;
  }
  if (input.labelNamesOrIds !== undefined) {
    if (!Array.isArray(input.labelNamesOrIds)) {
      return { error: "autoInbound.triggerConfig.labelNamesOrIds 必须是字符串数组" };
    }
    const labels = [];
    for (const item of input.labelNamesOrIds) {
      if (typeof item !== "string" || !item.trim()) {
        return { error: "autoInbound.triggerConfig.labelNamesOrIds 每项必须是非空字符串" };
      }
      const label = item.trim();
      if (label.length > 100) return { error: "autoInbound.triggerConfig.labelNamesOrIds 每项不能超过 100 字符" };
      if (!labels.includes(label)) labels.push(label);
    }
    if (labels.length > 20) return { error: "autoInbound.triggerConfig.labelNamesOrIds 最多 20 个" };
    if (labels.length > 0) out.labelNamesOrIds = labels;
  }
  if (input.maxMessagesPerPoll !== undefined) {
    const n = Number(input.maxMessagesPerPoll);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { error: "autoInbound.triggerConfig.maxMessagesPerPoll 必须是 1-100 的整数" };
    }
    out.maxMessagesPerPoll = n;
  }
  if (input.readStatus !== undefined) {
    const status = String(input.readStatus);
    if (status !== "All" && status !== "Read" && status !== "Unread") {
      return { error: "autoInbound.triggerConfig.readStatus 必须是 All|Read|Unread" };
    }
    out.readStatus = status;
  }
  if (input.search !== undefined) {
    if (typeof input.search !== "string") return { error: "autoInbound.triggerConfig.search 必须是字符串" };
    const search = input.search.trim();
    if (search.length > 500) return { error: "autoInbound.triggerConfig.search 不能超过 500 字符" };
    if (search) out.search = search;
  }
  if (input.sender !== undefined) {
    if (typeof input.sender !== "string") return { error: "autoInbound.triggerConfig.sender 必须是字符串" };
    const sender = input.sender.trim();
    if (sender.length > 200) return { error: "autoInbound.triggerConfig.sender 不能超过 200 字符" };
    if (sender) out.sender = sender;
  }
  return { value: out };
}

// `config.autoInbound` makes an inbound plugin pull a connector Trigger
// (e.g. gmail.on_message_received), optionally fetch the full item with an
// action (gmail.get_message), then ingest each event through the same
// idempotent agent-seat path as the inbound webhook.
function normalizeAutoInbound(raw, provider) {
  if (raw === undefined) return { value: undefined };
  if (raw === null) return { value: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "config.autoInbound 必须是 JSON 对象" };
  }
  const triggerId = String(raw.triggerId ?? `${provider}.on_message_received`).trim();
  if (!ACTION_RE.test(triggerId)) return { error: "autoInbound.triggerId 格式应为 provider.trigger" };
  let triggerConfig = {};
  if (raw.triggerConfig !== undefined && raw.triggerConfig !== null) {
    if (typeof raw.triggerConfig !== "object" || Array.isArray(raw.triggerConfig)) {
      return { error: "autoInbound.triggerConfig 必须是 JSON 对象" };
    }
    triggerConfig = raw.triggerConfig;
  }
  if (JSON.stringify(triggerConfig).length > 8000) return { error: "autoInbound.triggerConfig too large" };
  if (provider === "gmail" || triggerId === "gmail.on_message_received") {
    const gmail = normalizeGmailTriggerConfig(triggerConfig);
    if (gmail.error) return { error: gmail.error };
    triggerConfig = gmail.value;
  }
  let fetchActionId = null;
  if (raw.fetchActionId !== undefined && raw.fetchActionId !== null && raw.fetchActionId !== "") {
    fetchActionId = String(raw.fetchActionId).trim();
    if (!ACTION_RE.test(fetchActionId)) return { error: "autoInbound.fetchActionId 格式应为 provider.action" };
  } else if (raw.fetchActionId === undefined && provider === "gmail") {
    fetchActionId = "gmail.get_message";
  }
  let fetchInputTemplate = null;
  if (fetchActionId) {
    const tpl =
      raw.fetchInputTemplate && typeof raw.fetchInputTemplate === "object" && !Array.isArray(raw.fetchInputTemplate)
        ? raw.fetchInputTemplate
        : { messageId: "{{event.messageId}}" };
    if (JSON.stringify(tpl).length > 8000) return { error: "autoInbound.fetchInputTemplate too large" };
    fetchInputTemplate = tpl;
  }
  return {
    value: {
      triggerId,
      triggerConfig,
      ...(fetchActionId ? { fetchActionId, fetchInputTemplate } : {}),
    },
  };
}

function autoInboundOf(plugin) {
  const auto = plugin?.config?.autoInbound;
  return auto && typeof auto === "object" && auto.triggerId ? auto : null;
}

// open-connector-mt Trigger `read` returns PollEvent envelopes:
// `{ dedupeKey, payload: { messageId, subject, sender, ... } }`. Flatten the
// payload for templates (`{{event.messageId}}`), metadata and ids while keeping
// the original envelope available as `event.payload`; already-flat events from
// older/other connectors pass through unchanged.
function normalizeTriggerEvent(rawEvent) {
  if (!rawEvent || typeof rawEvent !== "object" || Array.isArray(rawEvent)) return { value: rawEvent };
  const payload = rawEvent.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return rawEvent;
  return { ...rawEvent, ...payload };
}

function buildSubscriptionDirective(sub, messages) {
  const keywords = Array.isArray(sub.keywords) && sub.keywords.length ? `\n关注关键词：${sub.keywords.join("、")}` : "";
  const extra = `${keywords}${sub.instructions ? `\n补充要求：${sub.instructions}` : ""}`;
  if (sub.mode === "digest") {
    return [
      "【话题自动摘要】",
      `你是本话题的订阅智能体「${sub.name || sub.target_ref}」。请基于本话题最近 ${messages.length} 条新消息（seq ${messages[0].seq}${messages.length > 1 ? `–${messages[messages.length - 1].seq}` : ""}）更新事项摘要：`,
      "1. 当前进展；",
      "2. 未决问题与风险；",
      "3. 建议的下一步。",
      "保持简洁，不要复述全文，不要问候。",
    ].join("\n") + extra;
  }
  return [
    "【话题自动分诊】",
    `你是本话题的订阅智能体「${sub.name || sub.target_ref}」。请阅读本话题最新消息（seq ${messages.map((m) => m.seq).join(", ")}），输出简洁分诊结果：`,
    "1. 这条消息是否与当前事项相关；",
    "2. 若相关，判断紧急程度/影响并给出下一步建议；",
    "3. 如果存在可沉淀的结论，用「建议结论：」开头单独一行写出。",
    "不要重复原文，不要问候。",
  ].join("\n") + extra;
}

export function registerZhiyuTopics(
  app,
  {
    store,
    resolveUser,
    rejectUnauthenticated,
    env = process.env,
    connector = null,
    fetchImpl = null,
    dispatchDirective = null,
    startTimers = true,
    subSweepMs = 8000,
    inboundPollMs = 60_000,
  } = {},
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

  const topicView = (room, read = null) => ({ ...room, stats: store.topicStats(room.id), ...(read ? { read } : {}) });
  const subscriptionRunning = new Set();
  let inboundPollRunning = false;
  let timersClosed = false;

  // One ingestion path for every inbound plugin message (webhook + trigger
  // poller): agent-seat attribution, externalId dedupe, run log, plugin status.
  function ingestInboundMessage(pluginRow, room, payload) {
    const text = String(payload?.text ?? "").trim();
    if (!text) {
      const err = new Error("text required");
      err.status = 400;
      throw err;
    }
    if (text.length > 16_000) {
      const err = new Error("text too long");
      err.status = 400;
      throw err;
    }
    const subject = String(payload?.subject ?? "").trim().slice(0, 300);
    const from = String(payload?.from ?? "").trim().slice(0, 200);
    const externalId = String(payload?.externalId ?? "").trim().slice(0, 200) || null;
    if (externalId) {
      const existing = store.inboundGet(pluginRow.id, externalId);
      if (existing) return { seq: existing.seq, duplicate: true };
    }
    const plugin = store.pluginPublic(pluginRow);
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
          ...(payload?.source && typeof payload.source === "object" ? payload.source : {}),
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
      request: {
        from: from || null,
        subject: subject || null,
        externalId,
        chars: text.length,
        ...(payload?.source?.via ? { via: payload.source.via, triggerId: payload.source.triggerId ?? null } : {}),
      },
      response: { seq: appended.seq, duplicate: Boolean(appended.duplicate) },
    });
    store.pluginMarkRun(plugin.id, { status: "ok", direction: "inbound" });
    return { seq: appended.seq, duplicate: Boolean(appended.duplicate) };
  }

  function recordPollFailure(pluginRow, message, { manual = false, request = null } = {}) {
    const prev = store.pluginStateGet(pluginRow.id)?.lastError ?? null;
    const msg = String(message ?? "inbound poll failed").slice(0, 500);
    store.pluginStateSet(pluginRow.id, { lastPolledAt: Date.now(), lastError: msg });
    if (manual || prev !== msg) {
      store.pluginRunAdd({
        pluginId: pluginRow.id,
        roomId: pluginRow.room_id,
        direction: "inbound",
        status: "failed",
        request,
        error: msg,
      });
      store.pluginMarkRun(pluginRow.id, { status: "failed", error: msg, direction: "inbound" });
    }
  }

  async function pollInboundPlugin(pluginRow, { manual = false } = {}) {
    const plugin = store.pluginPublic(pluginRow);
    const auto = autoInboundOf(plugin);
    if (!auto) {
      const err = new Error("plugin has no config.autoInbound trigger");
      err.status = 400;
      err.code = "auto_inbound_not_configured";
      throw err;
    }
    const room = store.roomGet(pluginRow.room_id);
    if (!room || room.kind !== "topic") {
      const err = new Error("topic not found");
      err.status = 404;
      throw err;
    }
    const state = store.pluginStateGet(pluginRow.id);
    let result;
    try {
      result = await client.triggerRead(pluginRow.provider, auto.triggerId, {
        config: auto.triggerConfig || {},
        checkpoint: state?.checkpoint ?? null,
        connectionName: pluginRow.connection_name,
      });
    } catch (err) {
      recordPollFailure(pluginRow, err?.message ?? err, {
        manual,
        request: { triggerId: auto.triggerId, checkpoint: state?.checkpoint ?? null },
      });
      throw err;
    }
    const events = Array.isArray(result?.events) ? result.events : [];
    let ingested = 0;
    let duplicates = 0;
    let failure = null;
    for (const rawEvent of events) {
      const ev = normalizeTriggerEvent(rawEvent);
      const externalId = String(ev.messageId ?? ev.id ?? ev.externalId ?? ev.dedupeKey ?? "").trim().slice(0, 200) || null;
      if (externalId && store.inboundGet(pluginRow.id, externalId)) {
        duplicates += 1;
        continue;
      }
      let fetched = null;
      let input = null;
      if (auto.fetchActionId) {
        const missing = new Set();
        input = renderTemplate(
          auto.fetchInputTemplate || { messageId: "{{event.messageId}}" },
          { event: ev, provider: plugin.provider },
          missing,
        );
        if (missing.size > 0) {
          failure = `autoInbound.fetchInputTemplate 包含未知变量：${[...missing].join(", ")}`;
          break;
        }
        try {
          fetched = await client.executeAction(auto.fetchActionId, input, {
            connectionName: pluginRow.connection_name,
          });
        } catch (err) {
          failure = String(err?.message ?? err);
          if (manual) {
            store.pluginRunAdd({
              pluginId: pluginRow.id,
              roomId: room.id,
              direction: "inbound",
              status: "failed",
              request: { triggerId: auto.triggerId, event: ev, fetchActionId: auto.fetchActionId, input },
              error: failure,
            });
            store.pluginMarkRun(pluginRow.id, { status: "failed", error: failure, direction: "inbound" });
          }
          break;
        }
      }
      const out = fetched && typeof fetched === "object" ? fetched : {};
      const text = String(
        out.body ?? out.text ?? out.message ?? out.content ?? out.snippet ?? ev.snippet ?? ev.text ?? ev.content ?? "",
      ).trim();
      const subject = String(out.subject ?? ev.subject ?? "").trim().slice(0, 300);
      const from = String(out.from ?? out.sender ?? ev.sender ?? ev.from ?? "").trim().slice(0, 200);
      if (!text && !subject) {
        failure = "trigger event has no usable text or subject";
        break;
      }
      const fallbackId = `${auto.triggerId}:${ev.messageTimestamp ?? ev.createdAt ?? JSON.stringify(ev).slice(0, 120)}`;
      try {
        const ingestedRow = ingestInboundMessage(pluginRow, room, {
          text: text || "(正文为空)",
          subject,
          from,
          externalId: externalId || fallbackId,
          source: { via: "trigger", triggerId: auto.triggerId },
        });
        if (ingestedRow.duplicate) duplicates += 1;
        else ingested += 1;
      } catch (err) {
        failure = String(err?.message ?? err);
        break;
      }
    }
    if (failure) {
      recordPollFailure(pluginRow, failure, { manual, request: { triggerId: auto.triggerId } });
      const err = new Error(failure);
      err.status = 502;
      err.code = "inbound_poll_failed";
      throw err;
    }
    const checkpoint = result?.checkpoint !== undefined ? result.checkpoint : (state?.checkpoint ?? null);
    store.pluginStateSet(pluginRow.id, { checkpoint, lastPolledAt: Date.now(), lastError: null });
    const filtered = Math.max(0, Math.trunc(Number(result?.filtered) || 0));
    return {
      ok: true,
      fetched: events.length,
      ingested,
      duplicates,
      filtered,
      hasMore: Boolean(result?.hasMore),
      triggerId: auto.triggerId,
    };
  }

  async function sweepInboundPlugins() {
    if (inboundPollRunning || !client.configured) return { checked: 0, polled: 0, failed: 0 };
    inboundPollRunning = true;
    let checked = 0;
    let polled = 0;
    let failed = 0;
    try {
      const rows = store.pluginsEnabledInbound().filter((row) => autoInboundOf(store.pluginPublic(row)));
      for (const row of rows) {
        checked += 1;
        try {
          await pollInboundPlugin(row, { manual: false });
          polled += 1;
        } catch (err) {
          failed += 1;
          console.warn(`[zhiyu:topics] auto-inbound poll failed for ${row.id}: ${err?.message || err}`);
        }
      }
    } finally {
      inboundPollRunning = false;
    }
    return { checked, polled, failed };
  }

  function subscriptionTarget(roomId, targetRef) {
    return store
      .membersOf(roomId)
      .find((m) => (m.kind === "agent" || m.kind === "facade") && m.state === "active" && m.ref === targetRef) ?? null;
  }

  function pendingForSubscription(sub) {
    const room = store.roomGet(sub.roomId);
    if (!room || room.kind !== "topic" || room.status !== "active") return { room: null, target: null, pending: [], archived: false };
    // Archived topics are deliberately quiet: automatic sweeps and manual runs
    // stop consuming agent turns without moving the cursor, so reopening the
    // topic resumes exactly where the subscription left off.
    if ((room.topicStatus || "open") === "archived") return { room, target: null, pending: [], archived: true };
    const target = subscriptionTarget(room.id, sub.targetRef);
    if (!target) return { room, target: null, pending: [], archived: false };
    const sources = new Set(Array.isArray(sub.sources) ? sub.sources : []);
    const rows = store.messagesAfter(room.id, sub.lastHandledSeq, { limit: 500 });
    const pending = rows.filter((m) => {
      const kind = sourceOfMessage(m);
      if (!kind || !sources.has(kind)) return false;
      if (m.meta?.subscriptionId) return false;
      // A connector seat's own inbound mail is a legitimate trigger source
      // (e.g. subscribe connector:gmail to triage its inbox); only ordinary
      // agent replies from the target seat are skipped as self-talk.
      if (m.senderMemberId === target.id && kind !== "inbound") return false;
      const keywords = Array.isArray(sub.keywords) ? sub.keywords.filter(Boolean) : [];
      if (keywords.length) {
        const haystack = `${m.content ?? ""} ${m.meta?.source?.subject ?? ""}`.toLowerCase();
        if (!keywords.some((k) => haystack.includes(String(k).toLowerCase()))) return false;
      }
      return true;
    });
    return { room, target, pending, archived: false };
  }

  async function runSubscriptionOnce(raw, { manual = false } = {}) {
    const sub = store.subscriptionGet(raw.id) ?? store.subscriptionPublic(raw);
    if (!sub) return { triggered: false, reason: "not_found" };
    const { room, target, pending, archived } = pendingForSubscription(sub);
    if (!room) return { triggered: false, reason: "room_unavailable", subscription: sub };
    if (archived) return { triggered: false, reason: "topic_archived", subscription: sub };
    if (!target) {
      const error = "target agent seat is not active in this topic";
      if (!manual && sub.lastStatus === "failed" && sub.lastError === error && sub.lastRunAt && Date.now() - sub.lastRunAt < 60_000) {
        return { triggered: false, reason: "backoff", subscription: sub };
      }
      const updated = store.subscriptionMarkRun(sub.id, { status: "failed", error, at: Date.now() });
      return { triggered: false, reason: "target_missing", error, subscription: updated };
    }
    if (pending.length === 0) return { triggered: false, reason: "no_new_messages", subscription: sub };
    if (sub.mode === "digest" && !manual) {
      const oldest = Number(pending[0].createdAt ?? Date.now());
      if (pending.length < sub.batchSize && Date.now() - oldest < sub.windowSeconds * 1000) {
        return { triggered: false, reason: "waiting_batch", subscription: sub };
      }
    }
    if (!manual && sub.lastStatus === "failed" && sub.lastRunAt && Date.now() - sub.lastRunAt < 60_000) {
      return { triggered: false, reason: "backoff", subscription: sub };
    }
    if (typeof dispatchDirective !== "function") {
      const error = "agent dispatch lane not configured";
      const updated = store.subscriptionMarkRun(sub.id, { status: "failed", error, at: Date.now() });
      return { triggered: false, reason: "dispatch_unavailable", error, subscription: updated };
    }
    const batchSize = sub.mode === "digest" ? Math.max(1, sub.batchSize) : 20;
    const batch = pending.slice(0, batchSize);
    const directive = buildSubscriptionDirective(sub, batch);
    try {
      const answered = await dispatchDirective({
        room,
        targetRef: sub.targetRef,
        directive,
        meta: {
          subscriptionId: sub.id,
          subscriptionName: sub.name,
          subscriptionMode: sub.mode,
        },
      });
      if (!answered) throw new Error("agent did not answer");
      const handledSeq = batch[batch.length - 1].seq;
      const updated = store.subscriptionMarkRun(sub.id, {
        status: "ok",
        error: null,
        handledSeq,
        at: Date.now(),
      });
      store.messageAppend({
        roomId: room.id,
        kind: "system",
        content: `🤖 ${sub.name || target.display || target.ref} 已完成${sub.mode === "digest" ? "摘要" : "分诊"}（seq ${batch[0].seq}${batch.length > 1 ? `–${batch[batch.length - 1].seq}` : ""}）`,
        meta: {
          event: "topic_subscription_ran",
          subscriptionId: sub.id,
          subscriptionName: sub.name,
          targetRef: sub.targetRef,
          mode: sub.mode,
          fromSeq: batch[0].seq,
          toSeq: batch[batch.length - 1].seq,
        },
      });
      return { triggered: true, subscription: updated, fromSeq: batch[0].seq, toSeq: handledSeq };
    } catch (err) {
      const error = String(err?.message ?? err).slice(0, 500);
      const updated = store.subscriptionMarkRun(sub.id, { status: "failed", error, at: Date.now() });
      return { triggered: false, reason: "dispatch_failed", error, subscription: updated };
    }
  }

  async function sweepSubscriptions() {
    let checked = 0;
    let triggered = 0;
    let failed = 0;
    for (const sub of store.subscriptionsEnabled()) {
      if (subscriptionRunning.has(sub.id)) continue;
      checked += 1;
      subscriptionRunning.add(sub.id);
      try {
        const out = await runSubscriptionOnce({ id: sub.id }, { manual: false });
        if (out.triggered) triggered += 1;
        else if (out.reason === "dispatch_failed" || out.reason === "dispatch_unavailable" || out.reason === "target_missing") failed += 1;
      } catch (err) {
        failed += 1;
        console.warn(`[zhiyu:topics] topic subscription sweep failed for ${sub.id}: ${err?.message || err}`);
      } finally {
        subscriptionRunning.delete(sub.id);
      }
    }
    return { checked, triggered, failed };
  }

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
    try {
      const result = ingestInboundMessage(pluginRow, room, {
        text: body.text ?? body.content ?? "",
        subject: body.subject ?? "",
        from: body.from ?? body.sender ?? "",
        externalId: body.externalId ?? body.id ?? null,
        source: { via: "webhook" },
      });
      res.json({ ok: true, seq: result.seq, duplicate: Boolean(result.duplicate) });
    } catch (err) {
      if (err?.status === 400) return res.status(400).json({ error: err.message });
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
      topic: topicView(room, store.topicReadInfo(room.id, user.email)),
      room: store.roomGet(room.id),
      members: store.membersOf(room.id),
      myMemberId: ownerMember.id,
    });
  });

  app.get("/api/zhiyu/topics", (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(req, res);
    const wanted = String(req.query.status ?? "").trim();
    const q = String(req.query.q ?? "").trim().toLowerCase().slice(0, 120);
    const tagFilter = String(req.query.tag ?? "").trim().toLowerCase().slice(0, 80);
    const pinnedOnly = ["1", "true", "yes"].includes(String(req.query.pinned ?? "").trim().toLowerCase());
    const unreadOnly = ["1", "true", "yes"].includes(String(req.query.unread ?? "").trim().toLowerCase());
    let topics = store
      .roomListFor(user.email)
      .filter((r) => r.kind === "topic")
      .map((r) => topicView(r, store.topicReadInfo(r.id, user.email)));
    if (q) {
      // Match topic metadata AND message bodies / pinned conclusions. A
      // metadata hit survives without a message match; a message hit returns
      // its best excerpt (pinned conclusion first) for the board.
      const hits = new Map();
      for (const row of store.topicMessageMatches(topics.map((t) => t.id), q)) {
        const cur = hits.get(row.room_id) ?? { count: 0, row: null };
        cur.count += 1;
        if (!cur.row) cur.row = row; // ordered pinned DESC, seq DESC by the store
        hits.set(row.room_id, cur);
      }
      topics = topics
        .map((t) => {
          const metaHit = `${t.title} ${(t.tags || []).join(" ")} ${(t.refs || []).join(" ")} ${t.ownerEmail}`
            .toLowerCase()
            .includes(q);
          const hit = hits.get(t.id);
          if (!metaHit && !hit) return null;
          if (!hit) return t;
          return {
            ...t,
            match: {
              seq: hit.row.seq,
              snippet: buildMatchSnippet(hit.row.content, q),
              pinned: Boolean(hit.row.pinned),
              pinKind: hit.row.pin_kind ?? null,
              kind: hit.row.kind,
              count: hit.count,
            },
          };
        })
        .filter(Boolean);
    }
    // Facets describe the search query's result set (before status/tag/pinned
    // filters) so tab counts and tag chips stay useful while drilling down.
    const statuses = { all: topics.length, open: 0, resolved: 0, archived: 0 };
    const tagCounts = new Map();
    for (const t of topics) {
      const st = t.topicStatus || "open";
      if (statuses[st] !== undefined) statuses[st] += 1;
      for (const raw of t.tags || []) {
        const key = String(raw).toLowerCase();
        if (!key) continue;
        if (!tagCounts.has(key)) tagCounts.set(key, { tag: String(raw), count: 0 });
        tagCounts.get(key).count += 1;
      }
    }
    const facets = {
      statuses,
      tags: [...tagCounts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
      pinned: topics.filter((t) => Number(t.stats?.pinned ?? 0) > 0).length,
      unread: topics.filter((t) => Number(t.read?.unreadCount ?? 0) > 0).length,
    };
    if (wanted && wanted !== "all") topics = topics.filter((t) => (t.topicStatus || "open") === wanted);
    if (tagFilter) topics = topics.filter((t) => (t.tags || []).some((x) => String(x).toLowerCase() === tagFilter));
    if (pinnedOnly) topics = topics.filter((t) => Number(t.stats?.pinned ?? 0) > 0);
    if (unreadOnly) topics = topics.filter((t) => Number(t.read?.unreadCount ?? 0) > 0);
    res.json({ ok: true, topics, facets });
  });

  app.get("/api/zhiyu/topics/:id", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    const read = store.topicReadInfo(auth.room.id, auth.user.email);
    res.json({
      ok: true,
      topic: topicView(auth.room, read),
      read,
      room: auth.room,
      members: auth.members,
      myMemberId: auth.myUser?.id ?? null,
      isOwner: auth.isOwner,
      plugins: store.pluginsOf(auth.room.id),
      conclusions: store.pinnedMessages(auth.room.id),
      subscriptions: store.subscriptionsOf(auth.room.id),
    });
  });

  // Per-user read cursor for a topic. Without `seq` the cursor jumps to the
  // latest row (clamped to the room's max seq so a bad client cannot suppress
  // future unread); with `seq` it advances monotonically to that point only.
  app.post("/api/zhiyu/topics/:id/read", express.json({ limit: "8kb" }), (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.myUser?.id) return res.status(400).json({ error: "no user seat for this account" });
    let seq;
    if (req.body?.seq !== undefined && req.body?.seq !== null) {
      const n = Number(req.body.seq);
      if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: "seq must be a positive integer" });
      seq = n;
    }
    const read = store.topicMarkRead(auth.room.id, auth.user.email, seq);
    if (!read) return res.status(400).json({ error: "no user seat for this account" });
    res.json({
      ok: true,
      read: { lastReadSeq: read.lastReadSeq, unreadCount: read.unreadCount },
      markedSeq: read.markedSeq,
    });
  });

  app.get("/api/zhiyu/topics/:id/export", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    const messages = [];
    let after = 0;
    for (;;) {
      const page = store.messagesAfter(auth.room.id, after, { limit: 500 });
      if (!page.length) break;
      messages.push(...page);
      after = page[page.length - 1].seq;
      if (page.length < 500) break;
    }
    const markdown = buildTopicExportMarkdown({ room: auth.room, members: auth.members, messages });
    const filename = topicExportFilename(auth.room);
    if (String(req.query.download ?? "") === "1") {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      const ascii = `topic-${auth.room.id}.md`;
      res.setHeader("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
      return res.send(markdown);
    }
    const dialogue = messages.filter((m) => m.kind === "human" || m.kind === "agent");
    res.json({
      ok: true,
      format: "markdown",
      filename,
      markdown,
      stats: {
        messages: dialogue.length,
        pinned: messages.filter((m) => m.pinned).length,
        conclusions: messages.filter((m) => m.pinned && m.pinKind !== "important").length,
        important: messages.filter((m) => m.pinned && m.pinKind === "important").length,
      },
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
    res.json({ ok: true, topic: topicView(room, store.topicReadInfo(room.id, auth.user.email)), room });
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
    let config = configParsed.value;
    if (config && config.autoInbound !== undefined) {
      if (rawDirection === "outbound") {
        return res.status(400).json({ error: "config.autoInbound requires direction inbound or both" });
      }
      const auto = normalizeAutoInbound(config.autoInbound, provider);
      if (auto.error) return res.status(400).json({ error: auto.error });
      if (auto.value) config = { ...config, autoInbound: auto.value };
      else {
        config = { ...config };
        delete config.autoInbound;
      }
    }
    const inboundToken = rawDirection === "inbound" || rawDirection === "both" ? mintInboundToken() : null;
    const plugin = store.pluginCreate({
      roomId: auth.room.id,
      name: String(req.body?.name ?? "").trim() || `${action?.service || provider} · ${actionId.split(".").pop()}`,
      provider,
      actionId,
      connectionName: req.body?.connectionName ? String(req.body.connectionName).trim() : null,
      direction: rawDirection,
      inputTemplate: templateParsed.value ?? (rawDirection === "inbound" ? null : {}),
      config,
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
    let minted = null;
    let nextDirection = existing.direction;
    if (req.body?.direction !== undefined) {
      const dir = String(req.body.direction).trim();
      if (!DIRECTIONS.has(dir)) return res.status(400).json({ error: "direction must be outbound|inbound|both" });
      patch.direction = dir;
      nextDirection = dir;
      if (dir === "outbound") {
        patch.inboundTokenHash = null;
      } else if (!existing.inbound_token_hash) {
        minted = mintInboundToken();
        patch.inboundTokenHash = sha256(minted);
      }
    }
    if (req.body?.config !== undefined) {
      const c = parseJsonObject(req.body.config, "config", { maxChars: 8_000 });
      if (c.error) return res.status(400).json({ error: c.error });
      let config = c.value;
      if (config && config.autoInbound !== undefined) {
        const auto = normalizeAutoInbound(config.autoInbound, existing.provider);
        if (auto.error) return res.status(400).json({ error: auto.error });
        config = { ...config };
        if (auto.value) config.autoInbound = auto.value;
        else delete config.autoInbound;
      }
      patch.config = config;
    }
    const hasAuto = Boolean(autoInboundOf({ config: patch.config !== undefined ? patch.config : store.pluginPublic(existing)?.config }));
    if (hasAuto && nextDirection === "outbound") {
      return res.status(400).json({ error: "config.autoInbound requires direction inbound or both" });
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

  // Render the plugin's input template without executing it, so the owner can
  // preview/edit recipients, subject and body before sending (outbound publish).
  app.post("/api/zhiyu/topics/:id/plugins/:pluginId/preview", express.json({ limit: "16kb" }), (req, res) => {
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
    if (req.body?.seq !== undefined && req.body?.seq !== null) {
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
    const sourceSeq = message?.seq ?? vars.messageSeq ?? null;
    const sourceText = message?.content ?? vars.digest ?? "";
    res.json({
      ok: true,
      pluginId: plugin.id,
      input,
      seq: sourceSeq,
      source: {
        kind: message ? message.kind : "digest",
        seq: sourceSeq,
        preview: String(sourceText ?? "").replace(/\s+/g, " ").trim().slice(0, 180),
      },
    });
  });

  app.post("/api/zhiyu/topics/:id/plugins/:pluginId/run", express.json({ limit: "64kb" }), async (req, res) => {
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
    let input;
    let inputSource = "template";
    if (req.body?.input !== undefined && req.body?.input !== null) {
      const explicit = req.body.input;
      if (typeof explicit !== "object" || Array.isArray(explicit)) {
        return res.status(400).json({ error: "input must be a JSON object" });
      }
      if (JSON.stringify(explicit).length > 32_000) {
        return res.status(400).json({ error: "input too large" });
      }
      input = explicit;
      inputSource = "composer";
    } else {
      const missing = new Set();
      input = renderTemplate(template, vars, missing);
      if (missing.size > 0) {
        return res.status(400).json({ error: `模板包含未知变量：${[...missing].join(", ")}`, missing: [...missing] });
      }
    }

    try {
      const data = await client.executeAction(plugin.actionId, input, { connectionName: plugin.connectionName });
      const run = store.pluginRunAdd({
        pluginId: plugin.id,
        roomId: auth.room.id,
        direction: "outbound",
        status: "ok",
        seq: message?.seq ?? vars.messageSeq ?? null,
        request: { actionId: plugin.actionId, connectionName: plugin.connectionName, input, source: inputSource },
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
          source: inputSource,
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
        request: { actionId: plugin.actionId, connectionName: plugin.connectionName, input, source: inputSource },
        error: messageText,
      });
      store.pluginMarkRun(plugin.id, { status: "failed", error: messageText, direction: "outbound" });
      res.status(e.status === 500 ? 502 : e.status).json({ error: messageText, code: e.body.code, run });
    }
  });

  app.post("/api/zhiyu/topics/:id/plugins/:pluginId/poll", express.json({ limit: "8kb" }), async (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.pluginRaw(req.params.pluginId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    const plugin = store.pluginPublic(existing);
    if (!plugin.enabled) return res.status(409).json({ error: "plugin disabled" });
    if (plugin.direction === "outbound") {
      return res.status(400).json({ error: "plugin is outbound-only; set direction to inbound or both first" });
    }
    if (!autoInboundOf(plugin)) {
      return res.status(400).json({ error: "plugin has no config.autoInbound trigger" });
    }
    try {
      const summary = await pollInboundPlugin(existing, { manual: true });
      res.json({ ok: true, ...summary });
    } catch (err) {
      const status =
        err instanceof OpenConnectorError
          ? err.code === "open_connector_unconfigured"
            ? 503
            : err.status >= 400 && err.status < 500
              ? err.status
              : 502
          : Number(err?.status) >= 400
            ? Number(err.status)
            : 502;
      res.status(status).json({
        error: String(err?.message ?? err),
        code: err?.code ?? (status === 400 ? "invalid_input" : "inbound_poll_failed"),
      });
    }
  });

  // ── Topic agent subscriptions (triage / digest) ─────────────────────────────
  app.get("/api/zhiyu/topics/:id/subscriptions", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    res.json({
      ok: true,
      subscriptions: store.subscriptionsOf(auth.room.id),
      members: auth.members.filter((m) => (m.kind === "agent" || m.kind === "facade") && m.state === "active"),
    });
  });

  app.post("/api/zhiyu/topics/:id/subscriptions", express.json({ limit: "16kb" }), (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const targetRef = String(req.body?.targetRef ?? "").trim();
    if (!targetRef) return res.status(400).json({ error: "targetRef required" });
    const target = subscriptionTarget(auth.room.id, targetRef);
    if (!target) {
      return res.status(400).json({ error: "targetRef must be an active agent seat in this topic" });
    }
    const rawMode = req.body?.mode === undefined ? "triage" : String(req.body.mode).trim();
    if (!SUB_MODES.has(rawMode)) return res.status(400).json({ error: "mode must be triage|digest" });
    const sources = normalizeSources(req.body?.sources);
    if (sources.length === 0) return res.status(400).json({ error: "sources must include human|agent|inbound" });
    const batchSize = req.body?.batchSize === undefined ? (rawMode === "digest" ? 10 : 1) : Number(req.body.batchSize);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
      return res.status(400).json({ error: "batchSize must be an integer between 1 and 50" });
    }
    const windowSeconds = req.body?.windowSeconds === undefined ? 3600 : Number(req.body.windowSeconds);
    if (!Number.isInteger(windowSeconds) || windowSeconds < 30 || windowSeconds > 86_400) {
      return res.status(400).json({ error: "windowSeconds must be an integer between 30 and 86400" });
    }
    const instructions = String(req.body?.instructions ?? "").trim();
    if (instructions.length > 2000) return res.status(400).json({ error: "instructions too long" });
    const keywords = normalizeKeywords(req.body?.keywords);
    if (keywords.error) return res.status(400).json({ error: keywords.error });
    const latestSeq = store.messagesTail(auth.room.id, 1)[0]?.seq ?? 0;
    const name =
      String(req.body?.name ?? "").trim().slice(0, 120) ||
      `${target.display || target.ref} · ${rawMode === "digest" ? "摘要" : "分诊"}`;
    const subscription = store.subscriptionCreate({
      roomId: auth.room.id,
      name,
      targetRef,
      mode: rawMode,
      sources,
      keywords: keywords.value,
      batchSize,
      windowSeconds,
      instructions,
      createdBy: auth.user.email,
      lastHandledSeq: latestSeq,
    });
    store.messageAppend({
      roomId: auth.room.id,
      kind: "system",
      content: "",
      meta: {
        event: "topic_subscription_created",
        by: auth.user.email,
        subscriptionId: subscription.id,
        targetRef,
        mode: rawMode,
        sources,
        keywords: keywords.value,
      },
    });
    res.json({ ok: true, subscription });
  });

  app.patch("/api/zhiyu/topics/:id/subscriptions/:subId", express.json({ limit: "16kb" }), (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.subscriptionRaw(req.params.subId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    const patch = {};
    if (req.body?.name !== undefined) patch.name = String(req.body.name).trim().slice(0, 120);
    if (req.body?.targetRef !== undefined) {
      const targetRef = String(req.body.targetRef).trim();
      if (!subscriptionTarget(auth.room.id, targetRef)) {
        return res.status(400).json({ error: "targetRef must be an active agent seat in this topic" });
      }
      patch.targetRef = targetRef;
    }
    if (req.body?.mode !== undefined) {
      const mode = String(req.body.mode).trim();
      if (!SUB_MODES.has(mode)) return res.status(400).json({ error: "mode must be triage|digest" });
      patch.mode = mode;
    }
    if (req.body?.sources !== undefined) {
      const sources = normalizeSources(req.body.sources);
      if (sources.length === 0) return res.status(400).json({ error: "sources must include human|agent|inbound" });
      patch.sources = sources;
    }
    if (req.body?.batchSize !== undefined) {
      const batchSize = Number(req.body.batchSize);
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
        return res.status(400).json({ error: "batchSize must be an integer between 1 and 50" });
      }
      patch.batchSize = batchSize;
    }
    if (req.body?.windowSeconds !== undefined) {
      const windowSeconds = Number(req.body.windowSeconds);
      if (!Number.isInteger(windowSeconds) || windowSeconds < 30 || windowSeconds > 86_400) {
        return res.status(400).json({ error: "windowSeconds must be an integer between 30 and 86400" });
      }
      patch.windowSeconds = windowSeconds;
    }
    if (req.body?.instructions !== undefined) {
      const instructions = String(req.body.instructions).trim();
      if (instructions.length > 2000) return res.status(400).json({ error: "instructions too long" });
      patch.instructions = instructions;
    }
    if (req.body?.keywords !== undefined) {
      const keywords = normalizeKeywords(req.body.keywords);
      if (keywords.error) return res.status(400).json({ error: keywords.error });
      patch.keywords = keywords.value;
    }
    if (req.body?.enabled !== undefined) patch.enabled = Boolean(req.body.enabled);
    const subscription = store.subscriptionUpdate(existing.id, patch);
    store.messageAppend({
      roomId: auth.room.id,
      kind: "system",
      content: "",
      meta: {
        event: "topic_subscription_updated",
        by: auth.user.email,
        subscriptionId: existing.id,
        changed: Object.keys(patch),
      },
    });
    res.json({ ok: true, subscription });
  });

  app.delete("/api/zhiyu/topics/:id/subscriptions/:subId", (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.subscriptionRaw(req.params.subId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    store.subscriptionDelete(existing.id);
    store.messageAppend({
      roomId: auth.room.id,
      kind: "system",
      content: "",
      meta: { event: "topic_subscription_removed", by: auth.user.email, subscriptionId: existing.id },
    });
    res.json({ ok: true });
  });

  app.post("/api/zhiyu/topics/:id/subscriptions/:subId/run", express.json({ limit: "8kb" }), async (req, res) => {
    const auth = access(req, res, req.params.id);
    if (!auth) return;
    if (!auth.isOwner) return res.status(403).json({ error: "topic owner required" });
    const existing = store.subscriptionRaw(req.params.subId);
    if (!existing || existing.room_id !== auth.room.id) return res.status(404).json({ error: "not found" });
    if (!existing.enabled) return res.status(409).json({ error: "subscription disabled" });
    if (subscriptionRunning.has(existing.id)) return res.status(409).json({ error: "subscription is already running" });
    subscriptionRunning.add(existing.id);
    try {
      const out = await runSubscriptionOnce(existing, { manual: true });
      if (out.reason === "dispatch_failed" || out.reason === "dispatch_unavailable" || out.reason === "target_missing") {
        return res.status(502).json({ error: out.error || "dispatch failed", subscription: out.subscription });
      }
      if (out.reason === "room_unavailable") {
        return res.status(409).json({ error: "topic is not active", subscription: out.subscription });
      }
      res.json({ ok: true, ...out });
    } finally {
      subscriptionRunning.delete(existing.id);
    }
  });

  const subsTimer =
    startTimers && Number(subSweepMs) > 0
      ? setInterval(() => {
          if (timersClosed) return;
          void sweepSubscriptions().catch((err) => console.warn(`[zhiyu:topics] subscription timer error: ${err?.message || err}`));
        }, Math.max(1000, Number(subSweepMs) || 8000))
      : null;
  subsTimer?.unref?.();
  const inboundTimer =
    startTimers && Number(inboundPollMs) > 0
      ? setInterval(() => {
          if (timersClosed) return;
          void sweepInboundPlugins().catch((err) => console.warn(`[zhiyu:topics] inbound timer error: ${err?.message || err}`));
        }, Math.max(5000, Number(inboundPollMs) || 60_000))
      : null;
  inboundTimer?.unref?.();

  return {
    close() {
      timersClosed = true;
      if (subsTimer) clearInterval(subsTimer);
      if (inboundTimer) clearInterval(inboundTimer);
    },
    sweepSubscriptions,
    sweepInboundPlugins,
  };
}
