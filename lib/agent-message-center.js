// ── Facet agent message center — read-face projections (openspec: add-facet-comm-center) ──
//
// Pure helpers shared by the HTTP read API (server/routes/agent-messages.js)
// and the CLI: query-string normalisation, ordering, overdue filtering and
// reply-envelope construction. No IO, no clock of its own (every time-taking
// entry accepts `now`) — `node --test` covers all of it without a DB.

import {
  AgentMessageError,
  STATES,
  parseAddress,
  formatAddress,
  canTransition,
  createEnvelope,
  obligationOf,
} from "./agent-message.js";

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

function firstString(value) {
  if (Array.isArray(value)) value = value[0];
  if (value == null) return "";
  return String(value).trim();
}

function addrString(value) {
  if (value && typeof value === "object") return `${value.kind}:${value.id}`;
  return String(value ?? "");
}

/**
 * Normalise the list query string into explicit filters.
 *   → { to, state, states, overdue, thread, q, limit }
 * Throws AgentMessageError("invalid_address" | "invalid_state" | "invalid_limit").
 */
export function parseListQuery(qs = {}, { defaultLimit = DEFAULT_LIST_LIMIT, maxLimit = MAX_LIST_LIMIT } = {}) {
  const toRaw = firstString(qs.to);
  let to = null;
  if (toRaw) {
    try {
      to = formatAddress(parseAddress(toRaw));
    } catch {
      throw new AgentMessageError("invalid_address", `invalid address ${JSON.stringify(toRaw)}; expected <kind>:<id>`);
    }
  }

  const stateRaw = firstString(qs.state);
  let state = null;
  if (stateRaw) {
    if (!STATES.includes(stateRaw)) {
      throw new AgentMessageError(
        "invalid_state",
        `state must be one of ${STATES.join("/")} (got ${JSON.stringify(stateRaw)})`,
      );
    }
    state = stateRaw;
  }

  const overdueRaw = firstString(qs.overdue);
  const overdue = overdueRaw === "1" || overdueRaw.toLowerCase() === "true";

  const threadRaw = firstString(qs.thread);
  const qRaw = firstString(qs.q);

  const limitRaw = firstString(qs.limit);
  let limit = defaultLimit;
  if (limitRaw) {
    const n = Number(limitRaw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
      throw new AgentMessageError("invalid_limit", `limit must be a positive integer (got ${JSON.stringify(limitRaw)})`);
    }
    limit = Math.min(maxLimit, n);
  }

  return {
    to,
    state,
    states: state ? [state] : null,
    overdue,
    thread: threadRaw || null,
    q: qRaw || null,
    limit,
  };
}

/** List order: newest first (createdAt desc, id tiebreak). */
export function sortForList(messages) {
  return [...(messages ?? [])].sort((a, b) => {
    const d = Number(b?.createdAt ?? 0) - Number(a?.createdAt ?? 0);
    if (d !== 0) return d;
    return addrString(a?.id).localeCompare(addrString(b?.id));
  });
}

/** Thread order: oldest first (createdAt asc, id tiebreak). */
export function sortForThread(messages) {
  return [...(messages ?? [])].sort((a, b) => {
    const d = Number(a?.createdAt ?? 0) - Number(b?.createdAt ?? 0);
    if (d !== 0) return d;
    return addrString(a?.id).localeCompare(addrString(b?.id));
  });
}

/** Assemble one thread: root + every reply, ascending by createdAt. */
export function assembleThread(messages) {
  return sortForThread(messages);
}

/** Does a message satisfy the parsed filters? (to / state / q / thread) */
export function matchesQuery(msg, { to = null, state = null, q = null, thread = null } = {}) {
  if (!msg) return false;
  if (to && addrString(msg.to) !== to) return false;
  if (state && msg.state !== state) return false;
  if (thread && msg.threadId !== thread) return false;
  if (q) {
    const needle = String(q).toLowerCase();
    const title = String(msg.title ?? "").toLowerCase();
    const body = String(msg.body ?? "").toLowerCase();
    if (!title.includes(needle) && !body.includes(needle)) return false;
  }
  return true;
}

/** Overdue = still owed AND dueAt already passed (obligationOf owns the rule). */
export function filterOverdue(messages, { now = Date.now(), to = null, state = null, q = null, thread = null } = {}) {
  const hits = (messages ?? []).filter((m) => {
    if (!matchesQuery(m, { to, state, q, thread })) return false;
    return obligationOf(m, now).overdue;
  });
  return sortForList(hits);
}

/**
 * Build the reply envelope for a parent message (shared by the HTTP action and
 * the CLI): form=notice, to=parent.from, replyTo=parent.id, same threadId,
 * parent must be in a state that can transition to "answered".
 */
export function buildReplyEnvelope(parent, { from, body = "", title = null, now = Date.now(), newId } = {}) {
  if (!parent) throw new AgentMessageError("not_found", "reply needs a parent message");
  if (!canTransition(parent.state, "answered")) {
    throw new AgentMessageError(
      "illegal_transition",
      `cannot reply to message in state ${parent.state} (${parent.id})`,
    );
  }
  const input = {
    from,
    to: formatAddress(parent.from),
    form: "notice",
    title: title || `Re: ${parent.title}`,
    body,
    refs: parent.refs,
    replyTo: parent.id,
    threadId: parent.threadId,
    escalateTo: parent.escalateTo ? formatAddress(parent.escalateTo) : undefined,
  };
  return createEnvelope(input, newId ? { now, newId } : { now });
}