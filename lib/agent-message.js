// ── Facet agent communication — one envelope, many forms ────────────────────
//
// openspec: facet-agent-comm. Pure domain module: no IO, no DB, no clock of
// its own (every time-taking entry accepts `now`). Everything a message *is*
// and *owes* lives here:
//
//   · ADDRESS        <kind>:<id> over user | agent | role | team | topic.
//                    Addresses name identities (roles/teams/topics), never
//                    ephemeral session or task ids — those go into `refs`.
//   · FORMS          notice / topic / alert / request / ask / handoff /
//                    delegate — one envelope, different obligation + default
//                    due + default priority (MESSAGE_FORMS).
//   · ENVELOPE       createEnvelope() validates and stamps the one shape all
//                    forms (and one table) share.
//   · STATE MACHINE  open → acked → resolved, open → answered → resolved,
//                    open → resolved|expired, resolved|expired → open (reopen).
//   · OBLIGATION     obligationOf(msg, now) answers "does anyone still owe
//                    what, and is it overdue". A ledger entry nobody owes
//                    anything for is just telemetry — this is the teeth.
//   · DEDUPE         dedupeFingerprint(text) normalises volatile tokens so
//                    the same blocker reported by ten sessions is ONE item
//                    with occurrences=10, not ten rows.
//   · INBOX TEXT     renderInboxBlock() renders the turn-boundary block that
//                    gets appended to a worker prompt (empty when nothing is
//                    open — callers keep byte-identical prompts).

import { createHash } from "node:crypto";

export const SCHEMA = "facet-agent-message/v0";

export const ADDRESS_KINDS = Object.freeze(["user", "agent", "role", "team", "topic"]);

export const PRIORITIES = Object.freeze(["low", "normal", "high", "urgent"]);

export const STATES = Object.freeze(["open", "acked", "answered", "resolved", "expired"]);

/** Closed-state set: once here, only an explicit reopen brings the item back. */
export const TERMINAL_STATES = Object.freeze(["resolved", "expired"]);

export const MESSAGE_FORMS = Object.freeze({
  notice: Object.freeze({
    id: "notice",
    obligation: "none",
    defaultDueMs: null,
    defaultPriority: "normal",
    description: "知会（FYI）：单向告知，无回执义务",
  }),
  topic: Object.freeze({
    id: "topic",
    obligation: "none",
    defaultDueMs: null,
    defaultPriority: "low",
    description: "发布/订阅流：不指名收件人，按主题读",
  }),
  alert: Object.freeze({
    id: "alert",
    obligation: "ack",
    defaultDueMs: 30 * 60_000,
    defaultPriority: "high",
    description: "告警：必须有人认领（ack）",
  }),
  request: Object.freeze({
    id: "request",
    obligation: "ack",
    defaultDueMs: 24 * 3600_000,
    defaultPriority: "normal",
    description: "请办（待办）：必须认领，做到 resolved",
  }),
  ask: Object.freeze({
    id: "ask",
    obligation: "reply",
    defaultDueMs: 60 * 60_000,
    defaultPriority: "normal",
    description: "提问：必须得到一个 reply",
  }),
  handoff: Object.freeze({
    id: "handoff",
    obligation: "ack",
    defaultDueMs: 4 * 3600_000,
    defaultPriority: "normal",
    description: "交接：接收方接手，成为新属主",
  }),
  delegate: Object.freeze({
    id: "delegate",
    obligation: "result",
    defaultDueMs: 4 * 3600_000,
    defaultPriority: "normal",
    description: "委派：完成后回传 result",
  }),
});

export class AgentMessageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AgentMessageError";
    this.code = code;
  }
}

// ── Address ─────────────────────────────────────────────────────────────────

const ADDR_ID_RE = /^[^\s]{1,120}$/;

function validateAddressParts(kind, id) {
  if (!ADDRESS_KINDS.includes(kind)) {
    throw new AgentMessageError(
      "invalid_address_kind",
      `unknown address kind ${JSON.stringify(kind)}; expected one of ${ADDRESS_KINDS.join("/")}`,
    );
  }
  if (!id || !ADDR_ID_RE.test(id)) {
    throw new AgentMessageError(
      "invalid_address_id",
      `address id must be 1..120 non-whitespace chars (got ${JSON.stringify(id)})`,
    );
  }
  return { kind, id };
}

