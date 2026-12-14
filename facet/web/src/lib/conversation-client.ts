// ── Facet conversation client — openspec: facet-market-conversation-surface ──
//
// 1.1 endpoint selection + BYOK passthrough · 1.2 stream delta fold +
// structured close · 3.1 the honest three states (unreachable / not signed in
// / no provider).
//
// Facet is the third host of the ONE conversation window: the window renders
// the same chat-kit turns and every turn runs on a session endpoint — C3
// hosted by default (`POST /api/session`, `POST /api/session/:id/turn` over
// SSE, `DELETE /api/session/:id`, facet/session-routes.js) or a configured C2
// local gateway speaking the same protocol. No execution lives here (design
// D2): the server runs the kernel session; this client only starts, streams,
// stops, and says what actually went wrong.
//
// Everything below is PURE — no React, no `window`, no `import.meta.env`, no
// fetch until a caller injects one. The shell resolves its own build/runtime
// config and passes plain values in, which is what keeps the four decisions
// this file owns testable under `node --test` on a machine that cannot afford
// a Vite build (see scripts/test-facet-conversation-client.mjs).
//
// A BYOK provider rides request bodies only. It is never persisted, never
// copied into a snapshot, never interpolated into an error string — the console
// in a facet page is a public surface.

import {
  forkedSnapshot,
  type ForkReplay,
  type ForkResponse,
  parseForkResponse,
  withReplacement,
  withVersion,
  type ForkVersion,
} from "./fork-replay.ts";

// ── the conversation snapshot (a structural subset of chat-kit's Turn) ──────

/** Blocks this client produces. Every member is a valid chat-kit `Block`;
 *  `ConversationTranscript` hands the turns straight to the shared
 *  `AssistantTurn`/`UserTurn`, so the shape is checked by TypeScript there. */
export type ConversationBlock =
  | { kind: "text"; text: string }
  | { kind: "error"; message: string };

export type ConversationTurn =
  | {
      id: string;
      role: "user";
      text: string;
      /** The id the SERVER recorded for this turn (from the done frame). The
       *  optimistic `id` is ours; only this one can be a fork cut. */
      serverTurnId?: string | null;
    }
  | {
      id: string;
      role: "assistant";
      blocks: ConversationBlock[];
      streaming: boolean;
      interrupted?: boolean;
      usage?: { inputTokens: number; outputTokens: number };
    };

/** `idle` = nothing attempted; `starting` = POST /api/session in flight;
 *  `ready` = session open, no turn yet; `streaming` = a turn is on the wire;
 *  `done` = the turn closed (done event, or a user cancel); `error` = an
 *  honest failure the UI must render instead of a conversation. */
export type ConversationPhase = "idle" | "starting" | "ready" | "streaming" | "done" | "error";

export interface ConversationFailure {
  kind: FailureKind;
  /** The machine code from the endpoint (or one this client minted). */
  code: string;
  /** The endpoint's own words. Never contains the BYOK key. */
  detail: string;
  /** What the UI may offer next, in display order. */
  nextSteps: NextStep[];
  /** Where a login step should send the visitor (only for auth/no-provider). */
  loginUrl?: string;
  /** Provider fields the request was missing (invalid-provider only). */
  missing?: string[];
  /** HTTP status when the failure came from a response. */
  status?: number;
}

export interface ConversationSnapshot {
  phase: ConversationPhase;
  sessionId: string | null;
  turns: ConversationTurn[];
  /** Reasoning deltas, kept out of the answer's blocks on purpose: they are
   *  transient working notes, not something the assistant said. The window
   *  shows the kit's own streaming indicator instead of a second panel. */
  reasoning: string;
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  failure: ConversationFailure | null;
  /** Set once a turn-level fork replaced this session (conversation-editor-
   *  replay 4.2): the prefix, the edited turn's wording and the two replies a
   *  version switch compares. Null on an ordinary conversation. */
  replay: ForkReplay | null;
}

export function idleConversationSnapshot(): ConversationSnapshot {
  return {
    phase: "idle",
    sessionId: null,
    turns: [],
    reasoning: "",
    stopReason: null,
    usage: null,
    failure: null,
    replay: null,
  };
}

// ── failure vocabulary + the honest three states ────────────────────────────

export type FailureKind =
  | "unreachable"
  | "unauthenticated"
  | "no-provider"
  | "invalid-provider"
  | "provider-auth"
  | "limit"
  | "busy"
  | "session-gone"
  | "stream-closed"
  | "turn-failed"
  | "endpoint-config"
  | "endpoint-error";

export type NextStep = "retry" | "login" | "configure-provider" | "new-session" | "fix-endpoint" | "open-platform";

