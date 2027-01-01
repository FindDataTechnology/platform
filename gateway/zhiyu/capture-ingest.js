// ── Capture ingest: a meeting recording enters a voice room (D9's transport) ──
//
// `voice-route.js` reads `meta.capture` off a room message; nothing in the
// platform could put it there, because the capture store and the room store
// (PostgreSQL schema `zhiyu`) live in two processes. This is that hop.
//
// Three properties, each one a rule this file cannot bend:
//
//   1. CAPTURE-ONLY. Every transcript message must carry parseable evidence; a
//      message without it is refused rather than accepted as a plain human line.
//      The ONE additional block is `minutes`: the AI summary of the same
//      capture, posted once under a fixed recorder seat with a capture-scoped
//      clientMsgId (so a retry cannot duplicate it). A general-purpose "post
//      into a room as anyone" machine face would still be a much larger door.
//   2. ONE MESSAGE, ONE SPEAKER. The split happened upstream (each message is
//      one stretch of one person); this file does not re-merge them, because
//      re-merging is exactly how a message ends up claiming two people.
//   3. THE PERSON NAMED, NOT THE CALLER. The sender is the attributed member
//      when the room knows them; the caller's identity is only the fallback,
//      and the fallback is REPORTED (`senderFallback`) so the platform can say
//      so instead of quietly attributing a stranger's words to the operator.
//   4. A MEETING STREAM IS CHECKED AGAINST ITS MEETING. When the batch names a
//      `meetingId`, the meeting must exist in THIS room, be `open`, and every
//      message's `seatOwnerMemberId` must be a member who actually JOINED it.
//      Without this, `streamId` would be a client-side claim — and that claim is
//      the only thing the router trusts for "whose words are these".

import express from "express";
import { GATEWAY_SECRET_HEADER } from "../../server/auth.js";
import { cellDoorAuthorized } from "../cell-credential.js";
import { captureEvidence } from "./voice-route.js";
import { deliverEvidenceMessage } from "./meeting-agent.js";

const MAX_MESSAGES = 200;

