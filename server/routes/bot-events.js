// Subscriber endpoint for fd-bot (adopt-fd-bot-transport 6.1).
//
// fd-bot pushes a normalized envelope here after it has persisted and acked the
// platform. Authentication is NOT the browser identity (a machine cannot hold a
// session) and NOT the per-bot webhook secret (that belongs to the old path): it
// is the binding's delivery token, which the SUBSCRIBER supplies when it creates
// the binding. Rotating fd-bot's knowledge of the subscriber therefore rotates
// this token; nothing else changes.
//
// This route is exempt from forward-auth in server/auth.js for the same reason
// the webhook prefix is — see the exemption list there.
//
// 2xx means "delivered". Anything else makes fd-bot retry with backoff, which is
// the whole point of answering honestly.

import express from "express";
import * as bots from "../bots.js";
import { secretMatches, cellOwnerEmail, callFromOwnCell } from "../auth.js";

// Shared with the forward-auth exemption in auth.js.
export const EVENTS_PREFIX = "/api/bots/events";

const eventsToken = () => String(process.env.BOTS_EVENTS_TOKEN || "").trim();

function bearer(header) {
  const m = /^Bearer\s+(.+)$/i.exec(String(header || "").trim());
  return m ? m[1].trim() : null;
}

// Map the binding id back to a bot row. The id is stored on the row when the
// binding is created, so this is a lookup, not a derivation: two bots may share
// a platform, and guessing from `type` would deliver to the wrong one.
function botForBinding(db, bindingId) {
  try {
    return db.listBots().find((b) => b.fdBotBindingId && secretMatches(bindingId, b.fdBotBindingId)) ?? null;
  } catch {
    return null;
  }
}

