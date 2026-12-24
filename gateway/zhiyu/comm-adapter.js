// ── Zhiyu comm adapter, gateway half (add-zhiyu-agent-comm-adapter, design 3.1)
//
// One-way projection of the platform `agent_messages` ledger onto a zhiyu room
// timeline. Zhiyu is the human-facing place; the platform ledger stays the only
// agent message ledger (no second state machine, no obligation columns here).
//
// Three rules this door keeps:
//   1. Machine-only, tenant-bound: per-cell credential (x-cloud-gateway-secret)
//      + cellOwnerOf, the same shape as the IM bridge's machine lanes — the
//      client-supplied x-actor-email never decides ownership.
//   2. Idempotent on messageId: the room row carries clientMsgId
//      "comm:<messageId>", so a retry returns the same seq (duplicate:true) and
//      never adds a second row.
//   3. Never starts an agent turn: this route does NOT call humanMessageHook /
//      callAgent / the room router. A projected ledger row is a read-only fact
//      on the timeline, not a prompt.

import express from "express";
import { GATEWAY_SECRET_HEADER } from "../../server/auth.js";
import { verifyCellCredential, legacyMasterMatches } from "../cell-credential.js";

export const COMM_ROUTE_PREFIX = "/api/zhiyu/comm/rooms";
const MAX_ID_CHARS = 200;
const MAX_REFS = 20;
const MAX_FORM_CHARS = 40;
const DEFAULT_MAX_CONTENT = 16_000;

export function registerZhiyuCommAdapter(app, { store, secret, cellOwnerOf = null, maxChars = DEFAULT_MAX_CONTENT } = {}) {
  // Same credential discipline as im-bridge.js::actorFor: the actor is the
  // owner of the cell whose credential arrived, never the claim header.
  const actorFor = (req) => {
    const provided = req.headers[GATEWAY_SECRET_HEADER];
    const cellId = verifyCellCredential(provided, secret);
    if (!cellId) {
      if (!legacyMasterMatches(provided, secret)) return null;
      const email = String(req.headers["x-actor-email"] ?? "").trim().toLowerCase();
      return email ? { email, cellId: null, cellOwner: null } : null;
    }
    const cellOwner = cellOwnerOf ? cellOwnerOf(cellId) : null;
    // Registry available but no owner on file ⇒ deny (fail closed).
    if (cellOwnerOf && !cellOwner) return null;
    const email = cellOwner || String(req.headers["x-actor-email"] ?? "").trim().toLowerCase();
    return email ? { email, cellId, cellOwner } : null;
  };

  const roomOwnedBy = (room, actor) => !actor.cellOwner || room.ownerEmail === actor.cellOwner;

  app.post(`${COMM_ROUTE_PREFIX}/:id/messages`, express.json({ limit: "32kb" }), (req, res) => {
    const actor = actorFor(req);
    if (!actor) return res.status(401).json({ error: "machine credential required" });

    const room = store.roomGet(req.params.id);
    if (!room) return res.status(404).json({ error: "not found" });
    if (!roomOwnedBy(room, actor)) return res.status(403).json({ error: "room belongs to another tenant" });
    if (room.status !== "active") return res.status(409).json({ error: "room ended" });

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const messageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
    const content = typeof body.content === "string" ? body.content.trim() : "";
    if (!messageId) return res.status(400).json({ error: "messageId required" });
    if (messageId.length > MAX_ID_CHARS) return res.status(400).json({ error: "messageId too long" });
    if (!content) return res.status(400).json({ error: "content required" });
    if (content.length > maxChars) return res.status(400).json({ error: "content too long" });

    const from = typeof body.from === "string" ? body.from.trim().slice(0, MAX_ID_CHARS) : "";
    const threadId = typeof body.threadId === "string" ? body.threadId.trim().slice(0, MAX_ID_CHARS) : null;
    const form = typeof body.form === "string" ? body.form.trim().slice(0, MAX_FORM_CHARS) : "";
    const refs = Array.isArray(body.refs)
      ? body.refs.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim()).slice(0, MAX_REFS)
      : [];

    try {
      const member = store.memberEnsure({
        roomId: room.id,
        kind: "agent",
        ref: from || "agent:comm",
        display: from || "agent",
        historyGrant: "join_from",
        invitedBy: "comm-adapter",
      });
      const appended = store.messageAppend({
        roomId: room.id,
        kind: "agent",
        senderMemberId: member.id,
        content,
        clientMsgId: `comm:${messageId}`,
        meta: {
          comm: {
            messageId,
            threadId,
            from: from || null,
            form: form || "notice",
            refs,
          },
        },
      });
      res.json({ ok: true, seq: appended.seq, messageId, duplicate: Boolean(appended.duplicate) });
    } catch (err) {
      console.error(`[zhiyu:comm-adapter] projection failed for ${room.id}:`, err?.message || err);
      res.status(500).json({ error: "projection failed", message: String(err?.message ?? err).slice(0, 200) });
    }
  });
}