const NEXT_STEPS: Record<FailureKind, NextStep[]> = {
  unreachable: ["retry"],
  unauthenticated: ["login"],
  // Spec scenario「未配置 provider 给下一步」: the two ways out, in order —
  // bring your own provider, or sign in to the platform (token lane, C3 2.2).
  "no-provider": ["configure-provider", "login"],
  "invalid-provider": ["configure-provider"],
  "provider-auth": ["configure-provider"],
  limit: ["retry"],
  busy: ["retry"],
  "session-gone": ["new-session"],
  "stream-closed": ["retry"],
  "turn-failed": ["retry"],
  "endpoint-config": ["fix-endpoint"],
  "endpoint-error": ["retry"],
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const asText = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const asCode = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null;

export interface ClassifyInput {
  /** HTTP status; omit for a transport-level (fetch rejected) failure. */
  status?: number | null;
  /** Parsed JSON body, when there was one. */
  body?: unknown;
  /** The thrown value for a transport failure (a TypeError from fetch, mostly). */
  networkError?: unknown;
  /** A code known by the caller even when the body did not carry one. */
  code?: string | null;
}

/** HTTP/transport failure → the honest state the window renders.
 *
 *  The three states the change names (端点不可达 / 未登录 / 无 provider) are
 *  `unreachable`, `unauthenticated`, `no-provider`; the rest exist because
 *  inventing a friendlier state for a 409/404 would be the fake-green this
 *  change forbids. */
export function classifyFailure(input: ClassifyInput = {}): ConversationFailure {
  const status = typeof input.status === "number" ? input.status : null;
  const body = isRecord(input.body) ? input.body : null;
  const code = asCode(body?.code) ?? asCode(input.code);
  const detail = asText(body?.error) ?? asText(body?.message) ?? "";
  const loginUrl = asText(body?.loginUrl) ?? "/auth/login";

  const make = (kind: FailureKind, mintedCode: string): ConversationFailure => ({
    kind,
    code: code ?? mintedCode,
    detail,
    nextSteps: NEXT_STEPS[kind],
    ...(kind === "unauthenticated" || kind === "no-provider" ? { loginUrl } : {}),
    ...(status !== null ? { status } : {}),
  });

  // No status = the request never got an answer: the endpoint is unreachable
  // (DNS, refused, aborted, or the browser blocked it). Never a fake turn.
  if (status === null) return make("unreachable", "ENDPOINT_UNREACHABLE");

  if (status === 401 || status === 403) return make("unauthenticated", "UNAUTHENTICATED");
  if (code === "NO_PROVIDER") return make("no-provider", "NO_PROVIDER");
  if (code === "INCOMPLETE_PROVIDER" || code === "INVALID_PROVIDER" || code === "UNKNOWN_PROVIDER_API" || code === "TOOL_KEY_AS_MODEL_KEY") {
    return make("invalid-provider", "INVALID_PROVIDER");
  }
  if (status === 429 || code === "SESSION_LIMIT_EXCEEDED") return make("limit", "SESSION_LIMIT_EXCEEDED");
  if (status === 409 || code === "TURN_BUSY") return make("busy", "TURN_BUSY");
  // A fork the endpoint or its harness refuses (dsh: no history injection), or
  // a turn id the session never recorded. Checked BEFORE the generic 404: a
  // missing TURN is not a missing SESSION, and "会话已经结束" would send the
  // visitor to start a new conversation over a fixable cut point. There is no
  // friendlier state to invent — the detail line carries the adapter's reason.
  if (code === "FORK_ADAPTER_UNSUPPORTED" || code === "FORK_UNSUPPORTED" || code === "INVALID_FORK" || code === "TURN_NOT_FOUND") {
    return make("endpoint-error", code);
  }
  if (status === 404 || code === "NO_SESSION") return make("session-gone", "NO_SESSION");
  // 5xx and 502/504 from a proxy: the endpoint exists in config but is not
  // serving — the same honest answer as a refused connection.
  if (status >= 500) return make("unreachable", "ENDPOINT_ERROR");
  return make("endpoint-error", "ENDPOINT_ERROR");
}

/** Downstream (kernel/harness) failure inside a streamed turn.
 *
 *  A provider's 401 must NOT read as "sign in to the platform": that would
 *  send the visitor to the wrong fix. Provider credential failures point at
 *  「填自己的」; everything else is a plain turn failure with the runtime's
 *  own words. */
export function classifyStreamError(input: { code?: unknown; message?: unknown } = {}): ConversationFailure {
  const code = asCode(input.code) ?? "TURN_FAILED";
  const detail = asText(input.message) ?? "";
  const make = (kind: FailureKind): ConversationFailure => ({
    kind,
    code,
    detail,
    nextSteps: NEXT_STEPS[kind],
  });
  if (code === "NO_PROVIDER") return make("no-provider");
  if (code === "INCOMPLETE_PROVIDER" || code === "UNKNOWN_PROVIDER_API") return make("invalid-provider");
  if (code === "401" || code === "403" || /\b(401|403)\b|unauthori[sz]ed|invalid[ _-]?api[ _-]?key/i.test(detail)) {
    return make("provider-auth");
  }
  return make("turn-failed");
}

// ── endpoint selection ──────────────────────────────────────────────────────

export interface ConversationEndpoint {
  kind: "hosted" | "gateway";
  /** The SESSION COLLECTION url, no trailing slash:
   *  `https://facet.example/api/session` or `/api/session`. */
  url: string;
}

export interface ConversationEndpointConfig {
  /** `VITE_FACET_CONVERSATION_GATEWAY` — the C2 local gateway, either a bare
   *  origin (`http://127.0.0.1:4600`) or a full collection URL. */
  gateway?: string | null;
  /** The page origin; omit for a same-origin relative URL (the hosted lane is
   *  served by the same express app that mounts the session routes). */
  origin?: string | null;
  /** Default collection path when the gateway names only an origin. */
  hostedPath?: string;
}

export const HOSTED_SESSION_PATH = "/api/session";

export type EndpointResolution =
  | { ok: true; endpoint: ConversationEndpoint }
  | { ok: false; failure: ConversationFailure };

const stripTrailingSlashes = (s: string) => s.replace(/\/+$/, "");

/** Config → the collection URL a turn will target.
 *
 *  A configured-but-invalid gateway REFUSES; it never falls back to the
 *  hosted endpoint. Falling back would send the visitor's BYOK key to a host
 *  they did not choose — the one failure mode that must be impossible. */
export function resolveConversationEndpoint(cfg: ConversationEndpointConfig = {}): EndpointResolution {
  const raw = asText(cfg.gateway);
  const path = asText(cfg.hostedPath) ?? HOSTED_SESSION_PATH;

  if (raw) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return {
        ok: false,
        failure: {
          kind: "endpoint-config",
          code: "INVALID_GATEWAY",
          detail: `the configured local gateway is not an absolute URL: ${raw}`,
          nextSteps: NEXT_STEPS["endpoint-config"],
        },
      };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return invalidGateway(raw, "it must be http(s)");
    }
    if (parsed.username || parsed.password) {
      return invalidGateway(raw, "credentials in the URL are refused");
    }
    parsed.hash = "";
    parsed.search = "";
    if (!parsed.pathname || parsed.pathname === "/") parsed.pathname = path;
    return { ok: true, endpoint: { kind: "gateway", url: stripTrailingSlashes(parsed.toString()) } };
  }

  const origin = asText(cfg.origin);
  const host = origin ? stripTrailingSlashes(origin) : "";
  return { ok: true, endpoint: { kind: "hosted", url: `${host}${stripTrailingSlashes(path)}` } };
}

