// ── Session runtime layer (substrate-kernel-package) ──────────────────────────
//
// The session is the host-agnostic turn loop: it holds exactly one harness
// adapter lifecycle (start → turn* → stop) and exposes a minimal surface.
// The kernel never depends on a specific harness; the host supplies adapters
// via the registry. No host-private concepts leak here.
//
// Before a turn the model provider is resolved through the economic route
// (request → byok → linePool → serviceDefault → none) and projected onto the
// spawn env. A user-supplied provider is first-class: when it is present the
// platform tiers are never consulted, so a BYOK session can run fully offline.
// With no provider at all the session refuses to start — never a silent
// fallback onto platform credentials.

import { createHarnessRegistry, assertAdapter, unsupportedHarness, unsupportedCapability } from "./harness.js";
import { createEconomicRoute } from "./economic.js";
import { randomUUID } from "node:crypto";

/** Wire env vars per provider protocol. */
const PROVIDER_ENV = Object.freeze({
  anthropic: { baseUrl: "ANTHROPIC_BASE_URL", apiKey: "ANTHROPIC_AUTH_TOKEN" },
  openai: { baseUrl: "OPENAI_BASE_URL", apiKey: "OPENAI_API_KEY" },
  // dsh's Messages adapter reads the endpoint and credential from these two
  // (the profile's only provider route — see dsh-profile/README.md).
  deepseek: { baseUrl: "DEEPSEEK_BASE_URL", apiKey: "DEEPSEEK_API_KEY" },
});

/** The two ways out of "no provider configured" — neither is a platform fallback. */
export const NO_PROVIDER_HELP = Object.freeze([
  "provide your own: baseUrl + apiKey + model (fully offline)",
  "sign in to a platform for a convenience credential (host-implemented)",
]);

/** Project a resolved provider onto env vars. */
export function providerEnv(provider) {
  const wire = PROVIDER_ENV[provider?.api ?? "anthropic"];
  if (!wire) throw Object.assign(new Error(`unknown provider api '${provider?.api}'`), { code: "UNKNOWN_PROVIDER_API" });
  const missing = ["baseUrl", "apiKey", "model"].filter((field) => !provider?.[field]);
  if (missing.length) {
    throw Object.assign(new Error(`resolved provider is incomplete (missing ${missing.join(", ")})`), {
      code: "INCOMPLETE_PROVIDER",
      missing,
    });
  }
  return { [wire.baseUrl]: provider.baseUrl, [wire.apiKey]: provider.apiKey };
}

/**
 * Resolve the provider through the economic route and project it onto env.
 * @returns {{ kind: string, credential: object, env: Record<string,string> }}
 */
export function resolveProviderEnv({ provider = null, sources = {}, economicRoute = null } = {}) {
  const route = economicRoute ?? createEconomicRoute({ sources });
  const resolved = route.resolve({ credential: provider });
  const credential = resolved?.credential ?? null;
  if (!credential || typeof credential !== "object") {
    throw Object.assign(new Error("no provider configured"), { code: "NO_PROVIDER", paths: NO_PROVIDER_HELP });
  }
  return { kind: resolved.kind, credential, env: providerEnv(credential) };
}

/** Merge provider env (and model) into a spawn spec without touching the host's object. */
function mergeSpecEnv(spawnSpec, env, credential) {
  const spec = spawnSpec && typeof spawnSpec === "object" ? spawnSpec : {};
  return {
    ...spec,
    env: { ...(spec.env ?? {}), ...env },
    model: spec.model ?? credential.model,
    provider: spec.provider ?? credential.provider ?? credential.name ?? "custom",
  };
}

/**
 * Create a session bound to a harness adapter.
 *
 * `clientFactory` (optional) is the host's transport seam for harnesses that
 * spawn a runtime (dsh). The kernel forwards it to the adapter factory without
 * interpreting it — spawn policy stays host-side, and no harness is special-
 * cased here.
 *
 * @param {{
 *   harness: ReturnType<typeof createHarnessRegistry>,
 *   key: string,
 *   spawnSpec: object,
 *   provider?: object,
 *   sources?: object,
 *   economicRoute?: object,
 *   clientFactory?: Function,
 *   sessionId?: string,
 * }} options
 * @returns {{ turn: Function, stop: Function, info: Function, getHistory: Function, forkSession: Function }}
 */
