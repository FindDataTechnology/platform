// ── 平台侧：交流内核 → 智语房间 的投递 adapter（add-zhiyu-agent-comm-adapter 3.2）
//
// `agent_messages` 是唯一账本；本模块把一条账本消息翻译成对智语网关内部投影
// 路由（POST /api/zhiyu/comm/rooms/:id/messages）的请求。三个纯边界：
//   1. 只有 refs 里带 `zhiyu_room:<id>` 的消息才投递（其它 refs 一律不猜）；
//   2. 缺身份（CELL_GATEWAY_SECRET / CELL_USER_EMAIL）就 skipped，不发请求；
//   3. 任何失败都返回 `{ok:false, ...}`，**永不 throw**——投递失败不能回滚账本。

import { formatAddress } from "./agent-message.js";

export const ZHIYU_ROOM_REF_PREFIX = "zhiyu_room:";
const MAX_REFS = 20;

/**
 * 从消息 refs 里取第一个合法的 `zhiyu_room:<id>` 房间 id；没有则 null。
 * 只认字符串 ref；id 不能为空或含空白（含空白的只是脏数据，不猜）。
 */
export function roomIdFromRefs(refs) {
  if (!Array.isArray(refs)) return null;
  for (const ref of refs) {
    if (typeof ref !== "string") continue;
    const text = ref.trim();
    if (!text.startsWith(ZHIYU_ROOM_REF_PREFIX)) continue;
    const id = text.slice(ZHIYU_ROOM_REF_PREFIX.length).trim();
    if (!id || /\s/.test(id)) continue;
    return id;
  }
  return null;
}

function fromText(from) {
  if (from == null) return null;
  if (typeof from === "string") return from.trim() || null;
  try {
    return formatAddress(from);
  } catch {
    return null;
  }
}

/**
 * 把一条 agent_messages 消息拼成智语网关的投影请求。
 * → { ok:false, skipped:"no_zhiyu_room_ref" | "no_zhiyu_identity" }
 *   | { ok:true, roomId, url, headers, body }
 */
export function buildZhiyuCommRequest(message, env = process.env) {
  const roomId = roomIdFromRefs(message?.refs);
  if (!roomId) return { ok: false, skipped: "no_zhiyu_room_ref" };

  const secret = String(env?.CELL_GATEWAY_SECRET ?? "").trim();
  const email = String(env?.CELL_USER_EMAIL ?? "").trim();
  if (!secret || !email) return { ok: false, skipped: "no_zhiyu_identity" };

  const base = String(env?.GATEWAY_INTERNAL_URL ?? "").trim().replace(/\/+$/, "") || `http://127.0.0.1:${env?.GATEWAY_PORT || 3080}`;
  const title = String(message?.title ?? "").trim();
  const body = String(message?.body ?? "").trim();
  const content = title && body ? `${title}\n\n${body}` : title || body;
  const refs = Array.isArray(message?.refs)
    ? message.refs.filter((r) => typeof r === "string").slice(0, MAX_REFS)
    : [];

  return {
    ok: true,
    roomId,
    url: `${base}/api/zhiyu/comm/rooms/${encodeURIComponent(roomId)}/messages`,
    headers: {
      "content-type": "application/json",
      "x-cloud-gateway-secret": secret,
      "x-actor-email": email,
    },
    body: {
      messageId: String(message?.id ?? ""),
      threadId: message?.threadId ?? null,
      from: fromText(message?.from),
      content,
      form: message?.form ?? null,
      refs,
    },
  };
}

/**
 * 投递一条消息到智语房间。注入 fetchImpl/env 便于测试；**永远不 throw**。
 * → { ok:true, roomId, messageId, seq, duplicate } | { ok:false, skipped|error, ... }
 */
export async function deliverMessageToZhiyu(message, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  try {
    const req = buildZhiyuCommRequest(message, env);
    if (!req.ok) return req;
    if (typeof fetchImpl !== "function") {
      return { ok: false, roomId: req.roomId, messageId: req.body.messageId, error: "fetch unavailable" };
    }
    let res;
    try {
      res = await fetchImpl(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body) });
    } catch (err) {
      return { ok: false, roomId: req.roomId, messageId: req.body.messageId, error: String(err?.message ?? err) };
    }
    const text = typeof res?.text === "function" ? await res.text().catch(() => "") : "";
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res?.ok) {
      return {
        ok: false,
        roomId: req.roomId,
        messageId: req.body.messageId,
        status: res?.status ?? null,
        error: json?.error || `http_${res?.status ?? "error"}`,
      };
    }
    return {
      ok: true,
      roomId: req.roomId,
      messageId: req.body.messageId,
      seq: json?.seq ?? null,
      duplicate: Boolean(json?.duplicate),
    };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}