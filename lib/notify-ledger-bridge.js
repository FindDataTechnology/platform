// ── Notify → communication ledger bridge (openspec: add-facet-comm-center) ──
//
// One rule: a notification is a message BEFORE it is a transport. handleNotify
// writes the alert into `agent_messages` (form=alert, to=topic:ops.alerts)
// and only then fans out to IM sinks — so turning off Mattermost (or any
// other channel) never loses the record, it only loses one exit.
//
// This module owns exactly that insert and nothing else:
//
//   · buildNotifyEnvelope(message, opts)   pure: notify message → envelope
//   · recordNotifyInLedger(message, deps)  IO seam: store.insert, NEVER throws
//
// Degrade-open is the contract: a broken ledger must not block a notification.
// Every failure path answers { ok:false, error } and the caller keeps going.

import { createEnvelope } from "./agent-message.js";

/** Sender address for notification-sourced ledger rows. */
export const NOTIFY_LEDGER_FROM = "agent:notify";

/** Default topic address notifications are filed under (override: NOTIFY_LEDGER_TO). */
export const NOTIFY_LEDGER_TO = "topic:ops.alerts";

const TITLE_SUMMARY_MAX = 160;
const BODY_MAX = 2000;

/** notify tool priorities → agent-message priorities (critical is urgent there). */
const PRIORITY_MAP = Object.freeze({
  low: "low",
  normal: "normal",
  high: "high",
  critical: "urgent",
  urgent: "urgent",
});

function oneLine(value, max = TITLE_SUMMARY_MAX) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function epochOf(value, fallback = Date.now()) {
  let v = value;
  if (typeof v === "function") v = v();
  if (v == null) return fallback;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (v instanceof Date) return Number(v.getTime()) || fallback;
  const parsed = Date.parse(String(v));
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * The human-readable half of the title: what the notification is about.
 * Falls back through summary → title → error → customType → event so every
 * event type yields a non-empty title (createEnvelope refuses empty ones).
 */
export function notifySummary(message) {
  const payload = message?.payload && typeof message.payload === "object" ? message.payload : {};
  const candidate = payload.summary ?? payload.title ?? payload.error ?? payload.customType;
  const text = oneLine(candidate);
  return text || String(message?.event ?? "notify");
}

/**
 * Pure translation of a notify message into an alert envelope.
 *   from  agent:notify
 *   to    topic:ops.alerts (opts.to / NOTIFY_LEDGER_TO override)
 *   refs  delivery:<message.id> (+ event:<published eventId>)
 *   dedupeKey  message.dedupeKey, else notify:<message.id> (never merges across ids)
 *
 * @param {{id:string,event:string,payload?:object,priority?:string,dedupKey?:string}} message
 * @param {{eventId?:string,to?:string,now?:number|string|(()=>number|string),newId?:Function}} [opts]
 */
export function buildNotifyEnvelope(message, opts = {}) {
  const event = String(message?.event ?? "").trim();
  const id = String(message?.id ?? "").trim();
  if (!id) throw new Error("notify-ledger: message.id is required");
  if (!event) throw new Error("notify-ledger: message.event is required");

  const now = epochOf(opts.now);
  const refs = [`delivery:${id}`];
  const eventId = opts.eventId == null ? "" : String(opts.eventId).trim();
  if (eventId) refs.push(`event:${eventId}`);

  const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
  let body = JSON.stringify({ event, priority: message.priority ?? "normal", payload });
  if (body.length > BODY_MAX) body = body.slice(0, BODY_MAX);

  const envelopeInput = {
    from: NOTIFY_LEDGER_FROM,
    to: opts.to ?? NOTIFY_LEDGER_TO,
    form: "alert",
    title: `[${event}] ${notifySummary(message)}`,
    body,
    refs,
    dedupeKey: message.dedupKey ? String(message.dedupKey) : `notify:${id}`,
  };
  const priority = PRIORITY_MAP[String(message.priority ?? "").trim()];
  if (priority) envelopeInput.priority = priority;

  return createEnvelope(envelopeInput, { now, ...(typeof opts.newId === "function" ? { newId: opts.newId } : {}) });
}

let _lazyStore = null;

/** Default store: the same agent_messages ledger the CLI and read API use. */
async function defaultStore(env) {
  if (_lazyStore) return _lazyStore;
  const mod = await import("./agent-message-store.js");
  const { db } = mod.openAgentMessageDb({ env });
  _lazyStore = mod.createAgentMessageStore(db);
  return _lazyStore;
}

/** Test seam: forget the memoised default store handle. */
export function resetNotifyLedgerStore() {
  _lazyStore = null;
}

async function resolveStore(deps) {
  if (deps.store) return deps.store;
  if (typeof deps.getStore === "function") return await deps.getStore();
  return defaultStore(deps.env ?? process.env);
}

/**
 * File a notification into the communication ledger. NEVER throws — a broken
 * ledger degrades to { ok:false, error } so the caller still delivers.
 *
 * @param {{id:string,event:string,payload?:object,priority?:string,dedupKey?:string}} message
 * @param {{store?:object,getStore?:Function,eventId?:string,to?:string,now?:any,env?:Record<string,string|undefined>,newId?:Function}} [deps]
 * @returns {Promise<{ok:true,messageId:string,created:boolean,occurrences:number}|{ok:false,error?:string,skipped?:string}>}
 */
export async function recordNotifyInLedger(message, deps = {}) {
  const env = deps.env ?? process.env;
  if (String(env.FACET_NOTIFY_LEDGER ?? "") === "0") {
    // Rolling back the ledger write must leave zero rows behind — the notify
    // itself is unaffected, so the caller reports a skipped (not failed) wall.
    return { ok: false, skipped: "disabled" };
  }
  try {
    const envelope = buildNotifyEnvelope(message, {
      eventId: deps.eventId,
      to: deps.to ?? env.NOTIFY_LEDGER_TO,
      now: deps.now,
      newId: deps.newId,
    });
    const store = await resolveStore(deps);
    const out = await store.insert(envelope);
    const row = out?.message ?? envelope;
    return {
      ok: true,
      messageId: row.id,
      created: Boolean(out?.created ?? true),
      occurrences: Number(row.occurrences ?? 1),
    };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}
