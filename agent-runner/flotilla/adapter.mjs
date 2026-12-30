// ── FlotillaAcpxAdapter: the ONLY place acpx's surface is touched ────────────
//
// Design D6 ("acpx version pinning + adapter isolation"): flotilla exposes seven
// methods and nothing else — `createSession`, `sendPrompt`, `cancel`, `setMode`,
// `setConfig`, `probe`, `subscribeEvents` — plus `resume`, which is the one
// behavior the spec makes non-negotiable: when the agent cannot resume, this
// module raises `SessionResumeRequiredError` instead of quietly starting a new
// conversation (spec scenario "Agent 不支持 resume 时明确失败").
//
// The runtime OBJECT is injected. `openAcpxRuntime()` is the production wiring
// (dynamic import of `acpx/runtime`, exact-pin check against the manifest); tests
// inject a fake with the same shape. That split is deliberate: the acpx pre-1.0
// surface is unverifiable without the package (task 5.2, real-machine gun), while
// every rule THIS module owns — permission parity, usage extraction, resume
// refusal, credential env scoping — is testable with no acpx at all.
//
// Runtime contract (what `openAcpxRuntime` returns and what a fake must provide):
//
//   createSession({name, cwd, agentCommand, argv, env, mcpServers, model, approveAll})
//        → { sessionId, recordId?, acpSessionId?, supportsResume? }
//   sendPrompt(sessionId, {text, timeoutMs, onEvent})
//        → { stopReason, usage?, text?, cancelled? }
//   cancel(sessionId) / setMode(sessionId, mode) / setConfig(sessionId, key, value)
//   probe(sessionName?)                    → { ok, ...facts }
//   subscribe(sessionId, handler)          → unsubscribe()
//   resumeSession?(sessionId, {acpSessionId}) → any   (absent = agent cannot resume)

import { createRequire } from "node:module";
import { FlotillaManifestError, credentialEnvFor, pinMatches, resolveProfile } from "./manifest.mjs";

export const FLOTILLA_ADAPTER_METHODS = Object.freeze([
  "createSession",
  "sendPrompt",
  "cancel",
  "setMode",
  "setConfig",
  "probe",
  "subscribeEvents",
]);

// The runtime-facing names. `subscribeEvents` is OUR name; the runtime's is
// `subscribe` — keeping both lists explicit is what stops the guard from
// checking the adapter's vocabulary against the runtime's.
export const FLOTILLA_RUNTIME_METHODS = Object.freeze([
  "createSession",
  "sendPrompt",
  "cancel",
  "setMode",
  "setConfig",
  "probe",
  "subscribe",
]);

export class SessionResumeRequiredError extends Error {
  constructor(message, { sessionId = null, reason = "resume_unsupported", cause = null, detail = null } = {}) {
    super(message);
    this.name = "SessionResumeRequiredError";
    this.code = "SESSION_RESUME_REQUIRED";
    this.sessionId = sessionId;
    this.reason = reason;
    this.detail = detail;
    if (cause) this.cause = cause;
  }
}

/**
 * Permission parity with the hand-rolled adapter (design D7): the runner's
 * `AGENT_RUNNER_ACP_PERMISSION=allow` maps to acpx's approve-all, anything else
 * to a policy file. Absent/unknown reads as NOT approve-all — the safe default,
 * because a typo must not silently grant every tool.
 */
export function permissionPolicyFromEnv(env = process.env, { policyFile = null } = {}) {
  const raw = String(env?.AGENT_RUNNER_ACP_PERMISSION ?? "").trim().toLowerCase();
  if (raw === "allow" || raw === "approve-all" || raw === "approve_all") return { approveAll: true, policyFile: null, source: "AGENT_RUNNER_ACP_PERMISSION=allow" };
  const file = policyFile ?? env?.AGENT_RUNNER_ACP_POLICY_FILE ?? null;
  return { approveAll: false, policyFile: file ? String(file) : null, source: raw ? `AGENT_RUNNER_ACP_PERMISSION=${raw}` : "default(deny-unlisted)" };
}

/**
 * Billing tokens from one `session/prompt` response. The acpx response carries
 * `usage.totalTokens` (design D7); the ACP wire sometimes carries
 * `{inputTokens, outputTokens}` instead, and some bridges only attach
 * `_meta.usage` on chunks. `totalTokens` is derived only when both halves exist
 * — never invented from one of them.
 */