export function createSession({
  harness,
  key,
  spawnSpec,
  provider = null,
  sources = {},
  economicRoute = null,
  clientFactory = null,
  sessionId = "main",
}) {
  if (!harness || typeof harness.create !== "function") {
    throw new TypeError("createSession requires a valid harness registry (from createHarnessRegistry)");
  }
  if (!key || typeof key !== "string") {
    throw new TypeError("createSession requires a string 'key' (harness name)");
  }
  // Unregistered names fail here, not mid-turn.
  const names = typeof harness.names === "function" ? harness.names() : [];
  if (!names.includes(key)) throw unsupportedHarness(key);

  const resolution = resolveProviderEnv({ provider, sources, economicRoute });
  const effectiveSpec = mergeSpecEnv(spawnSpec, resolution.env, resolution.credential);
  const factoryOptions = (extra = {}) => ({
    spawnSpec: effectiveSpec,
    provider: resolution.credential,
    ...(clientFactory === null ? {} : { clientFactory }),
    ...extra,
  });

  // Get the factory to read capabilities without starting
  const factory = harness.create(key, factoryOptions());
  const staticCapabilities = factory?.capabilities?.() ?? {};

  let adapter = null;
  let started = false;

  // ── History tracking (conversation-fork-replay) ────────────────────────────────
  // Each turn records { turnId, role, content, timestamp }. The record is the
  // fork cut line: `forkSession` takes everything BEFORE a turn and never the
  // turn itself (it is the edit target, not context — design.md risk table).
  const history = [];

  function recordTurn(role, content) {
    const turnId = randomUUID();
    history.push({ turnId, role, content, timestamp: Date.now() });
    return turnId;
  }

  function getHistory() {
    return [...history];
  }

  async function ensureStarted() {
    if (started) return;
    // Create fresh adapter instance for the actual lifecycle
    adapter = harness.create(key, factoryOptions());
    assertAdapter(adapter, { name: key });
    await adapter.start();
    started = true;
  }

  /**
   * Execute a single turn on the session's adapter. Settles on the adapter's
   * stopReason (the adapter contract is `turn(sessionId, input, options)`).
   * @param {string} text
   * @param {object} [opts] — `sessionId` selects another context on the same
   *   adapter; everything else is forwarded to the adapter.
   * @returns {Promise<{ text: string, stopReason: string, usage?: object, turnId: string }>}
   */
  async function turn(text, opts = {}) {
    await ensureStarted();
    // Observers (onDelta/onPulse/onEvent/onAsk) ride adapterOpts to the
    // adapter — the supervisor's clocks depend on them (agent-session-supervisor 2.1).
    const { sessionId: override = null, ...adapterOpts } = opts ?? {};
    const userTurnId = recordTurn("user", text);
    const result = await adapter.turn(override ?? sessionId, text, adapterOpts);
    // Adapter's turn must return an object with stopReason (per contract)
    const stopReason = result?.stopReason ?? "unknown";
    recordTurn("assistant", result?.text ?? "");
    return { ...result, stopReason, turnId: userTurnId };
  }

  /**
   * Release the adapter (stop the runtime). Idempotent.
   * @returns {Promise<void>}
   */
  async function stop() {
    if (adapter && started) {
      await adapter.stop();
      started = false;
      adapter = null;
    }
  }

  /**
   * Report harness name and capabilities. The provider is reported as
   * `{kind, api, model}` — never the secret or the endpoint — so a caller can
   * prove which tier of the chain served the session.
   * @returns {{ name: string, capabilities: object, provider: object }}
   */
  function info() {
    // Prefer live adapter capabilities if started, else static from factory
    const liveCaps = adapter?.capabilities?.();
    const { credential, kind } = resolution;
    return {
      name: key,
      capabilities: (started && liveCaps) ? liveCaps : staticCapabilities,
      provider: {
        kind,
        api: credential.api ?? "anthropic",
        model: effectiveSpec.model ?? credential.model ?? null,
      },
    };
  }

  // ── Control plane (agent-session-supervisor 2.1) ───────────────────────────
  // cancel/reset/status/capabilities let a supervisor (or an operator) steer an
  // in-flight session WITHOUT reaching into the adapter. Every control call is
  // derived from what the INSTANTIATED adapter actually exposes — a capability
  // we cannot honour is reported false, never attempted-and-pretended.

  /** The control capabilities this session's adapter actually offers. */
  function capabilities() {
    const caps = (started && adapter ? adapter.capabilities?.() : null) ?? staticCapabilities ?? {};
    return {
      name: key,
      caps,
      control: {
        cancel: typeof adapter?.cancelTurn === "function" || caps.cancel === true,
        resume: caps.resume === true,
        reset: typeof adapter?.releaseSession === "function" || caps.reset === true,
        fork: caps.historyInjection === true,
      },
    };
  }

  /**
   * Cancel the in-flight turn for a context. Prefers the adapter's native
   * cancelTurn; otherwise, when the adapter declares `cancel`, falls back to
   * `request("session/cancel")`; neither → a structured unsupportedCapability.
   */
  async function cancel(id = sessionId) {
    if (typeof adapter?.cancelTurn === "function") {
      return adapter.cancelTurn(id);
    }
    if (adapterCaps().cancel && typeof adapter?.request === "function") {
      try { return await adapter.request("session/cancel", { sessionId: id }); }
      catch (e) { return { ok: false, reason: "request_failed", error: String(e?.message ?? e) }; }
    }
    throw unsupportedCapability(key, "cancel");
  }

  /**
   * Drop the runtime so the next turn starts fresh. Uses the adapter's
   * releaseSession when present; otherwise reports unsupported (never silently
   * restarts by guessing).
   */
  async function reset(id = sessionId) {
    if (typeof adapter?.releaseSession === "function") {
      const r = await adapter.releaseSession(id);
      return { ok: r?.ok !== false, adapter: key };
    }
    return { ok: false, reason: "unsupported", capability: "reset" };
  }

  /**
   * Fork the session at a turn, creating a NEW session whose context is the
   * history BEFORE that turn (conversation-editor-replay 2.1).
   *
   * Two call shapes, one contract: `forkSession(turnId)` on a session handle
   * (the handle already names its session), and `forkSession(sessionId,
   * turnId)` as the kernel-level contract — the id must match this handle, so
   * a caller that picked up the wrong handle gets a structured refusal instead
   * of a fork of somebody else's conversation.
   *
   * Fail-closed (design D1, spike 2026-12-11): an adapter that cannot inject a
   * history prefix returns `{ok:false, reason:"history_injection_not_supported"}`
   * and NO session. A silent empty session would be a fork that lost its
   * context — the one outcome the spec forbids.
   *
   * @param {string} fromTurnIdOrSessionId — turn id, or the session id in the
   *   two-argument form
   * @param {string|object} [turnIdOrOptions] — turn id (two-arg form) or options
   * @param {object} [maybeOptions]
   * @returns {Promise<{ok?: true, session: object, historyPrefix: Array,
   *   lineage: object, forkedTurn: object, original: object|null} |
   *   {ok: false, reason: string, capability?: string}>}
   */
  async function forkSession(fromTurnIdOrSessionId, turnIdOrOptions = {}, maybeOptions = {}) {
    let fromTurnId = fromTurnIdOrSessionId;
    let options = turnIdOrOptions;
    if (typeof turnIdOrOptions === "string") {
      if (fromTurnIdOrSessionId !== sessionId) {
        throw Object.assign(new Error(`forkSession: session '${fromTurnIdOrSessionId}' is not this handle ('${sessionId}')`), {
          code: "SESSION_MISMATCH",
          sessionId: fromTurnIdOrSessionId,
        });
      }
      fromTurnId = turnIdOrOptions;
      options = maybeOptions ?? {};
    }
    return forkFromHistory({
      sourceHistory: history,
      sourceSessionId: sessionId,
      sourceCaps: adapterCaps,
      fromTurnId,
      options: options ?? {},
    });
  }

  /**
   * The one fork implementation, shared by the root handle and every forked
   * handle (a fork of a fork keeps the same cut semantics and lineage shape).
   */
  async function forkFromHistory({ sourceHistory, sourceSessionId, sourceCaps, fromTurnId, options }) {
    // Capability first: a source that cannot inject history must not even
    // look the turn up (ordering is part of fail-closed — no partial work).
    const caps = sourceCaps();
    if (!caps.historyInjection) {
      return { ok: false, reason: "history_injection_not_supported", capability: "historyInjection" };
    }
    if (typeof fromTurnId !== "string" || !fromTurnId.trim()) {
      throw Object.assign(new Error("forkSession: fromTurnId is required"), { code: "TURN_NOT_FOUND", turnId: fromTurnId });
    }

    const forkIndex = sourceHistory.findIndex((entry) => entry.turnId === fromTurnId);
    if (forkIndex === -1) {
      throw Object.assign(new Error(`turn not found: ${fromTurnId}`), { code: "TURN_NOT_FOUND", turnId: fromTurnId });
    }
    // Prefix = strictly BEFORE the fork turn. The turn itself is the edit
    // object: putting it in the prefix would let the model read the answer it
    // is supposed to re-generate.
    const historyPrefix = sourceHistory.slice(0, forkIndex).map((entry) => ({ ...entry }));
    const forkedTurn = { turnId: sourceHistory[forkIndex].turnId, text: sourceHistory[forkIndex].content };
    const nextEntry = sourceHistory[forkIndex + 1];
    const original = nextEntry && nextEntry.role === "assistant"
      ? { turnId: nextEntry.turnId, text: nextEntry.content }
      : null;

    const newSessionId = options.sessionId ?? randomUUID();
    const newAdapter = harness.create(key, factoryOptions({ sessionId: newSessionId }));
    assertAdapter(newAdapter, { name: key });
    await newAdapter.start();

    if (typeof newAdapter.forkSession !== "function") {
      await newAdapter.stop();
      return { ok: false, reason: "adapter_fork_failed", detail: "adapter reports historyInjection but exposes no forkSession" };
    }
    // Delegate the actual context seeding to the adapter: only it knows how to
    // prime its runtime (the kernel never fabricates a harness transcript).
    const forkResult = await newAdapter.forkSession(newSessionId, historyPrefix);
    if (!forkResult?.ok) {
      await newAdapter.stop();
      return { ok: false, reason: "adapter_fork_failed", detail: forkResult?.reason ?? "unknown" };
    }

    const lineage = { forkedFrom: { sessionId: sourceSessionId, turnId: fromTurnId } };
    return {
      // `ok: true` is not decoration: callers (the hosted route, a host's
      // controller) discriminate on it, and the refusal shape sets it false.
      // Leaving it undefined made every success read as a failure to
      // `if (!result.ok)` — caught by facet/session-routes.test.mjs (4.1).
      ok: true,
      session: forkedHandle({ boundAdapter: newAdapter, boundSessionId: newSessionId, seed: historyPrefix, lineage }),
      historyPrefix,
      lineage,
      forkedTurn,
      original,
    };
  }

  /** A forked session handle: its own history (prefix + what it generates),
   *  its lineage, and the same fork entry so a fork can be re-forked. */
  function forkedHandle({ boundAdapter, boundSessionId, seed, lineage }) {
    const localHistory = seed.map((entry) => ({ ...entry }));

    function recordLocal(role, content) {
      const turnId = randomUUID();
      localHistory.push({ turnId, role, content, timestamp: Date.now() });
      return turnId;
    }

    const handleCaps = () => boundAdapter.capabilities?.() ?? {};

    const handle = {
      async turn(text, opts = {}) {
        const { sessionId: override = null, ...adapterOpts } = opts ?? {};
        const userTurnId = recordLocal("user", text);
        const result = await boundAdapter.turn(override ?? boundSessionId, text, adapterOpts);
        recordLocal("assistant", result?.text ?? "");
        // The edited re-run is one model call: no prefix turn is replayed.
        return { ...result, stopReason: result?.stopReason ?? "unknown", turnId: userTurnId };
      },
      stop: async () => {
        await boundAdapter.stop();
      },
      info: () => ({ name: key, capabilities: handleCaps(), provider: info().provider }),
      getHistory: () => [...localHistory],
      getLineage: () => lineage,
      capabilities: () => {
        const caps = handleCaps();
        return {
          name: key,
          caps,
          control: {
            cancel: typeof boundAdapter.cancelTurn === "function" || caps.cancel === true,
            resume: caps.resume === true,
            reset: typeof boundAdapter.releaseSession === "function" || caps.reset === true,
            fork: caps.historyInjection === true,
          },
        };
      },
      forkSession: (from, optionsArg = {}) =>
        forkFromHistory({
          sourceHistory: localHistory,
          sourceSessionId: boundSessionId,
          sourceCaps: handleCaps,
          fromTurnId: from,
          options: optionsArg ?? {},
        }),
    };
    return handle;
  }

  /** Lifecycle facts for a supervisor's liveness tier-selection. */
  function status() {
    return {
      started,
      ready: Boolean(started && adapter),
      pid: (started && typeof adapter?.pid === "function" ? adapter.pid() : null) ?? null,
      activeTurns: started ? 1 : 0, // this facade runs one turn at a time per context
    };
  }

  function adapterCaps() {
    return (started && adapter ? adapter.capabilities?.() : null) ?? staticCapabilities ?? {};
  }

  return { turn, stop, info, cancel, reset, status, capabilities, getHistory, getLineage: () => null, forkSession };
}