/**
 * Parse an address from `"kind:id"` or `{kind, id}`. Throws AgentMessageError
 * — a caller MUST NOT silently drop a message whose address is malformed.
 */
export function parseAddress(input) {
  if (input && typeof input === "object") {
    const kind = String(input.kind ?? "").trim();
    const id = String(input.id ?? "").trim();
    return validateAddressParts(kind, id);
  }
  const raw = String(input ?? "").trim();
  const sep = raw.indexOf(":");
  if (sep <= 0) {
    throw new AgentMessageError(
      "invalid_address",
      `address must look like <kind>:<id> (got ${JSON.stringify(input)})`,
    );
  }
  return validateAddressParts(raw.slice(0, sep).trim(), raw.slice(sep + 1).trim());
}

export function formatAddress(addr) {
  const a = parseAddress(addr);
  return `${a.kind}:${a.id}`;
}

// ── Envelope ────────────────────────────────────────────────────────────────

let _seq = 0;

/** Default message id: `amsg_<base36 ts>_<seq>` (deterministic per process). */
export function defaultMessageId(now = Date.now()) {
  _seq = (_seq + 1) % 1_000_000;
  return `amsg_${Number(now).toString(36)}_${_seq.toString(36)}`;
}

function cleanText(value, { max, multiline = true } = {}) {
  let s = String(value ?? "");
  if (!multiline) s = s.replace(/[\r\n]+/g, " ");
  // Control chars (except \n / \t / \r) never belong in a message payload.
  // Filtered by code point (a control-char regex trips the repo lint rule).
  s = Array.from(s).filter((ch) => {
    const c = ch.codePointAt(0);
    return c === 0x0a || c === 0x09 || c === 0x0d || (c >= 0x20 && c !== 0x7f);
  }).join("");
  return s.trim().slice(0, max);
}

function normalizeRefs(refs) {
  if (refs == null) return [];
  const list = Array.isArray(refs) ? refs : [refs];
  const out = [];
  for (const r of list) {
    if (r == null) continue;
    let s;
    if (typeof r === "object") {
      const kind = String(r.kind ?? "").trim();
      const id = String(r.id ?? "").trim();
      if (!kind || !id) continue;
      s = `${kind}:${id}`;
    } else {
      s = String(r).trim();
    }
    if (!s) continue;
    s = s.slice(0, 200);
    if (!out.includes(s)) out.push(s);
  }
  return out.slice(0, 20);
}

/**
 * Create a validated envelope for any form. `opts.now` / `opts.newId` exist so
 * tests are deterministic. Throws AgentMessageError on invalid input.
 */