export function usageFromPromptResponse(response = {}) {
  const usage = response?.usage ?? response?.result?.usage ?? null;
  if (!usage || typeof usage !== "object") return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const inputTokens = num(usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens);
  const outputTokens = num(usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens);
  const explicitTotal = num(usage.totalTokens ?? usage.total_tokens);
  const totalTokens = explicitTotal ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  return { inputTokens, outputTokens, totalTokens, source: explicitTotal !== null ? "usage.totalTokens" : "usage.input+output" };
}

export class FlotillaAcpxAdapter {
  #runtime;
  #manifest;
  #log;
  #permission;
  #env;
  #journal;
  #store;
  #key;
  #journalInstance = null;
  #sessions = new Map(); // our sessionId → { runtimeSessionId }; durable fields live in the journal

  constructor({ runtime, manifest, log = console, permission = null, env = process.env, journal = null, store = null, key = null } = {}) {
    if (!runtime) throw new Error("FlotillaAcpxAdapter needs a runtime (openAcpxRuntime() in production, a fake in tests)");
    for (const method of FLOTILLA_RUNTIME_METHODS) {
      if (typeof runtime[method] !== "function") {
        throw new Error(`FlotillaAcpxAdapter runtime is missing ${method}() — the acpx runtime shape changed; update the adapter, not the caller`);
      }
    }
    this.#runtime = runtime;
    this.#manifest = manifest;
    this.#log = log;
    this.#permission = permission ?? permissionPolicyFromEnv(env);
    this.#env = env ?? process.env;
    this.#journal = journal;
    this.#store = store;
    this.#key = key;
  }