/**
 * Project recorded history entries onto the conversation-contract turn shape
 * (`conversation-contract`: one user turn, one assistant turn with blocks).
 *
 * The fork response carries history so a host can render the prefix BEFORE any
 * turn runs; projecting it here — next to the records — is what keeps every
 * host from inventing its own mapping (and its own drift).
 */
export function projectForkTurns(entries) {
  const list = Array.isArray(entries) ? entries : [];
  return list.map((entry) =>
    entry.role === "user"
      ? { id: entry.turnId, role: "user", text: String(entry.content ?? "") }
      : {
          id: entry.turnId,
          role: "assistant",
          blocks: entry.content ? [{ kind: "text", text: String(entry.content) }] : [],
          streaming: false,
        },
  );
}

/**
 * The `POST /api/session/:id/fork` body: new session id + lineage + the prefix
 * as contract turns + the edited turn (prefill) + the reply it replaces.
 * Split from the route so the shape is provable without an HTTP server.
 */
export function projectForkResult({ sessionId, result }) {
  if (!result || result.ok !== true || !result.session || !result.lineage) {
    throw new TypeError("projectForkResult requires a successful fork result (ok: true)");
  }
  return {
    id: sessionId,
    lineage: result.lineage,
    turns: projectForkTurns(result.historyPrefix),
    forkedTurn: result.forkedTurn ?? null,
    original: result.original ?? null,
  };
}

/**
 * Convenience: create a session directly from an adapter map (bypasses host registry).
 * Useful for tests and self-hosters that don't use the registry.
 */
export function createSessionFromAdapters({
  adapters,
  key,
  spawnSpec,
  provider = null,
  sources = {},
  economicRoute = null,
  clientFactory = null,
  sessionId = "main",
}) {
  const registry = createHarnessRegistry({ adapters });
  return createSession({ harness: registry, key, spawnSpec, provider, sources, economicRoute, clientFactory, sessionId });
}