function invalidGateway(raw: string, why: string): EndpointResolution {
  return {
    ok: false,
    failure: {
      kind: "endpoint-config",
      code: "INVALID_GATEWAY",
      detail: `the configured local gateway is unusable (${why}): ${raw}`,
      nextSteps: NEXT_STEPS["endpoint-config"],
    },
  };
}

/** `POST …/:id/turn` — the SSE lane. */
export function sessionTurnUrl(endpoint: ConversationEndpoint, sessionId: string): string {
  return `${endpoint.url}/${encodeURIComponent(sessionId)}/turn`;
}

/** `DELETE …/:id` — stop, and with it every reference to the provider. */
export function sessionStopUrl(endpoint: ConversationEndpoint, sessionId: string): string {
  return `${endpoint.url}/${encodeURIComponent(sessionId)}`;
}

/** `POST …/:id/fork` — the turn-level fork (conversation-editor-replay 4.1).
 *  The session the fork cuts from lives in the URL; the turn rides the body. */
export function sessionForkUrl(endpoint: ConversationEndpoint, sessionId: string): string {
  return `${endpoint.url}/${encodeURIComponent(sessionId)}/fork`;
}

// ── BYOK provider passthrough (mirrors facet/session-routes.js) ─────────────

export const PROVIDER_API_IDS = ["anthropic", "openai", "deepseek"] as const;
export type ProviderApi = (typeof PROVIDER_API_IDS)[number];

export interface ByokProvider {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Optional wire; omitted = the endpoint's default (anthropic). */
  api?: ProviderApi;
}

export type ProviderResult =
  | { ok: true; provider: ByokProvider }
  | { ok: false; failure: ConversationFailure };

