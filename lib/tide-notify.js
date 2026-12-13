// Tide terminal notification producer (tide-notify-on-terminal).
//
// Writes one notification per terminal task into the existing notifications
// table (source="tide", broadcast_id NULL). The inbox reads this table
// directly — writing a row is all it takes to surface in owner's notification
// lane. Zero read-face changes.
//
// 台账权威 / 通知尽力：callers invoke this AFTER the ledger transaction commits.
// A notification failure warns with taskId + error, never rolls back the ledger.

import { createNotificationStore } from "./broadcast-store.js";

const TERMINAL_VERDICTS = new Set(["done", "blocked", "cancelled"]);

/**
 * Pure: build the notification row shape for a terminal task verdict.
 * Returns null for intermediate states (offered/running/ready) — those MUST
 * not produce notifications.
 *
 * @param {{taskId:string, changeId:string|null, waveId:string, verdict:string,
 *          reason:string|null, at:string}} input
 */
export function buildTerminalNotification({ taskId, changeId, waveId, verdict, reason, at }) {
  if (!TERMINAL_VERDICTS.has(verdict)) return null;

  const ref = { kind: "tide-task", taskId, waveId, changeId, gateVerdict: verdict };
  const action = { endpoint: `/api/tide/tasks?change=${encodeURIComponent(changeId ?? "")}` };
  const atIso = at ?? new Date().toISOString();
  const reasonSuffix = reason ? ` ${reason}` : "";

  switch (verdict) {
    case "done":
      return {
        source: "tide",
        recipientKind: "human",
        ref,
        action,
        at: atIso,
        title: `Tide task done: ${taskId}`,
        body: `Gate pass on change ${changeId}.${reasonSuffix}`,
      };
    case "blocked":
      return {
        source: "tide",
        recipientKind: "human",
        ref,
        action,
        at: atIso,
        title: `Tide task blocked: ${taskId}`,
        body: `Gate verdict fail on change ${changeId}.${reasonSuffix}`,
      };
    case "cancelled":
      return {
        source: "tide",
        recipientKind: "human",
        ref,
        action,
        at: atIso,
        title: `Tide task cancelled: ${taskId}`,
        body: `Task cancelled.${reasonSuffix}`,
      };
  }
}

/**
 * Best-effort: write one notification via the existing notification store.
 * A failure logs a structured warn (with taskId + error) and returns — it
 * never throws, never blocks the caller.
 *
 * @param {import("better-sqlite3").Database} db   the cell / app database
 * @param {object} notification  the row from buildTerminalNotification
 * @param {{recipientId:string, log?:object}} opts
 */
export function notifyTerminal(db, notification, { recipientId, log = console } = {}) {
  // Best-effort means best-effort: a CLI context has no ledger db handle
  // (`getDb()` returns null outside the server), and `createNotificationStore`
  // then throws `Cannot read properties of null (reading 'prepare')` — which
  // crashed `tide cancel`. No db = nothing to write to = silent return.
  if (!db) return;
  if (!notification || !recipientId) return;
  const store = createNotificationStore({ db });
  try {
    store.deliverToRecipients({
      broadcastId: null,
      recipients: [recipientId],
      recipientKind: notification.recipientKind ?? "human",
      source: notification.source ?? "tide",
      title: notification.title,
      body: notification.body,
      ref: notification.ref,
      action: notification.action,
    });
  } catch (err) {
    const taskId = notification.ref?.taskId ?? "unknown";
    log.warn(`[tide-notify] failed for task ${taskId}: ${err?.message ?? err}`);
  }
}