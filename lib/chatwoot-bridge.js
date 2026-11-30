// Cross-channel → Chatwoot bridge (unify-channel-conversations, human console B).
//
// Non-Chatwoot threads hand off into Chatwoot: ensure the visitor's contact,
// open a conversation in the support inbox with what the AI already knows,
// assign the human — then record the mapping so a human reply can be routed
// back to the originating platform.
//
// The bridge never guesses a target: a support Chatwoot bot with `inboxId` and
// `assigneeId` must exist (operator config), else it fails closed with an
// explainable error and the caller tells the visitor a person will follow up.

import { escalateToHuman } from "./escalate.js";
import { bindIdentity } from "./channel-identity.js";
import { setOwnership } from "./conversation-thread.js";

function baseOf(bot) {
  const cred = bot?.credentials ?? {};
  const base = String(cred.baseUrl ?? "").trim().replace(/\/+$/, "");
  const token = String(cred.apiToken ?? "").trim();
  const accountId = String(cred.accountId ?? "").trim();
  const inboxId = Number(cred.inboxId);
  const assigneeId = Number(cred.assigneeId);
  if (!base || !token || !accountId) throw new Error("chatwoot-bridge: support bot is missing baseUrl/apiToken/accountId");
  if (!Number.isInteger(inboxId) || inboxId <= 0) throw new Error("chatwoot-bridge: support bot has no inboxId");
  if (!Number.isInteger(assigneeId) || assigneeId <= 0) throw new Error("chatwoot-bridge: support bot has no assigneeId");
  return { base, token, accountId, inboxId, assigneeId };
}

async function call(fetchImpl, url, token, { method = "GET", body = null, timeoutMs = 10_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    const doc = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, doc };
  } finally {
    clearTimeout(timer);
  }
}

function asContactId(doc) {
  return doc?.payload?.contact?.id ?? doc?.payload?.id ?? doc?.contact?.id ?? doc?.id ?? null;
}

function asConversationId(doc) {
  return doc?.payload?.id ?? doc?.id ?? null;
}

/** Match or create the contact for one external address. */
export async function ensureContact({ base, token, accountId, inboxId, identifier, name, fetchImpl = fetch }) {
  const created = await call(fetchImpl, `${base}/api/v1/accounts/${accountId}/contacts`, token, {
    method: "POST",
    body: { inbox_id: inboxId, name: String(name || identifier), identifier },
  });
  if (created.ok) {
    const id = asContactId(created.doc);
    if (id) return Number(id);
    throw new Error("chatwoot-bridge: contact create returned no id");
  }
  // 422 = already exists in this account. Search by identifier (unique per
  // account) and reuse it.
  const searched = await call(
    fetchImpl,
    `${base}/api/v1/accounts/${accountId}/contacts/search?q=${encodeURIComponent(identifier)}`,
    token,
  );
  const list = Array.isArray(searched.doc?.payload) ? searched.doc.payload : [];
  const hit = list.find((c) => c?.identifier === identifier) ?? list[0];
  if (searched.ok && hit?.id) return Number(hit.id);
  throw new Error(`chatwoot-bridge: contact create failed (${created.status}) and search found none`);
}

/** Open a conversation in the support inbox carrying the AI's summary. */
export async function openConversation({ base, token, accountId, inboxId, contactId, identifier, summary, fetchImpl = fetch }) {
  const res = await call(fetchImpl, `${base}/api/v1/accounts/${accountId}/conversations`, token, {
    method: "POST",
    body: {
      contact_id: contactId,
      inbox_id: inboxId,
      source_id: identifier,
      message: { content: String(summary || "A visitor asked for a human.").slice(0, 4000) },
    },
  });
  const id = asConversationId(res.doc);
  if (!res.ok || !id) throw new Error(`chatwoot-bridge: conversation create failed (${res.status})`);
  return Number(id);
}

/**
 * Hand a non-Chatwoot thread into Chatwoot.
 * `supportBot` is a chatwoot bot row carrying inboxId/assigneeId.
 */
export async function handoffToChatwoot(
  db,
  { platform, chatKey, senderName = null, supportBot, sourceBotId = null, reason = "", note = "", summary = "", fetchImpl = fetch },
) {
  if (!db || !platform || !chatKey) throw new Error("chatwoot-bridge: platform and chatKey are required");
  if (!supportBot || supportBot.type !== "chatwoot") throw new Error("chatwoot-bridge: no support chatwoot bot configured");
  const cfg = baseOf(supportBot);
  const identifier = `paas:${platform}:${chatKey}`;
  const contactId = await ensureContact({ ...cfg, identifier, name: senderName, fetchImpl });
  const conversationId = await openConversation({ ...cfg, contactId, identifier, summary, fetchImpl });
  // Assignment reuses the one escalate implementation (context attributes +
  // assign human) rather than a second copy of the semantics.
  const result = await escalateToHuman(
    supportBot,
    `${cfg.accountId}:${conversationId}`,
    { reason, note, summary, fetchImpl },
  );
  if (!result?.ok) return result ?? { ok: false, failure: "rejected" };

  try {
    bindIdentity(db, { platform, chatKey, conversationId: String(conversationId) });
    setOwnership(db, platform, chatKey, {
      toKind: "human",
      toRef: String(conversationId),
      actor: "handoff-bridge",
      reason: reason || "chatwoot-bridge",
    });
    db.prepare(
      `INSERT INTO thread_bridges (chatwoot_account, conversation_id, platform, chat_key, bot_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(chatwoot_account, conversation_id) DO UPDATE SET
         platform = excluded.platform, chat_key = excluded.chat_key, bot_id = excluded.bot_id`,
    ).run(cfg.accountId, String(conversationId), String(platform), String(chatKey), String(sourceBotId ?? ""), Date.now());
  } catch (e) {
    // The assignment already landed; a local bookkeeping failure must not turn
    // a successful handoff into an error. It IS logged so the gap is visible.
    console.warn(`[chatwoot-bridge] bookkeeping failed: ${e?.message || e}`);
  }
  return { ...result, conversationId: String(conversationId), contactId: String(contactId) };
}
