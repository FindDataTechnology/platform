// Chat mode's pure core (openspec: split-mobile-chat-and-work-modes).
//
// The phone's default surface is a single-turn call straight to the Wanxing
// OpenAI-compatible gateway with the user's own sk- key — no cell, no WS, no
// pairing. Everything decision-shaped lives here as plain functions so node
// tests can pin the contract without React Native: key validation, the honest
// degradation ladder, the mode guard, the tab redirect, and the HTTP call
// itself behind injected storage/fetch/logger. direct-llm.ts is the RN binding.
//
// Key domain rule (facet/cli's two-domain law): sk- = model billing, wgk- =
// tool face. They never impersonate each other; a wgk- is rejected BEFORE any
// request is built, and the key only ever rides the request header.

export const WANXING_BASE_DEFAULT = "https://wanxing.finddatatech.cloud";
// The gateway's default model alias — what facet key provision writes into the
// native LLM configs (FACET_KEY_MODEL || "deepseek-v4-pro").
export const CHAT_MODEL_DEFAULT = "deepseek-v4-pro";
// SecureStore slot for the model key. The value is the bare sk- key only.
export const CHAT_KEY_STORE_KEY = "yizuo.chat.sk";

export type ChatMode = "chat" | "work";
export type ChatKeyStatus = "ready" | "missing" | "wrong-domain";

// Preflight reasons (decided before touching the network) and call failures.
export type ChatModeFailReason = "no-key" | "bad-key" | "offline";
export type ChatFailureReason =
  | ChatModeFailReason
  | "unauthorized"
  | "http"
  | "empty"
  | "empty-input";

export interface ChatModeState {
  key?: string | null;
  /** false only when the caller KNOWS the device is offline. */
  online?: boolean;
}

export interface ChatKeyStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface ChatRequest {
  url: string;
  headers: Record<string, string>;
  body: {
    model: string;
    messages: { role: "user"; content: string }[];
    stream: false;
  };
}

export type ChatSendResult =
  | { ok: true; text: string; model: string }
  | { ok: false; reason: ChatFailureReason; status?: number };

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ChatClientDeps {
  keyStore: ChatKeyStore;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  model?: string;
  logger?: (line: string) => void;
  storageKey?: string;
}

export class ChatKeyError extends Error {
  readonly domain: "missing" | "tool" | "bad";

  constructor(domain: "missing" | "tool" | "bad") {
    super(`chat model key rejected (${domain})`);
    this.name = "ChatKeyError";
    this.domain = domain;
  }
}

export function normalizeKey(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

// sk- + at least 16 [A-Za-z0-9_-] chars — the shape facet's credential
// pattern pins for provider keys. wgk-/skh_ never pass.
export function isUserSkKey(key: unknown): boolean {
  return /^sk-[A-Za-z0-9_-]{16,}$/.test(normalizeKey(key));
}

export function classifyStoredKey(key: unknown): ChatKeyStatus {
  const k = normalizeKey(key);
  if (!k) return "missing";
  return isUserSkKey(k) ? "ready" : "wrong-domain";
}

// The honest degradation ladder: no key → guide configuration; a wgk-/malformed
// key → name the domain mistake; known-offline → say this mode needs the
// network (there is no built-in local model in this version).
export function chatModeFailReason(state: ChatModeState): ChatModeFailReason | null {
  const k = normalizeKey(state.key);
  if (!k) return "no-key";
  if (!isUserSkKey(k)) return "bad-key";
  if (state.online === false) return "offline";
  return null;
}

// Work mode is dispatch-capable only with BOTH a paired instance (the identity
// carrier) and a connected team control plane. Until facet-mobile-dispatch
// lands, DISPATCH_READY is false, so this guard stays closed.
export function canEnterWorkMode(paired: boolean, dispatchReady: boolean): boolean {
  return Boolean(paired && dispatchReady);
}

export type WorkEntryState = "ok" | "needs-pairing" | "needs-dispatch";

export function workEntryState(paired: boolean, dispatchReady: boolean): WorkEntryState {
  if (!paired) return "needs-pairing";
  if (!dispatchReady) return "needs-dispatch";
  return "ok";
}

// The impersonation guard as data: a chat-mode action resolves to the local
// single-turn lane, a work-mode action to control-plane dispatch — never the
// other way around.
export function modeRoute(mode: ChatMode): "local-chat" | "dispatch" {
  return mode === "work" ? "dispatch" : "local-chat";
}

// The tab shell's whole redirect policy. Chat is the DEFAULT surface: an
// unpaired launch on "/" stays put (no pairing wall). Work mode without a
// pairing goes to /pair; chat mode never hosts an instance tab; work mode
// never lands on the chat screen.
export function tabsRedirect(
  mode: ChatMode,
  paired: boolean,
  pathname: string,
): "/pair" | "/" | "/work" | null {
  const path = pathname || "/";
  if (mode === "work" && !paired) return "/pair";
  if (mode === "chat" && path !== "/") return "/";
  if (mode === "work" && path === "/") return "/work";
  return null;
}

// Diagnostic-safe key label. The full key never reaches a log line.
export function redactKey(raw: unknown): string {
  const k = normalizeKey(raw);
  if (!k) return "(none)";
  for (const prefix of ["sk-", "wgk-", "skh_"]) {
    if (k.startsWith(prefix)) return `${prefix}****`;
  }
  return "****";
}

function normalizeBase(baseUrl?: string): string {
  const base = typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") : "";
  return base || WANXING_BASE_DEFAULT;
}

// Build the one request chat mode is allowed to make: POST
// <wanxing>/v1/chat/completions, key in x-api-key (the gateway's auth header,
// same one facet verifyLlmKey uses), never in the URL or body.
export function buildChatRequest(input: {
  baseUrl?: string;
  key: string;
  model?: string;
  message: string;
}): ChatRequest {
  const key = normalizeKey(input.key);
  if (!isUserSkKey(key)) {
    throw new ChatKeyError(key.startsWith("wgk-") ? "tool" : "bad");
  }
  const model = (input.model ?? "").trim() || CHAT_MODEL_DEFAULT;
  return {
    url: `${normalizeBase(input.baseUrl)}/v1/chat/completions`,
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-api-key": key,
    },
    body: {
      model,
      messages: [{ role: "user", content: String(input.message ?? "") }],
      stream: false,
    },
  };
}