  /**
   * Persistence is injected (never opened here: adapter.mjs must stay importable
   * by the contract executor with no better-sqlite3). `store` + `key` are the
   * convenience spelling — the journal is built lazily from the same factory
   * acp.js uses, so there is still exactly one persistence implementation.
   */
  async #durableJournal() {
    if (this.#journal) return this.#journal;
    if (!this.#store || !this.#key) return null;
    if (!this.#journalInstance) {
      const { createSessionJournal } = await import("./index.mjs");
      this.#journalInstance = createSessionJournal({ store: this.#store, key: this.#key, log: this.#log });
    }
    return this.#journalInstance;
  }

  get runtime() {
    return this.#runtime;
  }

  get permission() {
    return { ...this.#permission };
  }

  /** Honest depth, same vocabulary the harness contract uses. */
  capabilities() {
    return {
      adapter: "flotilla",
      acpxVersion: this.#manifest?.acpx?.version ?? null,
      liveModel: true,
      cancel: true,
      stream: true,
      perSessionPreset: false,
      cohost: false,
      asks: false,
      // `resume` is TRUE only because `resume()` above refuses loudly instead of
      // fabricating a session; a false here would make callers skip the check.
      resume: true,
      reset: true,
    };
  }

  #track(sessionId, patch = {}) {
    const current = this.#sessions.get(sessionId) ?? {};
    const next = { ...current, ...patch };
    this.#sessions.set(sessionId, next);
    return next;
  }

  /**
   * Start a session for one task. `spec.profile` names a flotilla profile
   * (`claude-code`, `doubao`, …); the argv/credential contract comes from the
   * manifest, never from the task card (a descriptor may name a harness, not a
   * command).
   */
  async createSession(spec = {}) {
    const profile = resolveProfile(this.#manifest, spec.profile ?? null);
    // Credentials come from the process environment (the standing BYOK channel),
    // with the session spec allowed to overlay it — never the other way round.
    const cred = credentialEnvFor(this.#manifest, profile.name, { ...this.#env, ...(spec.env ?? {}) });
    if (cred.missing.length) {
      this.#log.warn?.(`[flotilla] profile '${profile.name}' is missing declared credentials: ${cred.missing.join(", ")} (the child may fail its handshake)`);
    }
    const started = await this.#runtime.createSession({
      name: spec.name ?? spec.sessionId ?? null,
      cwd: spec.cwd ?? null,
      agentCommand: profile.argv ? profile.argv[0] : profile.acpxProfile,
      argv: profile.argv ?? null,
      agentProfile: profile.name,
      env: { ...cred.injected },
      mcpServers: Array.isArray(spec.mcpServers) ? spec.mcpServers : [],
      model: spec.model ?? null,
      approveAll: this.#permission.approveAll,
      policyFile: this.#permission.policyFile,
    });
    if (!started?.sessionId) throw new Error(`acpx did not return a sessionId for profile '${profile.name}'`);
    this.#track(started.sessionId, { runtimeSessionId: started.sessionId });
    const journal = await this.#durableJournal();
    if (journal && started.acpSessionId) {
      const written = await journal.write(started.sessionId, {
        acpSessionId: started.acpSessionId,
        recordId: started.recordId ?? null,
        profile: profile.name,
        cwd: spec.cwd ?? null,
        model: spec.model ?? null,
      });
      if (!written?.ok) this.#log.warn?.(`[flotilla] session journal write refused (${written?.code ?? "unknown"}) for ${started.sessionId}`);
    }
    return {
      sessionId: started.sessionId,
      recordId: started.recordId ?? null,
      acpSessionId: started.acpSessionId ?? null,
      profile: profile.name,
      permission: { approveAll: this.#permission.approveAll, policyFile: this.#permission.policyFile },
    };
  }

  /**
   * Read a session back through the journal. A new adapter instance with the same
   * injected journal (i.e. a restarted process) sees the acpSessionId the first
   * instance wrote; the in-memory map only adds the runtime-local id.
   */
  async getSession(sessionId) {
    const journal = await this.#durableJournal();
    const saved = journal ? await journal.read(sessionId) : null;
    const runtimeSessionId = this.#sessions.get(sessionId)?.runtimeSessionId ?? null;
    if (!saved && !runtimeSessionId) return null;
    const record = saved?.record ?? null;
    return {
      sessionId,
      runtimeSessionId,
      recordId: record?.acpxRecordId ?? null,
      acpSessionId: saved?.acpSessionId ?? null,
      profile: record?.agentProfile ?? null,
      cwd: record?.cwd ?? null,
      leaseVersion: record?.leaseVersion ?? 0,
      status: record?.status ?? null,
      eventLogPointer: saved?.eventLogPointer ?? null,
    };
  }

  /** One turn. Usage is normalized here so metering never parses acpx shapes. */
  async sendPrompt(sessionId, prompt, opts = {}) {
    const text = Array.isArray(prompt)
      ? prompt.map((b) => (typeof b === "string" ? b : b?.text ?? "")).join("")
      : String(prompt ?? "");
    const res = await this.#runtime.sendPrompt(sessionId, { text, timeoutMs: opts.timeoutMs ?? null, onEvent: opts.onEvent ?? null });
    const usage = usageFromPromptResponse(res);
    return {
      sessionId,
      stopReason: res?.stopReason ?? null,
      text: res?.text ?? null,
      cancelled: res?.cancelled === true || res?.stopReason === "cancelled",
      usage,
      usageSource: usage?.source ?? null,
    };
  }

  async cancel(sessionId) {
    return this.#runtime.cancel(sessionId);
  }

  async setMode(sessionId, mode) {
    return this.#runtime.setMode(sessionId, mode);
  }

  async setConfig(sessionId, key, value) {
    return this.#runtime.setConfig(sessionId, key, value);
  }

  async probe(sessionId = null) {
    return this.#runtime.probe(sessionId);
  }

  /** Event stream subscription (mid-turn observability — the library-import reason). */
  subscribeEvents(sessionId, handler) {
    const unsubscribe = this.#runtime.subscribe(sessionId, handler);
    return typeof unsubscribe === "function" ? unsubscribe : () => {};
  }

  /**
   * Continue an existing conversation on THIS host. Every failure mode is a
   * refusal, never a silent `session/new`:
   *   • no saved agent-side id   → nothing to resume (caller must ask for create)
   *   • runtime/agent cannot     → SessionResumeRequiredError
   *   • resume round-trip failed → SessionResumeRequiredError (cause attached)
   */
  async resume(sessionId, { acpSessionId = null, preferences = {}, cwd = null } = {}) {
    const previous = await this.getSession(sessionId);
    const saved = acpSessionId ?? previous?.acpSessionId ?? null;
    if (!saved) {
      throw new SessionResumeRequiredError(`session ${sessionId} has no saved ACP session id to resume`, {
        sessionId,
        reason: "no_acp_session_id",
      });
    }
    if (typeof this.#runtime.resumeSession !== "function") {
      throw new SessionResumeRequiredError(`the acpx runtime cannot resume (no resumeSession): session ${sessionId} must not be recreated silently`, {
        sessionId,
        reason: "runtime_has_no_resume",
        detail: { acpSessionId: saved },
      });
    }
    try {
      await this.#runtime.resumeSession(sessionId, { acpSessionId: saved, cwd });
    } catch (e) {
      throw new SessionResumeRequiredError(`resume of ACP session ${saved} failed: ${e?.message || e}`, {
        sessionId,
        reason: "resume_rejected",
        cause: e,
        detail: { acpSessionId: saved },
      });
    }
    const journal = await this.#durableJournal();
    if (journal && saved) {
      await journal.write(sessionId, { acpSessionId: saved, cwd: cwd ?? previous?.cwd ?? null });
    }
    // Replay the saved preference set (mode/model/config) — a resumed session
    // with the previous host's mode would be a different agent, same transcript.
    const replayed = [];
    for (const [key, value] of Object.entries(preferences ?? {})) {
      if (key === "mode") {
        await this.setMode(sessionId, value);
        replayed.push("mode");
      } else {
        await this.setConfig(sessionId, key, value);
        replayed.push(key);
      }
    }
    return { resumed: true, sessionId, acpSessionId: saved, replayed };
  }
}

/**
 * Production runtime: `acpx/runtime`, exact-pinned. Kept defensive on purpose —
 * this file must fail with a sentence an operator can act on when acpx's pre-1.0
 * surface moves, not with `undefined is not a function` three frames deep.
 */
export async function openAcpxRuntime({ manifest, log: _log = console, loadModule = null } = {}) {
  if (!manifest?.acpx) throw new FlotillaManifestError("openAcpxRuntime needs a validated flotilla manifest", { code: "FLOTILLA_MANIFEST_INVALID" });
  const pinned = manifest.acpx.version;
  const req = createRequire(import.meta.url);
  let installed = null;
  try {
    installed = req("acpx/package.json")?.version ?? null;
  } catch {
    installed = null;
  }
  const pin = pinMatches(manifest, installed);
  if (!pin.ok) {
    throw new FlotillaManifestError(
      installed == null
        ? `acpx is not installed; flotilla is pinned to acpx@${pinned} (add it to package.json + lock, then rerun)`
        : `acpx ${installed} does not match the pinned ${pinned} (${pin.code}); upgrade = change the pin + conformance + contracts, never float it`,
      { code: pin.code, detail: pin },
    );
  }
  const mod = loadModule ? await loadModule() : await import("acpx/runtime");
  const createSharedAcpRuntime = mod?.createSharedAcpRuntime;
  if (typeof createSharedAcpRuntime !== "function") {
    throw new FlotillaManifestError(`acpx@${pinned} runtime has no createSharedAcpRuntime export — the pre-1.0 surface moved; update agent-runner/flotilla/adapter.mjs`, {
      code: "FLOTILLA_ACPX_SHAPE_CHANGED",
    });
  }
  // The shared runtime is created once per process; acpx owns the queue owners
  // and their TTL reaping. `sendSession` is the turn call, `createSession` the
  // session/new path — both are wrapped below into the seven-method shape this
  // adapter promises, so no caller ever sees an acpx type.
  const shared = await createSharedAcpRuntime({});
  return {
    kind: "acpx",
    version: pinned,
    async createSession(spec) {
      const res = await shared.createSession?.({
        name: spec.name ?? undefined,
        cwd: spec.cwd,
        agent: spec.argv ? spec.argv.join(" ") : spec.agentCommand,
        env: spec.env,
        mcpServers: spec.mcpServers,
        model: spec.model,
        approveAll: spec.approveAll,
        policyFile: spec.policyFile,
      });
      return {
        sessionId: res?.sessionId ?? res?.id,
        recordId: res?.recordId ?? res?.record?.id ?? null,
        acpSessionId: res?.acpSessionId ?? res?.record?.acpSessionId ?? null,
      };
    },
    async sendPrompt(sessionId, { text, timeoutMs, onEvent }) {
      const res = await shared.sendSession?.(sessionId, { text, timeoutMs, onEvent });
      return res;
    },
    async cancel(sessionId) {
      return shared.cancel?.(sessionId);
    },
    async setMode(sessionId, mode) {
      return shared.setMode?.(sessionId, mode);
    },
    async setConfig(sessionId, key, value) {
      return shared.setConfig?.(sessionId, key, value);
    },
    async probe(sessionName) {
      return typeof mod.probeRuntime === "function" ? mod.probeRuntime(sessionName ?? undefined) : { ok: true, note: "probeRuntime absent in this acpx build" };
    },
    subscribe(sessionId, handler) {
      const unsubscribe = shared.subscribe?.(sessionId, handler);
      return typeof unsubscribe === "function" ? unsubscribe : () => {};
    },
    async resumeSession(sessionId, { acpSessionId, cwd }) {
      if (typeof shared.resumeSession !== "function") throw new Error("acpx runtime has no resumeSession");
      return shared.resumeSession(sessionId, { sessionId: acpSessionId, cwd });
    },
  };
}

/** Convenience: manifest + runtime + adapter in one call (production wiring). */
export async function createFlotillaAdapter({ manifest, runtime = null, log = console, env = process.env } = {}) {
  const rt = runtime ?? (await openAcpxRuntime({ manifest, log }));
  return new FlotillaAcpxAdapter({ runtime: rt, manifest, log, env });
}