// The delivery rule, independent of HTTP. `registerZhiyuCaptureIngest` wraps
// this with the machine-credential door for the gateway; the single-process
// local server calls it in-process from the platform `/api/voice/*` route so
// "record → AI minutes → send to topic" does not have to fetch its own port.
export function createCaptureIngestHandler({ store, humanMessageHook, maxChars = 16_000 }) {
  /** The decision the router just wrote for this message, or null if it wrote none. */
  const decisionAfter = (roomId, sinceSeq) => {
    const rows = store.messagesAfter(roomId, sinceSeq, { limit: 500 });
    const row = rows.find((m) => m?.meta?.event === "route_decision");
    if (!row) return null;
    return {
      basis: row.meta.kind ?? null,
      recipients: row.meta.recipients ?? [],
      candidates: row.meta.candidates ?? [],
      reason: row.meta.reason ?? null,
    };
  };

  const maxSeqOf = (roomId) => {
    const rows = store.messagesAfter(roomId, 0, { limit: 100_000 });
    return rows.length ? Number(rows[rows.length - 1].seq ?? 0) : 0;
  };

  return async function ingestCapture({ roomId, actor, body = {} }) {
    const actorEmail = String(actor?.email ?? "").trim().toLowerCase();
    if (!actorEmail) return { status: 401, body: { error: "machine credential required" } };
    const actorRef = { email: actorEmail };
    const room = store.roomGet(roomId);
    if (!room) return { status: 404, body: { error: "not found" } };
    if (room.status !== "active") return { status: 409, body: { error: "room ended" } };

    // Authority: the owner, or a person who is already an active member. A
    // capture is a private conversation being published — being able to reach
    // the room is the bar, and it is the same bar the human POST uses.
    const actorMember = store.memberFor(room.id, "user", actorRef.email);
    const isOwner = String(room.ownerEmail ?? "").toLowerCase() === actorRef.email;
    // Only an ACTIVE seat (or the owner) may publish. A former member's row
    // survives with state=left|removed; it must not keep the door open.
    if (!isOwner && !(actorMember && actorMember.state === "active")) {
      return { status: 403, body: { error: "not a member of this room" } };
    }

    const captureId = String(body?.captureId ?? "").trim().slice(0, 80);
    // Optional AI minutes block: one message, same capture, explicit shape.
    let minutes = null;
    if (body?.minutes !== undefined && body?.minutes !== null) {
      const raw = body.minutes;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { status: 400, body: { error: "field `minutes` must be an object", code: "bad_minutes" } };
      }
      const markdown = String(raw.markdown ?? "").replace(/\r\n/g, "\n").trim();
      if (!markdown) return { status: 400, body: { error: "minutes.markdown is required", code: "bad_minutes" } };
      if (markdown.length > 32_000) return { status: 400, body: { error: "minutes.markdown too long", code: "minutes_too_long" } };
      if (!captureId) return { status: 400, body: { error: "field `captureId` is required with minutes", code: "capture_id_required" } };
      minutes = { markdown, title: String(raw.title ?? "").trim().slice(0, 120) || null };
    }

    const list = Array.isArray(body?.messages) ? body.messages : [];
    if (!list.length && !minutes) return { status: 400, body: { error: "field `messages` is required" } };
    if (list.length > MAX_MESSAGES) return { status: 400, body: { error: "too many messages" } };

    // Meeting streams (add-meeting-capture). Absent = the standalone path, which
    // must behave exactly as before, so nothing below runs without a meetingId.
    const meetingId = String(body?.meetingId ?? "").trim();
    let meeting = null;
    if (meetingId) {
      meeting = store.meetingGet(meetingId);
      if (!meeting || meeting.roomId !== room.id) {
        return { status: 404, body: { error: "meeting not found in this room", code: "meeting_not_found" } };
      }
      if (meeting.status !== "open") {
        return { status: 409, body: { error: "meeting ended", code: "meeting_not_open" } };
      }
      const joined = new Set(store.meetingParticipants(meeting.id).map((p) => p.memberRef));
      for (const m of list) {
        const owner = String(m?.capture?.seatOwnerMemberId ?? m?.capture?.declaredMemberId ?? "").trim();
        // A stream with no person is ALLOWED through here: it is the mixed-mic
        // case, which must land as needs_confirmation rather than be refused.
        // But when it names someone, that person must be an attendee.
        if (owner && !joined.has(owner)) {
          return {
            status: 409,
            body: {
              error: "speaker has not joined this meeting",
              code: "meeting_member_not_joined",
              detail: { member: owner },
            },
          };
        }
      }
    }

    // Validate the whole batch before writing any of it: half a meeting is not
    // a usable transcript, and a partial write is one nobody can retry cleanly.
    for (const m of list) {
      const content = String(m?.content ?? "").trim();
      if (!content) return { status: 400, body: { error: "every message needs `content`" } };
      if (content.length > maxChars) return { status: 400, body: { error: "content too long" } };
      if (!captureEvidence({ meta: { capture: m?.capture } })) {
        return { status: 400, body: { error: "every message needs capture evidence", code: "evidence_required" } };
      }
    }

    let minutesResult = null;
    if (minutes) {
      const seat = store.memberEnsure({
        roomId: room.id,
        kind: "agent",
        ref: "recorder:minutes",
        display: "录音纪要",
        historyGrant: "join_from",
        invitedBy: "capture-ingest",
      });
      const appended = store.messageAppend({
        roomId: room.id,
        kind: "agent",
        senderMemberId: seat.id,
        fromAgent: 1,
        content: minutes.markdown,
        // Retried delivery (platform retry after a lost response) collapses on
        // this id: one capture, one minutes message, ever.
        clientMsgId: `recording_minutes:${captureId}`,
        meta: {
          source: "capture_minutes",
          event: "recording_minutes",
          captureId,
          title: minutes.title,
          actor: actorRef.email,
        },
      });
      minutesResult = { seq: appended.seq, duplicate: Boolean(appended.duplicate) };
    }

    const delivered = [];
    for (const m of list) {
      const content = String(m.content).trim();
      const evidence = captureEvidence({ meta: { capture: m.capture } });
      const before = maxSeqOf(room.id);
      const out = await deliverEvidenceMessage({
        store, room, meetingId: meeting?.id ?? null, content, capture: evidence,
        memberRef: m?.memberRef ?? null, actorRef: actorMember?.ref ?? null, source: "capture", humanMessageHook,
      });
      if (out.error) return { status: out.status, body: { error: out.error } };
      delivered.push({
        seq: out.row.seq,
        senderRef: out.senderRef,
        ...(out.senderFallback ? { senderFallback: true, namedRef: out.namedRef } : {}),
        decision: decisionAfter(room.id, before),
      });
    }

    return {
      status: 200,
      body: {
        ok: true,
        roomId: room.id,
        delivered,
        ...(minutesResult ? { minutes: minutesResult } : {}),
      },
    };
  };
}

export function registerZhiyuCaptureIngest(app, { store, humanMessageHook, secret, maxChars = 16_000 }) {
  const actorFor = (req) => {
    const provided = req.headers[GATEWAY_SECRET_HEADER];
    if (!cellDoorAuthorized(provided, secret)) return null;
    const email = String(req.headers["x-actor-email"] ?? "").trim().toLowerCase();
    return email ? { email } : null;
  };
  const ingest = createCaptureIngestHandler({ store, humanMessageHook, maxChars });

  app.post("/api/zhiyu/capture-ingest/rooms/:id/messages", express.json({ limit: "512kb" }), async (req, res) => {
    const actor = actorFor(req);
    if (!actor) return res.status(401).json({ error: "machine credential required" });
    const out = await ingest({ roomId: req.params.id, actor, body: req.body ?? {} });
    res.status(out.status).json(out.body);
  });

  return { ingest };
}