export function createEnvelope(input = {}, opts = {}) {
  const now = Number(opts.now ?? Date.now());
  const newId = typeof opts.newId === "function" ? opts.newId : defaultMessageId;

  const formId = String(input.form ?? "").trim();
  const formDef = MESSAGE_FORMS[formId];
  if (!formDef) {
    throw new AgentMessageError(
      "unknown_form",
      `unknown form ${JSON.stringify(input.form)}; expected one of ${Object.keys(MESSAGE_FORMS).join("/")}`,
    );
  }

  const from = parseAddress(input.from);
  const to = parseAddress(input.to);

  const title = cleanText(input.title, { max: 200, multiline: false });
  if (!title) throw new AgentMessageError("missing_title", "title is required (<=200 chars)");

  const body = cleanText(input.body, { max: 8000 });
  const refs = normalizeRefs(input.refs);

  const priority = input.priority == null ? formDef.defaultPriority : String(input.priority).trim();
  if (!PRIORITIES.includes(priority)) {
    throw new AgentMessageError(
      "invalid_priority",
      `priority must be one of ${PRIORITIES.join("/")} (got ${JSON.stringify(input.priority)})`,
    );
  }

  let dueAt = null;
  if (input.dueAt != null) {
    dueAt = Number(input.dueAt);
    if (!Number.isFinite(dueAt) || dueAt <= 0) {
      throw new AgentMessageError("invalid_due_at", `dueAt must be an epoch-ms number (got ${JSON.stringify(input.dueAt)})`);
    }
  } else if (formDef.defaultDueMs != null) {
    dueAt = now + formDef.defaultDueMs;
  }

  const dedupeKey = input.dedupeKey == null || input.dedupeKey === ""
    ? null
    : String(input.dedupeKey).trim().slice(0, 200);

  const id = String(newId(now));
  const threadId = input.threadId ? String(input.threadId).trim().slice(0, 120) : id;
  const replyTo = input.replyTo ? String(input.replyTo).trim().slice(0, 120) : null;
  const escalateTo = input.escalateTo == null || input.escalateTo === "" ? null : parseAddress(input.escalateTo);

  return {
    schema: SCHEMA,
    id,
    threadId,
    replyTo,
    from,
    to,
    form: formId,
    title,
    body,
    refs,
    dedupeKey,
    priority,
    state: "open",
    createdAt: now,
    updatedAt: now,
    dueAt,
    ackedAt: null,
    ackedBy: null,
    answeredAt: null,
    answeredBy: null,
    resolvedAt: null,
    resolvedBy: null,
    resolution: null,
    expiredAt: null,
    reopenCount: 0,
    occurrences: 1,
    lastSeenAt: now,
    escalateTo,
  };
}

// ── State machine ───────────────────────────────────────────────────────────

const TRANSITIONS = Object.freeze({
  open: Object.freeze(["acked", "answered", "resolved", "expired"]),
  acked: Object.freeze(["resolved", "expired"]),
  answered: Object.freeze(["resolved"]),
  resolved: Object.freeze(["open"]),
  expired: Object.freeze(["open"]),
});

export function canTransition(fromState, toState) {
  return (TRANSITIONS[fromState] ?? []).includes(toState);
}

/**
 * Pure transition: returns a NEW message object; never mutates the input.
 * Refuses illegal transitions with AgentMessageError("illegal_transition").
 */
export function transition(msg, next, { now = Date.now(), by = null, note = null } = {}) {
  if (!STATES.includes(next)) {
    throw new AgentMessageError("unknown_state", `unknown state ${JSON.stringify(next)}`);
  }
  const cur = msg?.state;
  if (!canTransition(cur, next)) {
    throw new AgentMessageError("illegal_transition", `illegal transition ${cur} → ${next} (${msg?.id ?? "?"})`);
  }
  const out = { ...msg, state: next, updatedAt: now };
  const who = by == null ? null : formatAddress(by);

  if (next === "acked") {
    out.ackedAt = now;
    out.ackedBy = who;
  } else if (next === "answered") {
    out.answeredAt = now;
    out.answeredBy = who;
  } else if (next === "resolved") {
    out.resolvedAt = now;
    out.resolvedBy = who;
    out.resolution = note == null ? null : cleanText(note, { max: 2000 });
  } else if (next === "expired") {
    out.expiredAt = now;
  } else if (next === "open") {
    // reopen: a resolved/expired item comes back (regression) — keep the
    // reopen count as the signal, clear the old closing stamps.
    out.reopenCount = Number(msg.reopenCount ?? 0) + 1;
    out.resolvedAt = null;
    out.resolvedBy = null;
    out.resolution = null;
    out.expiredAt = null;
    out.ackedAt = null;
    out.ackedBy = null;
    out.answeredAt = null;
    out.answeredBy = null;
  }
  return out;
}

// ── Obligation ──────────────────────────────────────────────────────────────

function obligationOwed(kind, state) {
  if (!kind || kind === "none") return false;
  if (TERMINAL_STATES.includes(state)) return false;
  if (kind === "ack") return state === "open";
  if (kind === "reply") return state === "open";
  if (kind === "result") return state === "open" || state === "acked";
  return false;
}

/**
 * Who still owes what, and is it overdue?
 *   → { owed, kind: "ack"|"reply"|"result"|null, dueAt, overdue, overdueMs }
 */
