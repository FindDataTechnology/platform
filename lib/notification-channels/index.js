// Notification channels: six real transports. Delivery is honest — an
// unconfigured transport answers {success:false, skipped:true, code:"not_configured"}
// rather than claiming a send. Runtime wiring comes from configureChannelRuntime():
//   inbox      → a notification store (createNotificationStore from lib/broadcast-store.js)
//   websocket  → the cell's WS broadcast function
//   sse        → an HTTP response registry (subscribers kept by the route layer)
//   email      → SMTP via lib/mailer.js (SMTP_* env)
//   mattermost → incoming webhook POST via lib/mattermost-notify.js (MATTERMOST_WEBHOOK_URL)
//   webhook    → arbitrary HTTP POST with optional HMAC signature (NOTIFY_WEBHOOK_URL)

import { createHmac } from "node:crypto";
import { createMattermostChannel, mattermostConfigFromEnv } from "../mattermost-notify.js";
import { sendMail, smtpConfigFromEnv } from "../mailer.js";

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

function messageText(message) {
  const title = message.payload?.title ?? message.payload?.summary ?? message.payload?.error ?? message.event;
  return `[${message.event}] ${title}`;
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
  const out = runtime.notifyStore.deliverToRecipients({
    broadcastId: null,
    recipients: [String(recipient).trim().toLowerCase()],
    source: "notify",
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

/** mattermost — real incoming-webhook POST. */
async function sendMattermost(message) {
  const started = Date.now();
  if (!mattermostConfigFromEnv(readEnv()).configured) return fail("mattermost", message, started, "not_configured", "MATTERMOST_WEBHOOK_URL unset", false);
  const channel = createMattermostChannel({env: readEnv, fetchImpl: runtime.fetchImpl ?? undefined});
  const out = await channel({text: messageText(message)});
  if (!out.sent) return fail("mattermost", message, started, out.code, out.detail ?? out.code, out.code === "network_error" || out.code === "http_error");
  return baseResult("mattermost", message, started, {code: out.code});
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
    return fail("webhook", message, started, "network_error", err?.message ?? err);
  }
}

export const builtinChannels = [
  {id: "websocket", name: "WebSocket 即时推送", capabilities: ["realtime", "bidirectional", "presence"], send: sendWebsocket},
  {id: "sse", name: "Server-Sent Events", capabilities: ["realtime", "auto_reconnect"], send: sendSse},
  {id: "inbox", name: "站内信收件箱", capabilities: ["persistent", "searchable", "mark_read", "actions"], send: sendInbox},
  {id: "email", name: "邮件通知", capabilities: ["template", "attachment", "tracking"], send: sendEmail},
  {id: "mattermost", name: "Mattermost/企微/钉钉", capabilities: ["rich_card", "mention", "thread", "interactive"], send: sendMattermost},
  {id: "webhook", name: "HTTP Webhook", capabilities: ["custom_payload", "retry", "signature_verification"], send: sendWebhook},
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