/** Validate and project a provider for the request body.
 *
 *  Same rules as the endpoint's `normalizeProvider` — failing here with the
 *  same codes means the window can explain an incomplete provider without
 *  spending a request. Only `{baseUrl, apiKey, model, api}` survive: unknown
 *  keys are dropped, not forwarded. NO message ever carries the key. */
export function normalizeByokProvider(raw: unknown): ProviderResult {
  const noProvider = (missing: string[]): ProviderResult => ({
    ok: false,
    failure: {
      kind: "no-provider",
      code: "NO_PROVIDER",
      detail: "no model provider configured",
      nextSteps: NEXT_STEPS["no-provider"],
      loginUrl: "/auth/login",
      ...(missing.length ? { missing } : {}),
    },
  });

  if (raw === undefined || raw === null) return noProvider(["baseUrl", "apiKey", "model"]);
  if (!isRecord(raw)) return invalidProvider("provider must be an object { baseUrl, apiKey, model }");

  const missing: string[] = [];
  const provider: Partial<ByokProvider> = {};
  for (const field of ["baseUrl", "apiKey", "model"] as const) {
    const value = asText(raw[field]);
    if (!value) missing.push(field);
    else provider[field] = value;
  }
  if (missing.length) {
    return invalidProvider(`provider is incomplete (missing ${missing.join(", ")})`, missing);
  }
  const apiKey = provider.apiKey as string;
  if (apiKey.startsWith("wgk-")) {
    return invalidProvider(
      "a wgk- caller key is the tool-surface credential, not a model credential — supply the model provider key (sk-…)",
      undefined,
      "TOOL_KEY_AS_MODEL_KEY",
    );
  }
  let url: URL;
  try {
    url = new URL(provider.baseUrl as string);
  } catch {
    return invalidProvider("provider.baseUrl must be an absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return invalidProvider("provider.baseUrl must be http(s)");
  const api = raw.api;
  if (api !== undefined) {
    if (typeof api !== "string" || !(PROVIDER_API_IDS as readonly string[]).includes(api)) {
      return invalidProvider(`unknown provider api '${String(api)}' (known: ${PROVIDER_API_IDS.join(", ")})`, undefined, "UNKNOWN_PROVIDER_API");
    }
    provider.api = api as ProviderApi;
  }
  return { ok: true, provider: provider as ByokProvider };
}

function invalidProvider(detail: string, missing?: string[], code = "INVALID_PROVIDER"): ProviderResult {
  return {
    ok: false,
    failure: {
      kind: "invalid-provider",
      code,
      detail,
      nextSteps: NEXT_STEPS["invalid-provider"],
      ...(missing ? { missing } : {}),
    },
  };
}

/** The start body, with nothing the endpoint does not read. */
export function startRequestBody(opts: { provider?: ByokProvider | null; harness?: string | null } = {}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (opts.provider) {
    const p: Record<string, unknown> = {
      baseUrl: opts.provider.baseUrl,
      apiKey: opts.provider.apiKey,
      model: opts.provider.model,
    };
    if (opts.provider.api) p.api = opts.provider.api;
    body.provider = p;
  }
  const harness = asText(opts.harness);
  if (harness) body.harness = harness;
  return body;
}

// ── SSE parsing (one spec-correct parser for the one stream shape) ───────────

export interface SseEvent {
  /** Event name; `message` when the frame carried no `event:` line. */
  event: string;
  /** `data:` lines joined with `\n` (never JSON-decoded here). */
  data: string;
}

export interface SseParser {
  /** Feed one decoded chunk; returns every frame it completed. */
  push(chunk: string): SseEvent[];
  /** End of stream. A frame without its terminating blank line is DISCARDED
   *  (SSE spec: incomplete events at EOF are not dispatched). */
  flush(): SseEvent[];
}

/** Incremental `text/event-stream` frame parser: CRLF tolerated, comments
 *  ignored, multi-line `data:` joined, one leading space stripped per line. */
export function createSseParser(): SseParser {
  let buffer = "";

  const takeFrames = (final: boolean): SseEvent[] => {
    const out: SseEvent[] = [];
    // Block separator is a blank line. Normalise newlines first so CRLF from
    // a proxy splits identically.
    buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    let idx = buffer.indexOf("\n\n");
    while (idx !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const frame = parseFrame(block);
      if (frame) out.push(frame);
      idx = buffer.indexOf("\n\n");
    }
    if (final) {
      // Anything left never saw its blank line: per spec it is dropped.
      buffer = "";
    }
    return out;
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      return takeFrames(false);
    },
    flush() {
      return takeFrames(true);
    },
  };
}

function parseFrame(block: string): SseEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value || "message";
    else if (field === "data") data.push(value);
    // `id:` / `retry:` are ignored: this client never resumes a stream.
  }
  if (!data.length) return null;
  return { event, data: data.join("\n") };
}

