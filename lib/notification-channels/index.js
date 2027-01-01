// Notification channels: seven real transports. Delivery is honest — an
// unconfigured transport answers {success:false, skipped:true, code:"not_configured"}
// rather than claiming a send. Runtime wiring comes from configureChannelRuntime():
//   inbox      → a notification store (createNotificationStore from lib/broadcast-store.js)
//   websocket  → the cell's WS broadcast function
//   sse        → an HTTP response registry (subscribers kept by the route layer)
//   email      → SMTP via lib/mailer.js (SMTP_* env)
//   webhook    → arbitrary HTTP POST with optional HMAC signature (NOTIFY_WEBHOOK_URL)
//   im         → IM bot relay via fd-bot bindings (FD_BOT_URL/FD_BOT_SECRET;
//                destination from payload.botBindingId/chatKey or NOTIFY_IM_BINDING_ID/NOTIFY_IM_CHAT_KEY)
//   zhiyu      → internal Zhiyu room projection via lib/zhiyu-comm-adapter.js
//                (CELL_GATEWAY_SECRET/CELL_USER_EMAIL; room from payload.zhiyuRoomId/refs or NOTIFY_ZHIYU_ROOM_ID)

import { createHmac } from "node:crypto";
import { sendMail, smtpConfigFromEnv } from "../mailer.js";
import { sendThrough, fdBotConfigured } from "../../server/fd-bot-client.js";
import { deliverMessageToZhiyu, roomIdFromRefs } from "../zhiyu-comm-adapter.js";

const runtime = {
  notifyStore: null,      // { deliverToRecipients } or null
  broadcastWs: null,      // (message) => number of sockets reached, or null
  sseClients: null,       // Set of {write(chunk)} or null
  fetchImpl: null,        // test seam; defaults to globalThis.fetch
  env: null,              // () => Record<string,string|undefined>; defaults to process.env
};

/**
 * Wire the runtime transports. Idempotent; call once at boot (or per test).
 * @param {object} deps
 */
export function configureChannelRuntime(deps = {}) {
  if ("notifyStore" in deps) runtime.notifyStore = deps.notifyStore;
  if ("broadcastWs" in deps) runtime.broadcastWs = deps.broadcastWs;
  if ("sseClients" in deps) runtime.sseClients = deps.sseClients;
  if ("fetchImpl" in deps) runtime.fetchImpl = deps.fetchImpl;
  if ("env" in deps) runtime.env = deps.env;
  return runtime;
}

export function channelRuntimeState() {
  return {
    configured: Object.fromEntries(
      ["notifyStore", "broadcastWs", "sseClients", "fetchImpl", "env"].map((k) => [k, runtime[k] != null]),
    ),
  };
}

const readEnv = () => (runtime.env ? (typeof runtime.env === "function" ? runtime.env() : runtime.env) : process.env);
const fetchFn = () => runtime.fetchImpl ?? globalThis.fetch;

// 部署实际启用的通知渠道（team-builder us-tb-member-notify-choice A2）：
// 逐岗声明的 channel 在保存团队模板 / 建队校验 / 蓝图校验 / 岗位写面时都要
// 对照这张表如实报告「不可用」，不静默丢通知也不改走默认渠道。判据直接用
// 各渠道发送函数自己的前置条件，避免「可用性说能用、投递时 not_configured」
// 的两套口径。
export function channelAvailability() {
  const env = readEnv();
  const smtpConfigured = smtpConfigFromEnv(env).configured;
  const webhookUrl = String(env.NOTIFY_WEBHOOK_URL ?? "").trim();
  const fetchAvailable = typeof fetchFn() === "function";
  const imConfigured = fdBotConfigured(env) && fetchAvailable;
  const zhiyuIdentity = Boolean(String(env.CELL_GATEWAY_SECRET ?? "").trim() && String(env.CELL_USER_EMAIL ?? "").trim());
  const zhiyuConfigured = zhiyuIdentity && fetchAvailable;
  return {
    websocket: {
      available: typeof runtime.broadcastWs === "function",
      reason: typeof runtime.broadcastWs === "function" ? null : "no ws broadcast wired",
    },
    sse: {
      available: runtime.sseClients != null,
      reason: runtime.sseClients != null ? null : "no sse registry wired",
    },
    inbox: {
      available: runtime.notifyStore != null,
      reason: runtime.notifyStore != null ? null : "no notification store wired",
    },
    email: {
      available: smtpConfigured,
      reason: smtpConfigured ? null : "SMTP not configured",
    },
    webhook: {
      available: Boolean(webhookUrl) && fetchAvailable,
      reason: !webhookUrl ? "NOTIFY_WEBHOOK_URL unset" : !fetchAvailable ? "fetch unavailable" : null,
    },
    im: {
      available: imConfigured,
      reason: !fdBotConfigured(env) ? "FD_BOT_URL/FD_BOT_SECRET unset" : !fetchAvailable ? "fetch unavailable" : null,
    },
    zhiyu: {
      available: zhiyuConfigured,
      reason: !zhiyuIdentity ? "CELL_GATEWAY_SECRET/CELL_USER_EMAIL not configured" : !fetchAvailable ? "fetch unavailable" : null,
    },
  };
}

