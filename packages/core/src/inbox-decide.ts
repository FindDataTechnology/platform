// ── Inbox decide semantics shared by web / mini program / native ─────────────
//
// The read model (inbox.ts) already lives in the kernel; the DECIDE half was
// still copied per client: web inlined the choice precedence, the mini program
// kept its own lib/inbox-choice.ts, and the native app skipped the choice
// picker altogether (it always sent recommendation ?? options[0], so a ruling
// with several options could not be steered on the phone). Failure semantics
// drifted too: the server answers a re-submitted ruling with 409 first-
// resolution-wins and a non-owner with 403, but each client printed a raw
// status/error string instead of "already decided by someone else" vs "no
// permission".
//
// This module is the one place those rules live:
//   • resolveInboxChoice — selected > server recommendation > first option > ""
//   • inboxActionBody     — the exact JSON body a lane endpoint expects
//   • classifyInboxFailure— 409 conflict / 403 forbidden / 404 gone / error
//   • inboxExecutableActions / inboxReadonly — cards with nothing a human can
//     click must say they are read-only, never render an empty button row.
//
// Pure functions only: no transport, no React, no client detection.

import type { InboxAction, InboxItem } from "./inbox";

export interface InboxChoiceSource {
  recommendation?: string | null;
  options?: { value: string; label: string }[];
}

/** Which choice value a ruling submits: user pick > server recommendation > first option. */
export function resolveInboxChoice(item: InboxChoiceSource, selected?: string | null): string {
  return selected ?? item.recommendation ?? item.options?.[0]?.value ?? "";
}

/**
 * Body for one inbox action. Only rulings that carry a choice (approve/amend)
 * get `{ choice }`; everything else posts an empty object. Keeps the three
 * clients byte-identical on the wire.
 */
export function inboxActionBody(
  item: InboxChoiceSource,
  action: Pick<InboxAction, "op">,
  selected?: string | null,
): Record<string, unknown> {
  if (action.op === "approve" || action.op === "amend") {
    return { choice: resolveInboxChoice(item, selected) };
  }
  return {};
}

export type InboxFailureKind = "conflict" | "forbidden" | "not_found" | "error";

export interface InboxFailure {
  kind: InboxFailureKind;
  /** Server-provided message when present, else `HTTP <status>`. Never empty. */
  detail: string;
}

/**
 * Classify a failed action response. `conflict` is the load-bearing one: the
 * server resolves decisions first-writer-wins (409), so "someone else already
 * ruled" is NOT a generic failure — the client should say so and refresh.
 */
export function classifyInboxFailure(status: number, data: unknown): InboxFailure {
  const body = data as { error?: unknown } | null;
  const detail = typeof body?.error === "string" && body.error ? body.error : `HTTP ${status}`;
  if (status === 409) return { kind: "conflict", detail };
  if (status === 403) return { kind: "forbidden", detail };
  if (status === 404) return { kind: "not_found", detail };
  return { kind: "error", detail };
}

/**
 * Actions a human can actually fire from a card. Re-running an evaluation is a
 * read-side helper (`evaluate`), not a ruling, so it does not make a card
 * "actionable" for the read-only decision.
 */
export function inboxExecutableActions(item: Pick<InboxItem, "actions">): InboxAction[] {
  return (item.actions ?? []).filter((a) => a.op !== "evaluate");
}

/** True when the card has no action a human can fire (render read-only + reason). */
export function inboxIsReadonly(item: Pick<InboxItem, "actions">): boolean {
  return inboxExecutableActions(item).length === 0;
}
