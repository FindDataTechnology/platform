// Human ownership layer for Tide sprint packets: claim / assign / takeover /
// release. AI stage responsibility stays derived from the mode method; this
// module only records which human is currently accountable for a packet and
// keeps an append-only audit trail on the record (persisted with saveSprintRecord).

export const OWNERSHIP_ACTIONS = Object.freeze(["claim", "assign", "takeover", "release"]);

const FROZEN_STATUSES = new Set(["integrated", "landed", "no_changes"]);
const MAX_ACTOR_CHARS = 120;
const MAX_NOTE_CHARS = 500;
const MAX_LOG_ENTRIES = 100;

function ownershipError(code, message, details) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

/**
 * Mutate sprint in place to apply one human ownership action.
 *
 * - claim:    actor claims an unowned packet (or an already self-owned one,
 *             which is an idempotent no-op with changed=false)
 * - assign:   current owner hands the packet to another person (`to` required)
 * - takeover: another person takes over an owned packet (`to` required,
 *             non-empty note/理由 required; old owner kept in audit `from`)
 * - release:  current owner (or an operator) releases the packet back to unowned
 */
export function decideSprintOwnership(
  sprint,
  { packetId, action, to = "", by = "operator", note = "", now = Date.now() } = {},
) {
  const id = String(packetId ?? "").trim();
  if (!id) throw ownershipError("USAGE", "ownership requires packetId");
  const act = String(action ?? "").trim().toLowerCase();
  if (!OWNERSHIP_ACTIONS.includes(act)) {
    throw ownershipError("USAGE", `ownership action must be one of: ${OWNERSHIP_ACTIONS.join(", ")}`, { action: act });
  }
  const actor = cleanText(String(by ?? ""), MAX_ACTOR_CHARS) || "operator";
  const rawNote = cleanText(String(note ?? ""), MAX_NOTE_CHARS);
  const rawTo = cleanText(String(to ?? ""), MAX_ACTOR_CHARS);

  const packet = (Array.isArray(sprint?.packets) ? sprint.packets : []).find((p) => p && p.id === id);
  if (!packet) throw ownershipError("PACKET_NOT_FOUND", "packet not found: " + id, { packetId: id });
  if (FROZEN_STATUSES.has(packet.status)) {
    throw ownershipError("PACKET_CLOSED", `packet ${id} is ${packet.status}; ownership is frozen`, {
      packetId: id,
      status: packet.status,
    });
  }

  const current = cleanText(String(packet.ownership?.assignee ?? ""), MAX_ACTOR_CHARS) || null;
  let target = null;
  if (act === "claim") {
    if (rawTo && rawTo !== actor) {
      throw ownershipError("USAGE", "claim always assigns to --by; use assign or takeover to target another person", {
        to: rawTo,
        by: actor,
      });
    }
    if (current && current !== actor) {
      throw ownershipError("OWNERSHIP_CONFLICT", `packet ${id} is already owned by ${current}; use takeover with a reason`, {
        packetId: id,
        currentOwner: current,
      });
    }
    target = actor;
  } else if (act === "assign") {
    if (!current) {
      throw ownershipError("OWNERSHIP_NOT_CLAIMED", `packet ${id} has no current owner; claim it first`, { packetId: id });
    }
    if (!rawTo) throw ownershipError("USAGE", "assign requires --to <assignee>");
    if (rawTo === current) {
      throw ownershipError("OWNERSHIP_UNCHANGED", `packet ${id} is already owned by ${current}`, {
        packetId: id,
        currentOwner: current,
      });
    }
    target = rawTo;
  } else if (act === "takeover") {
    if (!current) {
      throw ownershipError("OWNERSHIP_NOT_CLAIMED", `packet ${id} has no current owner; use claim instead`, { packetId: id });
    }
    target = rawTo || actor;
    if (target === current) {
      throw ownershipError("OWNERSHIP_UNCHANGED", `packet ${id} is already owned by ${current}`, {
        packetId: id,
        currentOwner: current,
      });
    }
    if (!rawNote) throw ownershipError("TAKEOVER_NOTE_REQUIRED", "takeover requires a non-empty note explaining why");
  } else if (act === "release") {
    if (!current) {
      throw ownershipError("OWNERSHIP_NOT_CLAIMED", `packet ${id} has no current owner to release`, { packetId: id });
    }
    target = null;
  }

  if (act === "claim" && current === actor) {
    return {
      ok: true,
      changed: false,
      sprintId: sprint?.sprintId ?? null,
      packetId: id,
      action: act,
      previousOwner: current,
      owner: current,
      ownership: packet.ownership ?? { assignee: current },
      entry: null,
      ownershipLog: Array.isArray(packet.ownershipLog) ? packet.ownershipLog.slice(-20) : [],
    };
  }

  const at = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).toISOString();
  const entry = { at, action: act, from: current, to: target, by: actor, ...(rawNote ? { note: rawNote } : {}) };
  const log = [...(Array.isArray(packet.ownershipLog) ? packet.ownershipLog : []), entry].slice(-MAX_LOG_ENTRIES);
  packet.ownershipLog = log;
  packet.ownership = target
    ? {
      assignee: target,
      assignedBy: actor,
      assignedAt: at,
      action: act,
      ...(rawNote ? { note: rawNote } : {}),
    }
    : null;
  sprint.updatedAt = Number.isFinite(Number(now)) ? Number(now) : Date.now();

  return {
    ok: true,
    changed: true,
    sprintId: sprint?.sprintId ?? null,
    packetId: id,
    action: act,
    previousOwner: current,
    owner: target,
    ownership: packet.ownership,
    entry,
    ownershipLog: log.slice(-20),
  };
}

export default { OWNERSHIP_ACTIONS, decideSprintOwnership };