export function enabledChannelIds() {
  return Object.entries(channelAvailability())
    .filter(([, state]) => state.available)
    .map(([id]) => id);
}

function messageText(message) {
  const title = message.payload?.title ?? message.payload?.summary ?? message.payload?.error ?? message.event;
  return `[${message.event}] ${title}`;
}

const DEFAULT_ZHIYU_FROM = {kind: "agent", ["id"]: "notification"};

function textOf(value) {
  return typeof value === "string" ? value.trim() : "";
}

function messageBody(message) {
  const payload = message.payload ?? {};
  const title = textOf(payload.title ?? payload.summary ?? payload.error) || message.event;
  const detail = textOf(payload.summary);
  return detail && detail !== title ? `${title}\n${detail}` : title;
}

function baseResult(id, message, started, extra) {
  return { success: true, channelId: id, messageId: message.id, deliveredAt: new Date().toISOString(), latencyMs: Date.now() - started, ...extra };
}

function fail(id, message, started, code, detail, retryable = true) {
  return { success: false, channelId: id, messageId: message.id, latencyMs: Date.now() - started, skipped: code === "not_configured", error: {code, message: String(detail ?? code), retryable}};
}

/** inbox — persists through the real notification store. */
async function sendInbox(message) {
  const started = Date.now();
  if (!runtime.notifyStore) return fail("inbox", message, started, "not_configured", "no notification store wired", false);
  const recipient = message.payload?.recipient ?? readEnv().NOTIFY_OWNER_EMAIL ?? "";
  if (!recipient) return fail("inbox", message, started, "no_recipient", "no recipient in payload or NOTIFY_OWNER_EMAIL", false);
  const recipientKind = message.payload?.recipientKind === "agent" || message.payload?.recipient_kind === "agent"
    ? "agent"
    : "user";
  const out = runtime.notifyStore.deliverToRecipients({
    broadcastId: null,
    // 用户收件地址沿用既有小写归一；agent 岗位 id 大小写敏感，原样保留。
    recipients: [recipientKind === "agent" ? String(recipient).trim() : String(recipient).trim().toLowerCase()],
    recipientKind,
    source: typeof message.payload?.source === "string" && message.payload.source.trim()
      ? message.payload.source.trim()
      : "notify",
    title: String(message.payload?.title ?? message.event),
    body: String(message.payload?.summary ?? message.payload?.body ?? JSON.stringify(message.payload)),
    ref: message.payload?.ref ?? null,
    action: message.payload?.action ?? null,
  });
  if (out.fail > 0) return fail("inbox", message, started, "store_error", JSON.stringify(out.failures));
  return baseResult("inbox", message, started, {persisted: true});
}

/** websocket — fans out through the cell's live broadcast. */
async function sendWebsocket(message) {
  const started = Date.now();
  if (!runtime.broadcastWs) return fail("websocket", message, started, "not_configured", "no ws broadcast wired", false);
  try {
    const reached = runtime.broadcastWs({type: "notification", ...message});
    return baseResult("websocket", message, started, {sockets: Number(reached) || 0});
  } catch (err) {
    return fail("websocket", message, started, "broadcast_failed", err?.message ?? err);
  }
}

