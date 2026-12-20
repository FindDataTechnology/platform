import { http, type HttpResponse } from "./http";

// Client wrappers for the /api/bots endpoints (social-bot-channels capability).
//
// Credential VALUES never cross this boundary: the server returns only the list
// of credential keys that are configured. Sending a blank value on edit means
// "keep the stored one".

export interface BotCredentialField {
  key: string;
  label: string;
  required?: boolean;
  secret?: boolean;
}

// Browser-safe QR capability the server advertises per type: how the bot's
// user entry resolves and which i18n key carries the per-platform steps.
// strategy: "telegram-me" | "wechat-qrcode" | "manual".
export interface BotQrCapability {
  strategy: string;
  hintKey: string;
  field?: string;
}

export interface BotType {
  type: string;
  credentialFields: BotCredentialField[];
  qr: BotQrCapability | null;
}

// Effective tool posture (add-staff-fleet-channels). The server decides it and
// says WHY: three conditions must hold (deployment ceiling, this bot's switch,
// a non-empty sender allowlist), and an operator staring at "tools are off"
// needs the reason on the row — inferring it from a turn that did nothing is
// how a deliberate tightening gets mistaken for a bug.
export type BotToolPostureReason = "on" | "ceiling_off" | "bot_switch_off" | "allowlist_empty";

export interface BotToolPosture {
  toolsOn: boolean;
  reason: BotToolPostureReason;
}

export interface Bot {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  createdAt: string;
  configuredCredentials: string[];
  webhookUrl: string;
  /** Declared thinking depth (add-agent-config-dims); null = inherit. */
  effort: string | null;
  /** Declared per-turn context budget; null = unlimited. */
  contextBudget: number | null;
  /** Identity text injected as the turn's leading block (harden-bot-reply-lane); null = neutral default. */
  persona: string | null;
  /** Per-bot tool switch; only effective when the ceiling is open AND the allowlist is non-empty. */
  allowTools: boolean;
  /** Platform-side sender ids allowed to talk to this bot; empty = no allowlist (pre-change behavior). */
  allowedSenders: string[];
  /** Server-computed effective posture + reason. */
  toolPosture: BotToolPosture;
  /**
   * Channel lifecycle, decided by the server (self-serve-channel-onboarding 4.2):
   * "online" only after a REAL inbound message, never because saving succeeded.
   * Absent on older servers → treat as unknown.
   */
  status?: "legacy" | "pending" | "online";
  activity?: {
    lastInboundAt?: string | null;
    lastOutboundAt?: string | null;
    lastError?: string | null;
  };
}

// GET /api/bots/:id/qr — exactly one of the panel states, derived in the UI:
//   resolved — url + qr (server-generated SVG) both present
//   prompt   — strategy "manual", url/qr null, no error: ask for the link
//   fallback — url/qr null with an error: show the reason + the link input
export interface BotQr {
  strategy: string;
  url: string | null;
  qr: string | null;
  hint: string;
  error?: string;
}

// Handshake failure classes returned by POST/PATCH /api/bots
// (self-serve-channel-onboarding 4.3). The page turns each into a concrete fix.
export type BotHandshakeFailure = "unreachable" | "bad-signature" | "invalid-credentials";

export interface BotApiError extends Error {
  failure?: BotHandshakeFailure;
  detail?: string;
}

async function jsonOrThrow<T>(res: HttpResponse): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let failure: BotHandshakeFailure | undefined;
    let detail: string | undefined;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
      if (j?.failure) failure = j.failure;
      if (j?.detail) {
        detail = String(j.detail);
        msg = `${msg}: ${detail}`;
      }
    } catch { /* non-JSON body */ }
    throw Object.assign(new Error(msg), { failure, detail });
  }
  return res.json() as Promise<T>;
}

const send = (url: string, method: string, body?: unknown) =>
  http(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export async function listBots(): Promise<{ bots: Bot[]; types: BotType[] }> {
  return jsonOrThrow(await http("/api/bots"));
}

/**
 * Ask the transport what it knows about this channel (binding present? transport
 * connected?). This is NOT proof that the customer pasted the right URL into
 * their IM console — only a real message proves that.
 */
export async function verifyBot(id: string): Promise<{
  ok: boolean;
  callbackUrl?: string;
  available?: boolean;
  reason?: string;
  detail?: string;
  health?: unknown;
}> {
  return jsonOrThrow(await send(`/api/bots/${encodeURIComponent(id)}/verify`, "POST", {}));
}

export async function createBot(input: {
  type: string;
  name: string;
  credentials: Record<string, string>;
  persona?: string | null;
  allowTools?: boolean;
  /** Empty array = no allowlist (every sender). Non-empty = only these senders. */
  allowedSenders?: string[];
}): Promise<Bot> {
  return jsonOrThrow(await send("/api/bots", "POST", input));
}

export async function updateBot(
  id: string,
  patch: {
    name?: string;
    credentials?: Record<string, string>;
    enabled?: boolean;
    effort?: string | null;
    contextBudget?: number | null;
    persona?: string | null;
    allowTools?: boolean;
    allowedSenders?: string[];
  },
): Promise<Bot> {
  return jsonOrThrow(await send(`/api/bots/${encodeURIComponent(id)}`, "PATCH", patch));
}

export async function deleteBot(id: string): Promise<void> {
  await jsonOrThrow(await send(`/api/bots/${encodeURIComponent(id)}`, "DELETE"));
}

// Inbound disposition summary (add-staff-fleet-channels): how many messages the
// allowlist turned away, and when the last one was. This is the difference
// between "my allowlist works" and "my bot is broken" — both otherwise look
// exactly like silence in the chat.
export interface BotDispositionSummary {
  ringSize: number;
  byFate: Record<string, number>;
  byReason: Record<string, number>;
  senderBlocked: {
    count: number;
    lastAt: number | null;
    /** Non-reversible label (the server never stores the plaintext id). */
    lastSenderHash: string | null;
  };
  lastAt: number | null;
}

export async function getBotDispositions(id: string): Promise<BotDispositionSummary> {
  const out = await jsonOrThrow<{ summary: BotDispositionSummary }>(
    await http(`/api/bots/${encodeURIComponent(id)}/dispositions`),
  );
  return out.summary;
}

// Resolve a saved bot's onboarding QR. Server-side only: credentials never
// cross, the response carries the resolved URL + the rendered SVG. Upstream
// failures arrive as a 200 fallback state (see BotQr), not an HTTP error.
export async function getBotQr(id: string): Promise<BotQr> {
  return jsonOrThrow(await http(`/api/bots/${encodeURIComponent(id)}/qr`));
}
