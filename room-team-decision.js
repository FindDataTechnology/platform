// Room conclusion → fleet decision item (openspec: room-team-decision-bridge).
// Mirrors zhiyu-promote.js: one explicit action, idempotent by source
// (`zhiyu:<roomId>/<seq>`), no automatic capture of room traffic. The decision
// item stays OPEN (pending the owner's approve/reject) — promotion never
// executes anything.

export const DEFAULT_DECISION_OPTIONS = Object.freeze([
  { value: "approve", label: "批准" },
  { value: "reject", label: "驳回" },
]);

export function decisionSourceOf(roomId, seq) {
  return `zhiyu:${roomId}/${seq}`;
}

export class RoomDecisionError extends Error {
  constructor(message, { status = 400, code = "bad_request" } = {}) {
    super(message);
    this.name = "RoomDecisionError";
    this.status = status;
    this.code = code;
  }
}

// The first meaningful line of the conclusion is the question text a decision
// card can render; the full body stays in the room.
function firstNonEmptyLine(text, max = 500) {
  const line = String(text ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? "";
  return line.slice(0, max);
}

/**
 * Turn one room conclusion into a pending fleet decision item.
 *
 * `write` is the fleet lane's write face (POST /:id/decisions/from-room on the
 * owning cell) and returns `{ decision, created }`. It is the ONLY writer:
 * this module computes the source key and provenance metadata, never touching
 * the fleet database itself. `bySource` is an optional local dedupe probe for
 * callers that can read the fleet lane cheaply; the cell route enforces the
 * same idempotency by `source_ref` when it is absent.
 */
export function promoteRoomConclusionToDecision({
  room,
  targetFleetId = null,
  seq,
  content,
  participants = [],
  by = "agent:zhiyu-promotion/1",
  question,
  options = DEFAULT_DECISION_OPTIONS,
  bySource = null,
  write,
} = {}) {
  if (!room || !room.id) throw new RoomDecisionError("room is required");
  // Unbound rooms keep the pre-change behaviour: no write path to any team.
  if (!room.fleetId) {
    throw new RoomDecisionError("room is not bound to a team", { status: 409, code: "room_unbound" });
  }
  if (targetFleetId != null && String(targetFleetId) !== String(room.fleetId)) {
    throw new RoomDecisionError("target team does not match the room's team", { status: 403, code: "cross_team" });
  }
  if (typeof write !== "function") {
    throw new RoomDecisionError("write seam is required", { status: 500, code: "no_write_face" });
  }
  const resolvedSeq = Number(seq);
  if (!Number.isInteger(resolvedSeq) || resolvedSeq < 0) {
    throw new RoomDecisionError("seq must be a non-negative integer", { code: "bad_seq" });
  }
  const sourceRef = decisionSourceOf(room.id, resolvedSeq);
  if (bySource) {
    const existing = bySource(sourceRef);
    if (existing) return { decision: existing, created: false };
  }
  const questionText = String(question ?? firstNonEmptyLine(content)).trim();
  if (!questionText) {
    throw new RoomDecisionError("conclusion has no content to promote", { code: "empty_conclusion" });
  }
  const detail = {
    source: "zhiyu",
    roomId: room.id,
    seq: resolvedSeq,
    participants: Array.isArray(participants) ? [...participants] : [],
    by,
  };
  return write({ fleetId: room.fleetId, sourceRef, question: questionText, options, detail });
}