/** sse — writes one event frame to every registered SSE subscriber. */
async function sendSse(message) {
  const started = Date.now();
  if (!runtime.sseClients) return fail("sse", message, started, "not_configured", "no sse registry wired", false);
  let sent = 0;
  const frame = `event: notification\ndata: ${JSON.stringify({creationStatus: "success", ...message})}\n\n`;
  for (const client of runtime.sseClients) {
    try { client.write(frame); sent += 1; } catch { /* dead subscriber; drop it on its way out */ }
  }
  return baseResult("sse", message, started, {subscribers: sent});
}

/** email — real SMTP via the mailer. */
async function sendEmail(message) {
  const started = Date.now();
  const config = smtpConfigFromEnv(readEnv());
  if (!config.configured) return fail("email", message, started, "not_configured", "SMTP not configured", false);
  const to = message.payload?.recipient ?? readEnv().NOTIFY_EMAIL_TO;
  if (!to) return fail("email", message, started, "no_recipient", "no recipient", false);
  try {
    await sendMail({to, subject: messageText(message), body: JSON.stringify(message.payload, null, 2)}, config);
    return baseResult("email", message, started, {to});
  } catch (err) {
    return fail("email", message, started, "smtp_error", err?.message ?? err);
  }
}

/** webhook — real POST with optional HMAC signature (X-FD-Signature). */
async function sendWebhook(message) {
  const started = Date.now();
  const env = readEnv();
  const url = String(env.NOTIFY_WEBHOOK_URL ?? "").trim();
  if (!url) return fail("webhook", message, started, "not_configured", "NOTIFY_WEBHOOK_URL unset", false);
  const doFetch = fetchFn();
  if (typeof doFetch !== "function") return fail("webhook", message, started, "no_fetch", "fetch unavailable", false);
  const body = JSON.stringify({id: message.id, event: message.event, payload: message.payload, priority: message.priority ?? "normal"});
  const headers = {"content-type": "application/json"};
  const secret = String(env.NOTIFY_WEBHOOK_SECRET ?? "");
  if (secret) headers["x-fd-signature"] = createHmac("sha256", secret).update(body).digest("hex");
  try {
    const res = await doFetch(url, {method: "POST", headers, body, signal: AbortSignal.timeout?.(5000)});
    if (!res?.ok) return fail("webhook", message, started, "http_error", `status ${res?.status ?? 0}`, true);
    return baseResult("webhook", message, started, {status: res.status});
  } catch (err) {
    // Keep the underlying network cause code (ECONNREFUSED / ENOTFOUND / …) in
    // the failure reason: "fetch failed" alone cannot tell an unreachable host
    // from a malformed URL when the receipt log is read later.
    const causeCode = err?.cause?.code ? ` (${err.cause.code})` : "";
    return fail("webhook", message, started, "network_error", `${err?.message ?? err}${causeCode}`);
  }
}


/** im — IM bot relay through fd-bot bindings (Telegram/Lark/WeCom/Slack/... are binding details). */
async function sendIm(message) {
  const started = Date.now();
  const env = readEnv();
  if (!fdBotConfigured(env)) return fail("im", message, started, "not_configured", "FD_BOT_URL/FD_BOT_SECRET unset", false);
  const doFetch = fetchFn();
  if (typeof doFetch !== "function") return fail("im", message, started, "no_fetch", "fetch unavailable", false);
  const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
  const im = payload.im && typeof payload.im === "object" ? payload.im : {};
  const bindingId = textOf(payload.botBindingId ?? payload.imBindingId ?? im.bindingId ?? env.NOTIFY_IM_BINDING_ID);
  const chatKey = textOf(payload.chatKey ?? payload.imChatKey ?? im.chatKey ?? env.NOTIFY_IM_CHAT_KEY);
  if (!bindingId || !chatKey) {
    return fail("im", message, started, "no_recipient", "IM destination not configured (payload.botBindingId/chatKey or NOTIFY_IM_BINDING_ID/NOTIFY_IM_CHAT_KEY)", false);
  }
  try {
    const verdict = await sendThrough({bindingId, chatKey, text: messageBody(message), env, fetchImpl: doFetch});
    if (verdict && verdict.ok === false) {
      return fail("im", message, started, verdict.failure ?? "bot_refused", verdict.detail ?? "fd-bot refused", verdict.failure !== "invalid-credentials");
    }
    return baseResult("im", message, started, {bindingId, platform: verdict?.platform ?? null});
  } catch (err) {
    return fail("im", message, started, "im_transport_error", err?.message ?? err, true);
  }
}

