// Mobile chat transcript rules — the part that must not depend on which shell
// renders it. Both clients cache the transcript with a timestamp, restore it
// after a process death or a backgrounded app, and mark a prompt that never
// left the device as failed-but-retryable instead of leaving it looking sent.
//
// Storage and transport stay outside: the adapter injects them (checked by the
// offline/chat sections of the parity gate), so this module is pure data.

export const MOBILE_CHAT_SCHEMA = "mobile-chat/1";
export const MOBILE_CHAT_SCOPE = "chat";
/** How many transcript lines a device keeps. Enough to scroll one session. */
export const MOBILE_CHAT_CAP = 40;

export type ChatRole = "user" | "assistant";
export type ChatLineState = "sent" | "pending" | "failed";

export interface ChatLine {
  /** Stable per line; a retry keeps the same id so the bubble is replaced. */
  id: string;
  role: ChatRole;
  text: string;
  /** Epoch ms the line entered the transcript. */
  at: number;
  /** Only user lines carry a send state; assistant lines are always "sent". */
  state: ChatLineState;
  /** Set when the send was refused/failed: a key the UI localises. */
  failureKey?: string;
}

export interface ChatTranscript {
  schema: typeof MOBILE_CHAT_SCHEMA;
  lines: ChatLine[];
  savedAt: number;
}

/** Keep the tail, never grow past the cap, never reorder. */
export function trimTranscript(lines: ChatLine[], cap = MOBILE_CHAT_CAP): ChatLine[] {
  if (cap <= 0) return [];
  if (lines.length <= cap) return lines.slice();
  return lines.slice(lines.length - cap);
}

/** Append one line; an existing id is replaced in place (retry, echo). */
export function appendLine(lines: ChatLine[], line: ChatLine, cap = MOBILE_CHAT_CAP): ChatLine[] {
  const idx = lines.findIndex((l) => l.id === line.id);
  if (idx >= 0) {
    const next = lines.slice();
    next[idx] = line;
    return trimTranscript(next, cap);
  }
  return trimTranscript([...lines, line], cap);
}

/** A user prompt as it looks the moment it is handed to the transport. */
export function beginSend(
  lines: ChatLine[],
  input: { id: string; text: string; at: number },
  cap = MOBILE_CHAT_CAP,
): ChatLine[] {
  return appendLine(
    lines,
    { id: input.id, role: "user", text: input.text, at: input.at, state: "pending" },
    cap,
  );
}

/**
 * Close a pending send. Success marks the prompt sent and appends the reply;
 * failure keeps the prompt visible with state "failed" so the user can retry —
 * a failed prompt must never look delivered, and no assistant line is invented.
 */
export function resolveSend(
  lines: ChatLine[],
  input: { id: string; ok: boolean; replyText?: string; replyId?: string; at: number; failureKey?: string },
  cap = MOBILE_CHAT_CAP,
): ChatLine[] {
  let next = lines.map((l) =>
    l.id === input.id ? { ...l, state: input.ok ? ("sent" as const) : ("failed" as const), failureKey: input.ok ? undefined : (input.failureKey ?? "generic") } : l,
  );
  if (input.ok && input.replyText) {
    const replyId = input.replyId ?? `${input.id}:reply`;
    next = appendLine(next, {
      id: replyId,
      role: "assistant",
      text: input.replyText,
      at: input.at,
      state: "sent",
    }, cap);
  }
  return trimTranscript(next, cap);
}

/** The prompt a retry button should resend: the newest failed user line. */
export function retryTarget(lines: ChatLine[]): ChatLine | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line && line.role === "user" && line.state === "failed") return line;
  }
  return null;
}

/** Pending prompts are the ones that never reached the server. */
export function pendingLines(lines: ChatLine[]): ChatLine[] {
  return lines.filter((l) => l.state === "pending");
}

export function serializeTranscript(lines: ChatLine[], savedAt: number): string {
  return JSON.stringify({ schema: MOBILE_CHAT_SCHEMA, lines: trimTranscript(lines), savedAt });
}

/**
 * Read back a cached transcript. Anything unreadable is null — an empty array
 * would render as "you have no conversation", which is the lie this module
 * exists to prevent.
 */
export function parseTranscript(raw: string | null | undefined): { lines: ChatLine[]; savedAt: number } | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.schema !== MOBILE_CHAT_SCHEMA) return null;
  if (typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt)) return null;
  if (!Array.isArray(record.lines)) return null;
  const lines: ChatLine[] = [];
  for (const entry of record.lines) {
    const line = normalizeLine(entry);
    if (line) lines.push(line);
  }
  // A cache that kept only broken rows is not a transcript.
  if (lines.length === 0 && (record.lines as unknown[]).length > 0) return null;
  return { lines: trimTranscript(lines), savedAt: record.savedAt };
}

function normalizeLine(entry: unknown): ChatLine | null {
  if (!entry || typeof entry !== "object") return null;
  const r = entry as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id) return null;
  if (r.role !== "user" && r.role !== "assistant") return null;
  if (typeof r.text !== "string") return null;
  if (typeof r.at !== "number" || !Number.isFinite(r.at)) return null;
  const state: ChatLineState = r.state === "pending" || r.state === "failed" ? r.state : "sent";
  const line: ChatLine = { id: r.id, role: r.role, text: r.text, at: r.at, state };
  if (typeof r.failureKey === "string" && r.failureKey) line.failureKey = r.failureKey;
  return line;
}

/**
 * Restoring must not double anything: live lines win (they carry fresher send
 * state), cached lines the live list does not know are prepended in order.
 */
export function mergeTranscript(live: ChatLine[], cached: ChatLine[], cap = MOBILE_CHAT_CAP): ChatLine[] {
  const seen = new Set(live.map((l) => l.id));
  const restored = cached.filter((l) => !seen.has(l.id));
  return trimTranscript([...restored, ...live], cap);
}

/**
 * Store turns → cacheable lines. The mini-program's transcript is owned by the
 * runtime chat store (a union of user/assistant turns with block streams), so
 * the cache is derived, never authored: only what the server already confirmed
 * becomes a line. Loose shape on purpose — the kit's Turn type is not a stable
 * input contract for a cache.
 */
export function linesFromTurns(
  turns: readonly unknown[],
  now: number,
  cap = MOBILE_CHAT_CAP,
): ChatLine[] {
  const lines: ChatLine[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const line = lineFromTurn(turns[i], i, now);
    if (line) lines.push(line);
  }
  return trimTranscript(lines, cap);
}

function lineFromTurn(turn: unknown, index: number, now: number): ChatLine | null {
  if (!turn || typeof turn !== "object") return null;
  const t = turn as Record<string, unknown>;
  if (t.role !== "user" && t.role !== "assistant") return null;
  let text = "";
  if (typeof t.text === "string") text = t.text;
  else if (Array.isArray(t.blocks)) {
    const parts: string[] = [];
    for (const block of t.blocks) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (typeof b.text === "string" && b.text) parts.push(b.text);
    }
    text = parts.join("\n");
  }
  text = text.trim();
  if (!text) return null;
  const id = typeof t.id === "string" && t.id ? t.id : `t-${index}`;
  const at = typeof t.at === "number" && Number.isFinite(t.at) ? t.at : now;
  return { id, role: t.role, text, at, state: "sent" };
}

/** Banner text when a transcript came back from storage. Empty when nothing to say. */
export function restoreNote(savedAt: number | null, now: number, ageLabel: (then: number, now: number) => string): string {
  if (savedAt === null) return "";
  return ageLabel(savedAt, now);
}