// ── the fold: SSE frames → the snapshot the window renders ─────────────────

export interface ConversationFold {
  getSnapshot(): ConversationSnapshot;
  subscribe(listener: () => void): () => void;
  beginSession(sessionId: string): void;
  /** Replace the live session with a forked one: prefix turns in, replay
   *  record set, composer left empty (the host prefills it from the record). */
  beginFork(fork: ForkResponse): void;
  /** Switch which reply of the re-asked round is shown. A no-op until the
   *  re-run landed (there is nothing to compare before that). */
  showVersion(version: ForkVersion): void;
  /** Append the optimistic user turn and open its assistant turn
   *  (the kit then shows its own "Thinking…" until the first delta). */
  pushUserTurn(text: string): string | null;
  applyEvent(event: SseEvent): void;
  /** The response body ended. If no terminal frame arrived, that is a
   *  `stream-closed` failure — never a silently "finished" answer. */
  finishTransport(): void;
  /** An HTTP/transport failure found before any stream existed. */
  fail(failure: ConversationFailure): void;
  /** The visitor pressed stop: close the open turn as interrupted, not as
   *  an answer and not as a failure. */
  cancel(): void;
  reset(): void;
}

export interface FoldOptions {
  /** Deterministic ids make the tests readable; the UI omits it. */
  idFactory?: () => string;
}

let foldSeq = 0;
const defaultIdFactory = () => `ft${++foldSeq}-${Date.now().toString(36)}`;