export function obligationOf(msg, now = Date.now()) {
  const formDef = MESSAGE_FORMS[msg?.form];
  const kind = formDef?.obligation ?? "none";
  const owed = obligationOwed(kind, msg?.state);
  const dueAt = msg?.dueAt ?? null;
  const overdue = Boolean(owed && dueAt != null && Number(now) > Number(dueAt));
  return {
    owed,
    kind: kind === "none" ? null : kind,
    dueAt,
    overdue,
    overdueMs: overdue ? Number(now) - Number(dueAt) : 0,
  };
}

export function isTerminal(msg) {
  return TERMINAL_STATES.includes(msg?.state);
}

// ── Dedupe fingerprint ──────────────────────────────────────────────────────

/** Collapse volatile tokens so near-identical reports share one key. */
export function normalizeForDedupe(text) {
  return String(text ?? "")
    .toLowerCase()
    // hex ids (sha/commit) 7..40 chars → one token
    .replace(/\b[0-9a-f]{7,40}\b/g, "<sha>")
    // numbers (times, counts, line numbers) → one token
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export function dedupeFingerprint(text) {
  const norm = normalizeForDedupe(text);
  return `fp_${createHash("sha256").update(norm).digest("hex").slice(0, 16)}`;
}

// ── Inbox rendering (turn-boundary prompt block) ────────────────────────────

const PRIORITY_RANK = Object.freeze({ urgent: 0, high: 1, normal: 2, low: 3 });

function oneLine(value, max = 160) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function sortForInbox(messages) {
  return [...messages].sort((a, b) => {
    const d = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
    if (d !== 0) return d;
    return Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0);
  });
}

export function sortInbox(messages) {
  return sortForInbox(messages);
}

/**
 * Render the "未读收件箱" prompt block. Returns "" when there is nothing open
 * — callers rely on that to keep prompts byte-identical.
 */
export function renderInboxBlock(messages, { now = Date.now(), limit = 8, title = "未读收件箱" } = {}) {
  const open = (messages ?? []).filter((m) => m && !isTerminal(m));
  if (open.length === 0) return "";
  const sorted = sortForInbox(open);
  const rows = sorted.slice(0, limit).map((m) => {
    const ob = obligationOf(m, now);
    const tag = ob.overdue ? "overdue" : m.state;
    const refs = Array.isArray(m.refs) && m.refs.length > 0 ? ` refs=${m.refs.join(",")}` : "";
    const extra = Number(m.occurrences ?? 1) > 1 ? ` x${m.occurrences}` : "";
    return `- [${m.form}/${m.priority}/${tag}] ${m.id} from ${formatAddress(m.from)}: ${oneLine(m.title, 120)}${extra}${refs}`;
  });
  const more = open.length > rows.length ? `\n（另有 ${open.length - rows.length} 条未列，\`facet msg inbox --to <你> --json\` 查看全部）` : "";
  return (
    `\n\n## ${title}（facet agent-comm；读: \`facet msg inbox\`；闭环: \`facet msg ack|reply|resolve <id>\`）\n` +
    `共 ${open.length} 条未结；先看高优与 overdue：\n` +
    rows.join("\n") +
    more +
    "\n"
  );
}

/**
 * Compact inbox summary for duty inputs (steward tide-watch): counts + top N.
 * Never throws on odd input; returns a plain serialisable object.
 */
export function summarizeInbox(messages, { now = Date.now(), limit = 6 } = {}) {
  const list = (messages ?? []).filter((m) => m && !isTerminal(m));
  const sorted = sortForInbox(list);
  const overdueCount = list.filter((m) => obligationOf(m, now).overdue).length;
  return {
    open: list.length,
    overdue: overdueCount,
    top: sorted.slice(0, limit).map((m) => ({
      id: m.id,
      form: m.form,
      priority: m.priority,
      state: m.state,
      title: oneLine(m.title, 120),
      occurrences: Number(m.occurrences ?? 1),
      overdue: obligationOf(m, now).overdue,
    })),
  };
}