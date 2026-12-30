/**
 * Conversation surface contract — pure state, no React.
 *
 * Two things every chat UI in this repo must agree on, because they are what users
 * actually judge: consecutive tool calls collapse into one trace, and an approval
 * request has exactly one terminal answer. Both are encoded here so the wrapper
 * (chat-kit today, any successor later) only renders, never re-invents the rules.
 */

export const APPROVAL_STATES = ["pending", "approved", "denied", "expired"];

export class ApprovalError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Collapse runs of two or more consecutive tool calls into one grouped trace item. */
export function groupToolCalls(parts = []) {
  const items = [];
  let run = [];
  const flush = () => {
    if (run.length === 0) return;
    if (run.length === 1) {
      items.push(run[0]);
    } else {
      items.push({
        kind: "tool-group",
        calls: run,
        collapsedByDefault: true,
        summary: `${run.length} tool calls`,
      });
    }
    run = [];
  };
  for (const part of parts) {
    if (part?.kind === "tool-call") {
      run.push(part);
      continue;
    }
    flush();
    items.push(part);
  }
  flush();
  return items;
}

/** A tool group with any failure is not "done": surface the failing call. */
export function toolGroupStatus(group) {
  if (!group?.calls?.length) return "empty";
  if (group.calls.some((call) => call.status === "error")) return "error";
  if (group.calls.some((call) => call.status === "running")) return "running";
  return "done";
}

export function createApproval({ id, title, detail = null, expiresAt = null }) {
  if (!id) throw new ApprovalError("APPROVAL_ID_REQUIRED", "approval needs an id to be answered idempotently");
  if (!title) throw new ApprovalError("APPROVAL_TITLE_REQUIRED", "approval needs a title so the user knows what they approve");
  return { id, title, detail, state: "pending", expiresAt, answeredAt: null };
}

/**
 * Apply one answer. Terminal states never change again: a second click, or an
 * answer arriving after expiry, is rejected instead of silently flipping the card.
 */
export function answerApproval(approval, answer, now = Date.now()) {
  if (!APPROVAL_STATES.includes(answer)) {
    throw new ApprovalError("APPROVAL_UNKNOWN_ANSWER", `unknown answer "${answer}"`);
  }
  if (approval.state !== "pending") {
    throw new ApprovalError(
      "APPROVAL_ALREADY_ANSWERED",
      `approval ${approval.id} is already ${approval.state}`
    );
  }
  if (approval.expiresAt && now > approval.expiresAt) {
    return { ...approval, state: "expired", answeredAt: now };
  }
  return { ...approval, state: answer, answeredAt: now };
}

export function isTerminal(approval) {
  return approval?.state === "approved" || approval?.state === "denied" || approval?.state === "expired";
}