export function createConversationFold(opts: FoldOptions = {}): ConversationFold {
  const idFactory = opts.idFactory ?? defaultIdFactory;
  let snapshot = idleConversationSnapshot();
  const listeners = new Set<() => void>();
  const commit = (next: Partial<ConversationSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const openAssistant = (): ConversationTurn & { role: "assistant" } => {
    const last = snapshot.turns[snapshot.turns.length - 1];
    if (last && last.role === "assistant" && last.streaming) return last;
    const turn = { id: idFactory(), role: "assistant" as const, blocks: [], streaming: true };
    commit({ turns: [...snapshot.turns, turn] });
    return turn;
  };

  /** Replace the open assistant turn immutably — the memoized kit component
   *  re-renders on identity change and would not see an in-place mutation. */
  const updateAssistant = (fn: (turn: ConversationTurn & { role: "assistant" }) => ConversationTurn & { role: "assistant" }) => {
    const current = openAssistant();
    const next = fn(current);
    commit({ turns: snapshot.turns.map((t) => (t.id === current.id ? next : t)) });
    return next;
  };

  const appendText = (text: string) => {
    if (!text) return;
    updateAssistant((turn) => {
      const blocks = [...turn.blocks];
      const last = blocks[blocks.length - 1];
      if (last && last.kind === "text") blocks[blocks.length - 1] = { kind: "text", text: last.text + text };
      else blocks.push({ kind: "text", text });
      return { ...turn, blocks };
    });
  };

  const textOf = (turn: ConversationTurn | undefined): string => {
    if (!turn || turn.role !== "assistant") return "";
    return turn.blocks
      .filter((b): b is Extract<ConversationBlock, { kind: "text" }> => b.kind === "text")
      .map((b) => b.text)
      .join("");
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    beginSession(sessionId) {
      commit({ sessionId, phase: "ready", failure: null });
    },
    beginFork(fork) {
      // One commit: a snapshot that showed the old turns under the new session
      // id would render the source conversation as if it were the fork.
      commit(forkedSnapshot(snapshot, fork));
    },
    showVersion(version) {
      commit(withVersion(snapshot, version));
    },
    pushUserTurn(text) {
      const trimmed = typeof text === "string" ? text.trim() : "";
      if (!trimmed) return null;
      const id = idFactory();
      commit({
        turns: [...snapshot.turns, { id, role: "user", text: trimmed }],
        phase: "streaming",
        failure: null,
        stopReason: null,
        usage: null,
      });
      openAssistant();
      return id;
    },
    applyEvent(event) {
      // Terminal frames close this stream. Anything after them — a late
      // delta, a duplicate done — must not resurrect a finished turn.
      if (snapshot.phase === "done" || snapshot.phase === "error") return;
      if (event.event === "delta") {
        let data: unknown;
        try {
          data = JSON.parse(event.data);
        } catch {
          return; // a stray non-JSON frame is dropped, never rendered
        }
        if (!isRecord(data) || typeof data.text !== "string") return;
        if (data.reasoning === true) {
          commit({ reasoning: snapshot.reasoning + data.text });
          return;
        }
        appendText(data.text);
        return;
      }

      if (event.event === "done") {
        let data: unknown;
        try {
          data = JSON.parse(event.data);
        } catch {
          data = null;
        }
        const payload = isRecord(data) ? data : {};
        const authoritative = typeof payload.text === "string" ? payload.text : "";
        const turn = openAssistant();
        const streamed = textOf(turn);
        // The done payload's text is the final answer when it is the stream
        // we already saw (or we saw nothing). A shorter/divergent payload
        // must not double the answer.
        const finalText =
          authoritative && (!streamed || authoritative.startsWith(streamed.trimEnd())) ? authoritative : streamed;
        const usage = readUsage(payload.usage);
        const serverTurnId = typeof payload.turnId === "string" && payload.turnId ? payload.turnId : null;
        // The closing round's user turn is the last one before the reply; the
        // done frame names its server id, which a later fork cut needs.
        const lastUserIndex = serverTurnId
          ? snapshot.turns.map((t) => t.role).lastIndexOf("user")
          : -1;
        const closed = {
          phase: "done" as const,
          stopReason: typeof payload.stopReason === "string" ? payload.stopReason : null,
          usage,
          turns: snapshot.turns.map((t, index) =>
            t.id === turn.id && t.role === "assistant"
              ? { ...t, streaming: false, blocks: replaceText(t.blocks, finalText), ...(usage ? { usage } : {}) }
              : index === lastUserIndex && t.role === "user"
                ? { ...t, serverTurnId }
                : t,
          ),
        };
        // In a forked conversation the FIRST reply to close is the version the
        // switch compares against the original (conversation-editor-replay
        // 4.2). Later turns are ordinary conversation and never re-bind it.
        const next = { ...snapshot, ...closed };
        commit(next.replay ? withReplacement(next, turn.id) : closed);
        return;
      }

      if (event.event === "error") {
        let data: unknown;
        try {
          data = JSON.parse(event.data);
        } catch {
          data = null;
        }
        const payload = isRecord(data) ? data : {};
        const failure = classifyStreamError({ code: payload.code, message: payload.message ?? payload.error });
        const turn = openAssistant();
        commit({
          phase: "error",
          failure,
          turns: snapshot.turns.map((t) =>
            t.id === turn.id && t.role === "assistant"
              ? {
                  ...t,
                  streaming: false,
                  interrupted: true,
                  blocks: [...t.blocks, { kind: "error" as const, message: failure.detail || failure.code }],
                }
              : t,
          ),
        });
      }
      // Unknown event names (keep-alives, future frames) are ignored: a
      // renderer that guessed at them would be rendering content nobody sent.
    },
    finishTransport() {
      if (snapshot.phase === "done" || snapshot.phase === "error") return;
      // One commit, not close-then-fail: a half-rendered "finished" turn is
      // exactly the fake green this change forbids.
      commit({
        phase: "error",
        failure: {
          kind: "stream-closed",
          code: "STREAM_CLOSED",
          detail: "the stream ended before a done or error frame",
          nextSteps: NEXT_STEPS["stream-closed"],
        },
        turns: dropEmptyTail(
          snapshot.turns.map((t) => (t.role === "assistant" && t.streaming ? { ...t, streaming: false, interrupted: true } : t)),
        ),
      });
    },
    fail(failure) {
      commit({
        phase: "error",
        failure,
        turns: dropEmptyTail(
          snapshot.turns.map((t) => (t.role === "assistant" && t.streaming ? { ...t, streaming: false, interrupted: true } : t)),
        ),
      });
    },
    cancel() {
      commit({
        phase: "done",
        turns: dropEmptyTail(
          snapshot.turns.map((t) => (t.role === "assistant" && t.streaming ? { ...t, streaming: false, interrupted: true } : t)),
        ),
      });
    },
    reset() {
      commit(idleConversationSnapshot());
    },
  };
}

function replaceText(blocks: ConversationBlock[], text: string): ConversationBlock[] {
  const kept = blocks.filter((b) => b.kind !== "text");
  if (!text) return kept;
  return [...kept, { kind: "text", text }];
}

/** A failure must not leave an empty assistant bubble — an assistant turn
 *  with no content is a fake turn no matter how it got there. */
function dropEmptyTail(turns: ConversationTurn[]): ConversationTurn[] {
  const last = turns[turns.length - 1];
  if (last && last.role === "assistant" && last.blocks.length === 0) return turns.slice(0, -1);
  return turns;
}

function readUsage(raw: unknown): { inputTokens: number; outputTokens: number } | null {
  if (!isRecord(raw)) return null;
  const input = raw.inputTokens ?? raw.input_tokens;
  const output = raw.outputTokens ?? raw.output_tokens;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (typeof input !== "number" && typeof output !== "number") return null;
  return { inputTokens: n(input), outputTokens: n(output) };
}

// ── the request client (start · turn · stop) ───────────────────────────────

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface StartSuccess {
  ok: true;
  sessionId: string;
  /** Secret-free projection the endpoint returned (`{kind, api, model}`). */
  provider: unknown;
  capabilities: unknown;
}

export type StartResult = StartSuccess | { ok: false; failure: ConversationFailure };
export type TurnResult = { ok: true } | { ok: false; failure: ConversationFailure };

/** A successful fork: the live session is now the fork, and `prefill` is the
 *  edited turn's wording the composer should show (never auto-sent). */
export interface ForkSuccess {
  ok: true;
  sessionId: string;
  prefill: string;
  turns: ConversationTurn[];
  original: { turnId: string; text: string } | null;
}
export type ForkResult = ForkSuccess | { ok: false; failure: ConversationFailure };

export interface ConversationClient {
  getSnapshot(): ConversationSnapshot;
  subscribe(listener: () => void): () => void;
  /** `POST /api/session`. No provider → the endpoint's structured NO_PROVIDER
   *  answer, which this client maps to the honest state (it NEVER substitutes
   *  a platform credential). */
  start(opts?: { provider?: unknown; harness?: string | null; signal?: AbortSignal }): Promise<StartResult>;
  /** `POST /api/session/:id/fork` — cut the conversation at a turn. On
   *  success the fold's session IS the fork (prefix already loaded); the
   *  source session is not touched. */
  fork(fromTurnId: string): Promise<ForkResult>;
  /** Show the original or the re-run reply of the forked round. */
  showVersion(version: ForkVersion): void;
  /** `POST /api/session/:id/turn` — reads SSE into the fold. */
  sendTurn(text: string, opts?: { signal?: AbortSignal }): Promise<TurnResult>;
  /** `DELETE /api/session/:id`. 404 = already gone, which is success. */
  stop(): Promise<{ ok: boolean; failure?: ConversationFailure }>;
  /** Abort the in-flight turn and close the turn as a visitor stop. */
  cancelTurn(): void;
  reset(): void;
}

export interface ConversationClientOptions {
  endpoint: ConversationEndpoint;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  fold?: ConversationFold;
  idFactory?: () => string;
}

export function createConversationClient(opts: ConversationClientOptions): ConversationClient {
  const endpoint = opts.endpoint;
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const fold = opts.fold ?? createConversationFold({ idFactory: opts.idFactory });
  let activeController: AbortController | null = null;

  const fail = (failure: ConversationFailure) => {
    fold.fail(failure);
    return { ok: false as const, failure };
  };

  return {
    getSnapshot: fold.getSnapshot,
    subscribe: fold.subscribe,
    async start({ provider, harness = null, signal } = {}) {
      let body: Record<string, unknown>;
      if (provider === undefined || provider === null) {
        // No provider = the endpoint's own NO_PROVIDER refusal. We do not
        // send `{}` and pretend a session might start anyway.
        body = startRequestBody({ harness });
      } else {
        const normalized = normalizeByokProvider(provider);
        if (!normalized.ok) return fail(normalized.failure);
        body = startRequestBody({ provider: normalized.provider, harness });
      }

      let res: Response;
      try {
        res = await fetchImpl(endpoint.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        return fail(classifyFailure({ networkError: err }));
      }

      if (!res.ok) return fail(classifyFailure({ status: res.status, body: await readJson(res) }));

      const json = await readJson(res);
      const sessionId = isRecord(json) ? asText(json.id) : null;
      if (!sessionId) {
        return fail({
          kind: "endpoint-error",
          code: "NO_SESSION_ID",
          detail: "the endpoint accepted the start but returned no session id",
          nextSteps: NEXT_STEPS["endpoint-error"],
          status: res.status,
        });
      }
      fold.beginSession(sessionId);
      return { ok: true, sessionId, provider: isRecord(json) ? json.provider ?? null : null, capabilities: isRecord(json) ? json.capabilities ?? null : null };
    },

    async sendTurn(text, { signal } = {}) {
      const sessionId = fold.getSnapshot().sessionId;
      const trimmed = typeof text === "string" ? text.trim() : "";
      if (!trimmed) {
        return fail({
          kind: "endpoint-error",
          code: "EMPTY_TURN",
          detail: "a turn needs non-empty text",
          nextSteps: [],
        });
      }
      if (!sessionId) {
        return fail({
          kind: "session-gone",
          code: "NO_SESSION",
          detail: "no open session",
          nextSteps: NEXT_STEPS["session-gone"],
        });
      }

      const controller = signal ? null : new AbortController();
      if (controller) activeController = controller;
      const composedSignal = signal ?? controller?.signal;

      // The visitor's own words go up first — that is their turn, not a
      // fabricated one — and the assistant turn stays empty until real
      // content arrives (fail() drops an empty tail rather than leaving a
      // blank bubble behind).
      fold.pushUserTurn(trimmed);

      let res: Response;
      try {
        res = await fetchImpl(sessionTurnUrl(endpoint, sessionId), {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({ text: trimmed }),
          ...(composedSignal ? { signal: composedSignal } : {}),
        });
      } catch (err) {
        activeController = null;
        if (isAbort(err)) {
          fold.cancel();
          return { ok: true };
        }
        return fail(classifyFailure({ networkError: err }));
      }

      if (!res.ok) {
        activeController = null;
        return fail(classifyFailure({ status: res.status, body: await readJson(res) }));
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("text/event-stream")) {
        activeController = null;
        return fail(
          classifyFailure({ status: 200, code: "NON_SSE_RESPONSE", body: await readJson(res) }),
        );
      }

      try {
        await readSse(res, (event) => fold.applyEvent(event), composedSignal);
        activeController = null;
        fold.finishTransport();
      } catch (err) {
        activeController = null;
        if (isAbort(err)) {
          fold.cancel();
          return { ok: true };
        }
        return fail(classifyFailure({ networkError: err }));
      }
      const snapshot = fold.getSnapshot();
      return snapshot.phase === "error" && snapshot.failure ? { ok: false, failure: snapshot.failure } : { ok: true };
    },

    async fork(fromTurnId) {
      const sessionId = fold.getSnapshot().sessionId;
      if (!sessionId) {
        return fail({
          kind: "session-gone",
          code: "NO_SESSION",
          detail: "there is no live session to fork",
          nextSteps: NEXT_STEPS["session-gone"],
        });
      }
      const turnId = typeof fromTurnId === "string" ? fromTurnId.trim() : "";
      if (!turnId) {
        return fail({
          kind: "endpoint-error",
          code: "INVALID_FORK",
          detail: "fromTurnId is required",
          nextSteps: NEXT_STEPS["endpoint-error"],
        });
      }

      let res: Response;
      try {
        res = await fetchImpl(sessionForkUrl(endpoint, sessionId), {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ fromTurnId: turnId }),
        });
      } catch (err) {
        return fail(classifyFailure({ networkError: err }));
      }
      if (!res.ok) return fail(classifyFailure({ status: res.status, body: await readJson(res) }));

      const parsed = parseForkResponse(await readJson(res));
      if (!parsed.ok) {
        // An unreadable fork body is refused outright: rendering a session
        // without its lineage would present a fork as an original.
        return fail({
          kind: "endpoint-error",
          code: "FORK_MALFORMED",
          detail: parsed.reason,
          nextSteps: NEXT_STEPS["endpoint-error"],
          status: res.status,
        });
      }
      fold.beginFork(parsed.fork);
      return {
        ok: true,
        sessionId: parsed.fork.id,
        prefill: parsed.fork.forkedTurn?.text ?? "",
        turns: parsed.fork.turns,
        original: parsed.fork.original,
      };
    },

    showVersion(version) {
      fold.showVersion(version);
    },

    async stop() {
      const sessionId = fold.getSnapshot().sessionId;
      if (!sessionId) return { ok: true };
      try {
        const res = await fetchImpl(sessionStopUrl(endpoint, sessionId), { method: "DELETE" });
        if (res.ok || res.status === 404) return { ok: true };
        return { ok: false, failure: classifyFailure({ status: res.status, body: await readJson(res) }) };
      } catch (err) {
        // Stopping is best-effort by design: the endpoint's idle timeout also
        // ends the session and drops the provider. The UI can still say the
        // session is closed locally.
        return { ok: false, failure: classifyFailure({ networkError: err }) };
      }
    },

    cancelTurn() {
      activeController?.abort();
      activeController = null;
    },
    reset: fold.reset,
  };
}

function isAbort(err: unknown): boolean {
  return isRecord(err) && (err.name === "AbortError" || err.code === "ABORT_ERR");
}

async function readJson(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

async function readSse(res: Response, onEvent: (event: SseEvent) => void, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError();
  const parser = createSseParser();
  const body = res.body;
  if (!body || typeof body.getReader !== "function") {
    // A gateway that answered the whole turn as one text body still carries
    // complete frames; parse them the same way rather than refusing.
    for (const event of parser.push(await res.text())) onEvent(event);
    for (const event of parser.flush()) onEvent(event);
    return;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const event of parser.push(chunk)) onEvent(event);
    }
    for (const event of parser.push(decoder.decode())) onEvent(event);
    for (const event of parser.flush()) onEvent(event);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}

function abortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}