export function registerBotEventRoutes(ctx) {
  const { app } = ctx;
  // Injectable for tests. Defaulting here (not at import time) keeps the
  // production binding and gives the suite a seam that does not need to reach
  // into a frozen ESM namespace.
  const runTurn = (botId, args) => (ctx.botTurnRunner ?? bots.handleMessage)(botId, args);
  const sendTo = (botId, chatKey, text) => (ctx.botSendTo ?? bots.sendTo)(botId, chatKey, text);

  app.post([EVENTS_PREFIX, `${EVENTS_PREFIX}/:bindingId`], express.json({ limit: "64kb" }), async (req, res) => {
    const expected = eventsToken();
    // No token configured → the route answers 404, never a weaker form of
    // itself (same rule as the relay).
    if (!expected) return res.status(404).json({ error: "not found" });
    if (!secretMatches(bearer(req.headers.authorization), expected)) {
      return res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "Invalid events token" });
    }

    const db = ctx.db;
    // ctx.db is the db MODULE namespace (`import * as db`), which exposes
    // listBots() but no prepare(). The lib helpers run prepared statements, so
    // they need the raw handle — same fallback other routes use.
    const rawDb = db.getDb?.() ?? db;
    const envelope = req.body ?? {};
    // A path id (when a deployment points the subscriber URL at it) is the
    // authority; the body field is the contract fd-bot ships today.
    const bindingId = String(req.params.bindingId ?? envelope.bindingId ?? "");
    if (!bindingId) return res.status(400).json({ error: "Missing bindingId" });

    const bot = botForBinding(db, bindingId);
    if (!bot) {
      // 410 (not 404): the binding is gone from this cell's point of view and
      // retrying will not help. fd-bot marks the delivery failed, which is
      // honest, and the operator sees a binding that no longer has a consumer.
      return res.status(410).json({ error: "No bot owns this binding" });
    }
    // Binding ownership must match BOTH the cell that owns it and the cell the
    // gateway addressed (fix-cross-tenant-machine-credential-exposure 3.2). The
    // events token is deployment-wide, so without this a leaked token could
    // forge inbound messages for any tenant's bot.
    const cellOwner = cellOwnerEmail();
    if (cellOwner) {
      const botOwner = String(bot.ownerEmail || "").trim().toLowerCase();
      if (botOwner !== cellOwner) {
        return res.status(403).json({ error: "binding does not belong to this cell" });
      }
    }
    if (!callFromOwnCell(req.headers)) {
      return res.status(403).json({ error: "request did not originate from this cell" });
    }
    if (!bot.enabled) return res.status(200).json({ ok: true, note: "bot disabled" });

    // A cell that is still booting cannot run a turn. Acknowledging here would
    // make fd-bot mark the delivery done and the message would vanish with no
    // trace — 2026-12-01 20:11: a real WeCom message landed ~12s into boot and
    // was never answered. 503 is the honest answer: fd-bot retries with its own
    // backoff, and the sender eventually gets a reply or a visible failure.
    const booting = ctx.ready?.dsh === false && ctx.dshBridge?.isReady?.() !== true;
    if (booting) {
      console.log(`[bot-events] cell still booting; asking the sender to retry for "${bot.name}"`);
      return res.status(503).json({ error: "cell booting", retry: true });
    }

    // Replay guard: fd-bot resends a message whose delivery outcome was
    // unknown (it crashed mid-delivery). Same (binding, platform message) means
    // the same event — acknowledge without running it twice. The claim is
    // written before the work so a true replay cannot run twice, but any answer
    // that tells fd-bot to RETRY must drop it first: otherwise the retry lands
    // on its own claim, is read as a duplicate, and the message is lost.
    const messageId = String(envelope.platformMessageId ?? "").trim();
    const count = (name, delta = 1) => {
      try {
        ctx.db?.incCommCounter?.(name, delta);
      } catch {
        /* observability must not break intake */
      }
    };
    const canClaim = Boolean(messageId) && typeof ctx.db?.claimBotEvent === "function";
    if (canClaim && !ctx.db.claimBotEvent(bot.id, messageId)) {
      count("dedupe_duplicates_total");
      console.log(`[bot-events] duplicate ${messageId} for "${bot.name}"; acknowledged without re-running`);
      return res.status(200).json({ ok: true, note: "duplicate" });
    }
    if (canClaim) count("dedupe_claims_total");
    let claimReleased = false;
    const releaseClaim = () => {
      if (!canClaim || claimReleased) return;
      claimReleased = true;
      try {
        ctx.db.releaseBotEvent?.(bot.id, messageId);
        count("dedupe_releases_total");
      } catch (e) {
        console.warn(`[bot-events] claim release failed for ${messageId}: ${e?.message || e}`);
      }
    };

    // The bridge takes precedence exactly as it does on the legacy path: a bot
    // bound to a room/team account hands the message to the room instead of
    // starting a per-chat agent session.
    const bridge = ctx.zhiyuImBridge;
    if (bridge && (bot.zhiRoomId || bot.zhiAccountId)) {
      let handled;
      try {
        handled = await bridge.handleInbound({
          bot,
          chatKey: String(envelope.chatKey ?? ""),
          senderName: envelope.senderName ?? envelope.senderId ?? null,
          text: String(envelope.text ?? ""),
          imUserId: envelope.senderId ?? null,
        });
      } catch (err) {
        // A retryable bridge failure (gateway/cell not reachable yet — cold
        // start, restart) MUST NOT 200: falling through to runTurn on a cold cell
        // is a no-op and the message is lost, while fd-bot already marked it
        // delivered. Answer 503 so fd-bot re-delivers once the cell is up.
        if (err?.retryable) {
          releaseClaim();
          console.warn(`[bot-events] bot "${bot.name}" bridge temporarily unavailable, asking fd-bot to retry: ${err.message}`);
          return res.status(503).json({ error: "bridge temporarily unavailable", retry: true });
        }
        console.warn(`[bot-events] bridge failed for bot "${bot.name}": ${err.message}`);
        handled = false;
      }
      if (handled) return res.status(200).json({ ok: true, via: "bridge" });
    }

    // Media rides as tickets in the envelope. Neither the bridge nor the turn
    // consumes media yet, so a media-only message cannot be delivered. Saying
    // 200 would tell fd-bot it WAS delivered and leave the sender with silence;
    // a non-2xx keeps the failure visible (fd-bot retries, then marks it failed).
    const media = Array.isArray(envelope.media) ? envelope.media.filter((m) => m?.url) : [];
    const text = String(envelope.text ?? "");
    if (!text.trim() && media.length) {
      releaseClaim();
      console.warn(`[bot-events] bot "${bot.name}" got a media-only message (${media.map((m) => m.kind).join(",")}); no media consumer on this path yet`);
      return res.status(415).json({ error: "media-only message has no consumer on this path", retry: false });
    }
    if (!text.trim() && !media.length) return res.status(200).json({ ok: true, note: "empty" });

    // Human agent reply coming back from Chatwoot (unify-channel-conversations
    // P1): relay it to the originating channel, never to the AI. Only threads
    // this cell bridged are relayed; an unrelated Chatwoot conversation is
    // ignored (the human console serves more than our channels).
    if (String(envelope.platform) === "chatwoot" && envelope.direction === "outgoing") {
      const key = String(envelope.chatKey ?? "");
      const i = key.indexOf(":");
      const account = i === -1 ? "" : key.slice(0, i);
      const conversation = i === -1 ? "" : key.slice(i + 1);
      let relayed = false;
      let row;
      try {
        row = rawDb
          .prepare("SELECT platform, chat_key, bot_id FROM thread_bridges WHERE chatwoot_account = ? AND conversation_id = ?")
          .get(account, conversation);
      } catch (e) {
        // Without the destination we cannot claim "delivered"; ask for a retry.
        releaseClaim();
        console.warn(`[bot-events] human reply lookup failed: ${e?.message || e}`);
        return res.status(503).json({ error: "human reply lookup failed", retry: true });
      }
      if (row?.bot_id && row?.chat_key) {
        try {
          const { appendMessage } = await import("../../lib/thread-history.js");
          appendMessage(rawDb, { surface: row.platform, threadKey: row.chat_key, role: "human", text });
        } catch (e) {
          console.warn(`[bot-events] human history write failed: ${e?.message || e}`);
        }
        try {
          await sendTo(row.bot_id, row.chat_key, text);
          relayed = true;
        } catch (e) {
          // The visitor never got the human's reply. A 200 would let fd-bot mark
          // it delivered and the reply would vanish; drop the claim and retry.
          releaseClaim();
          console.warn(`[bot-events] human reply relay failed for bot "${bot.name}": ${e?.message || e}`);
          return res.status(503).json({ error: "human reply relay failed", retry: true });
        }
      }
      return res.status(200).json({ ok: true, note: relayed ? "relayed" : "outgoing ignored" });
    }

    // Human-in-the-loop guard: the AI must go silent exactly when a HUMAN owns
    // the conversation. The ONLY trustworthy signal for that is the assignee:
    // Chatwoot's `assignee_type` returns the AI when ai_assignee is set, and
    // "User" when a person is assigned (conversation.rb:224). Once assigned,
    // `assignee_id` stays set even across resolve→reopen, so this one condition
    // also covers "a human took over, the conversation was resolved, the visitor
    // came back" — where an AI must NOT grab the conversation again.
    //
    // It must NOT be `conversationStatus === "pending"` (the bug this change
    // fixed): on a bot inbox Chatwoot writes `pending` on EVERY new conversation
    // (set_active_bot_conversation) and bot_handoff! only fires FROM pending —
    // pending means "the AI is serving", so gating on it silenced the AI on
    // every first message. Verified 2026-11-23 against the live 4.19.0 source,
    // the conversations table, and a replay through fd-bot's parseCallback.
    // Identity crosswalk producer (unify-channel-conversations P0): every
    // inbound address gets a row so usage/history resolve by the same key even
    // when it never maps to a room. Never overwrites an existing mapping.
    try {
      const { ensureIdentity } = await import("../../lib/channel-identity.js");
      ensureIdentity(rawDb, { platform: String(envelope.platform ?? bot.type ?? ""), chatKey: String(envelope.chatKey ?? "") });
    } catch (e) {
      console.warn(`[bot-events] identity bind failed for bot "${bot.name}": ${e?.message || e}`);
    }

    const assignee = envelope.assignee ?? null;
    const humanOwned = assignee?.type === "User";
    const platform = String(envelope.platform ?? bot.type ?? "unknown");
    const threadKey = String(envelope.chatKey ?? "");
    let ownership = { ownerKind: humanOwned ? "human" : "ai", ownerRef: null };
    let before = { ownerKind: "unassigned", ownerRef: null };
    try {
      const threads = await import("../../lib/conversation-thread.js");
      before = threads.ownershipOf(rawDb, platform, threadKey);
      threads.upsertThread(rawDb, {
        surface: platform,
        threadKey,
        ownerKind: humanOwned ? "human" : "ai",
        ownerRef: humanOwned ? String(assignee?.id ?? "") || null : null,
        window: { platform, chatType: envelope.chatType ?? null },
      });
      ownership = threads.ownershipOf(rawDb, platform, threadKey);
    } catch (e) {
      // A thread-write failure must not make the bot drop the message; the
      // Chatwoot assignee guard below still protects the human.
      console.warn(`[bot-events] thread upsert failed for bot "${bot.name}": ${e?.message || e}`);
      if (humanOwned) ownership = { ownerKind: "human", ownerRef: String(assignee?.id ?? "") || null };
    }
    try {
      const { appendMessage } = await import("../../lib/thread-history.js");
      appendMessage(rawDb, { surface: platform, threadKey, role: "visitor", text });
    } catch (e) {
      console.warn(`[bot-events] visitor history write failed: ${e?.message || e}`);
    }
    if (ownership.ownerKind === "human") {
      console.log(`[bot-events] bot "${bot.name}" skipped: conversation owned by a human (${ownership.ownerRef ?? assignee?.id ?? "?"})`);
      return res.status(200).json({ ok: true, note: "handed-off" });
    }

    // Deliberately not awaited: fd-bot retries on a non-2xx, and an agent turn
    // that takes minutes must not hold the delivery confirmation open. A failed
    // turn is THIS cell's problem to log, not a reason to redeliver a message
    // that already reached us.
    let wireText = text;
    if (before.ownerKind === "human" && ownership.ownerKind !== "human") {
      // The conversation came back from a human: give the AI what was said so
      // it does not repeat or contradict the person.
      try {
        const { recentMessages, formatHistoryPrefix } = await import("../../lib/thread-history.js");
        const prefix = formatHistoryPrefix(recentMessages(db, platform, threadKey, 10));
        if (prefix) wireText = `${prefix}\n\n${text}`;
      } catch (e) {
        console.warn(`[bot-events] history prefix failed: ${e?.message || e}`);
      }
    }
    void runTurn(bot.id, {
      chatKey: String(envelope.chatKey ?? ""),
      senderName: envelope.senderName ?? envelope.senderId ?? null,
      text: wireText,
    }).catch((err) => console.warn(`[bot-events] turn failed for bot "${bot.name}": ${err.message}`));

    return res.status(200).json({ ok: true });
  });

  // Body-parser failures answer a machine-readable 400/413 rather than 500.
  app.use(EVENTS_PREFIX, (err, _req, res, next) => {
    if (!err) return next();
    res.status(err.status === 413 ? 413 : 400).json({ error: "Malformed request body" });
  });
}