// OpenAI-compatible completion → trimmed assistant text, or null. Null is the
// honest "no reply" that callers must render as an error, never as a bubble.
export function parseChatCompletion(payload: unknown): string | null {
  const choices = (payload as { choices?: { message?: { content?: unknown } }[] } | null)?.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const content = choices[0]?.message?.content;
  if (typeof content === "string") {
    const text = content.trim();
    return text || null;
  }
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (typeof (part as { text?: unknown })?.text === "string" ? (part as { text: string }).text : ""))
      .join("")
      .trim();
    return text || null;
  }
  return null;
}

// Reason → i18n key. All strings stay in the bundles (the no-CJK gate); tests
// assert every key exists in both locales.
export function chatFailMessageKey(reason: ChatFailureReason): string {
  switch (reason) {
    case "no-key":
      return "chatmode.noKey";
    case "bad-key":
      return "chatmode.badKey";
    case "offline":
      return "chatmode.offline";
    case "unauthorized":
      return "chatmode.unauthorized";
    case "empty":
      return "chatmode.empty";
    case "empty-input":
      return "chatmode.emptyInput";
    case "http":
      return "chatmode.http";
  }
}

// The injectable client shared by the RN binding and the tests. The key is
// read from storage per call (never cached in module scope), sent only in the
// header, and every diagnostic line is redacted.
export function createChatClient(deps: ChatClientDeps) {
  const storageKey = deps.storageKey ?? CHAT_KEY_STORE_KEY;
  const fetchImpl = deps.fetchImpl;
  const log = (line: string) => deps.logger?.(line);

  async function storedKey(): Promise<string> {
    return normalizeKey(await deps.keyStore.get(storageKey));
  }

  return {
    storageKey,

    async keyStatus(): Promise<ChatKeyStatus> {
      return classifyStoredKey(await deps.keyStore.get(storageKey));
    },

    async saveKey(raw: string): Promise<string> {
      const key = normalizeKey(raw);
      // Domain check BEFORE any write: wgk- must not even be stored as sk-.
      if (!key) throw new ChatKeyError("missing");
      if (key.startsWith("wgk-")) throw new ChatKeyError("tool");
      if (!isUserSkKey(key)) throw new ChatKeyError("bad");
      await deps.keyStore.set(storageKey, key);
      log("chat: model key saved");
      return key;
    },

    async clearKey(): Promise<void> {
      await deps.keyStore.remove(storageKey);
      log("chat: model key removed");
    },

    async send(message: string, opts: { online?: boolean } = {}): Promise<ChatSendResult> {
      const text = String(message ?? "").trim();
      if (!text) return { ok: false, reason: "empty-input" };

      const key = await storedKey();
      const preflight = chatModeFailReason({ key, online: opts.online });
      if (preflight) return { ok: false, reason: preflight };

      if (!fetchImpl) return { ok: false, reason: "offline" };
      let request: ChatRequest;
      try {
        request = buildChatRequest({
          baseUrl: deps.baseUrl,
          key,
          model: deps.model,
          message: text,
        });
      } catch {
        return { ok: false, reason: "bad-key" };
      }

      log(`chat: POST ${request.url} model=${request.body.model}`);

      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await fetchImpl(request.url, {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify(request.body),
        });
      } catch {
        // Network unreachable (offline, DNS, TLS) — no built-in model, so the
        // mode is unavailable right now, and it says so.
        return { ok: false, reason: "offline" };
      }

      if (res.status === 401 || res.status === 403) return { ok: false, reason: "unauthorized" };
      if (!res.ok) return { ok: false, reason: "http", status: res.status };

      let payload: unknown;
      try {
        payload = await res.json();
      } catch {
        return { ok: false, reason: "http", status: res.status };
      }
      const content = parseChatCompletion(payload);
      if (!content) return { ok: false, reason: "empty" };
      return { ok: true, text: content, model: request.body.model };
    },
  };
}