/** zhiyu — project into a Zhiyu room through the shared comm adapter (agent_messages ledger stays the source). */
async function sendZhiyu(message) {
  const started = Date.now();
  const env = readEnv();
  const secret = textOf(env.CELL_GATEWAY_SECRET);
  const email = textOf(env.CELL_USER_EMAIL);
  if (!secret || !email) return fail("zhiyu", message, started, "not_configured", "CELL_GATEWAY_SECRET/CELL_USER_EMAIL not configured", false);
  const doFetch = fetchFn();
  if (typeof doFetch !== "function") return fail("zhiyu", message, started, "no_fetch", "fetch unavailable", false);
  const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
  const roomId = textOf(payload.zhiyuRoomId) || roomIdFromRefs(payload.refs) || textOf(env.NOTIFY_ZHIYU_ROOM_ID);
  if (!roomId) {
    return fail("zhiyu", message, started, "no_recipient", "Zhiyu room not configured (payload.zhiyuRoomId/refs or NOTIFY_ZHIYU_ROOM_ID)", false);
  }
  const refs = Array.isArray(payload.refs) ? payload.refs.filter((r) => typeof r === "string") : [];
  const roomRef = `zhiyu_room:${roomId}`;
  const allRefs = refs.some((r) => r.trim() === roomRef) ? refs.slice(0, 20) : [roomRef, ...refs].slice(0, 20);
  const zhiyuMessage = {
    id: message.id,
    threadId: payload.threadId ?? null,
    from: payload.from ?? DEFAULT_ZHIYU_FROM,
    title: messageText(message),
    body: textOf(payload.summary ?? payload.body),
    form: "alert",
    refs: allRefs,
  };
  const out = await deliverMessageToZhiyu(zhiyuMessage, {env, fetchImpl: doFetch});
  if (!out || out.ok !== true) {
    if (out?.skipped === "no_zhiyu_identity") return fail("zhiyu", message, started, "not_configured", out.skipped, false);
    if (out?.skipped === "no_zhiyu_room_ref") return fail("zhiyu", message, started, "no_recipient", out.skipped, false);
    return fail("zhiyu", message, started, out?.code ?? "zhiyu_delivery_failed", out?.error ?? out?.status ?? "zhiyu delivery failed", true);
  }
  return baseResult("zhiyu", message, started, {roomId: out.roomId, seq: out.seq ?? null, duplicate: Boolean(out.duplicate)});
}

export const builtinChannels = [
  {id: "websocket", name: "WebSocket 即时推送", capabilities: ["realtime", "bidirectional", "presence"], send: sendWebsocket},
  {id: "sse", name: "Server-Sent Events", capabilities: ["realtime", "auto_reconnect"], send: sendSse},
  {id: "inbox", name: "站内信收件箱", capabilities: ["persistent", "searchable", "mark_read", "actions"], send: sendInbox},
  {id: "email", name: "邮件通知", capabilities: ["template", "attachment", "tracking"], send: sendEmail},
  {id: "webhook", name: "HTTP Webhook", capabilities: ["custom_payload", "retry", "signature_verification"], send: sendWebhook},
  {id: "im", name: "IM Bot Relay (fd-bot)", capabilities: ["im", "chat", "multi_platform", "outbound"], send: sendIm},
  {id: "zhiyu", name: "智语房间投影", capabilities: ["internal_comm", "room", "ledger_projection"], send: sendZhiyu},
];

export function getChannel(id) {
  return builtinChannels.find((c) => c.id === id);
}

/**
 * Send to all channels independently. One failure never stops the others.
 * @param {{id:string,event:string,payload:Record<string,unknown>,priority?:string,dedupKey?:string}} message
 * @param {string[]} channelIds
 */
export async function deliver(message, channelIds) {
  const results = await Promise.all(
    channelIds.map((id) => {
      const c = getChannel(id);
      if (!c) {
        return Promise.resolve({
          success: false, channelId: id, messageId: message.id, latencyMs: 0, skipped: true,
          error: {code: "unknown_channel", message: `unknown channel: ${id}`, retryable: false},
        });
      }
      return c.send(message);
    }),
  );
  return {overallSuccess: results.every((r) => r.success), results};
}
