// ── Hosted session endpoints (facet-hosted-runtime 1.x / 2.1) ───────────────
//
// The kernel's convenience layer, NOT a second execution path: every turn runs
// through the C1 kernel session runtime (`createSession` from
// packages/facet-kernel/src/session.js), the same one local `facet chat`
// consumes. A hosted session is start → turn* → stop; this module owns exactly
// the session lifecycle, the auth gate and the SSE forwarding (design D1).
//
//   POST   /api/session            start (body: { provider?, harness? })
//   POST   /api/session/:id/turn   one turn, streamed as SSE
//   DELETE /api/session/:id        stop, drop every session reference
//
// BYOK first-class (design D2, tasks 1.2 / 2.1): a request-scoped provider
// `{ baseUrl, apiKey, model }` is handed to the kernel session and to nothing
// else. It lives in this process's session map only — never a DB, never a file,
// never a log line (logs carry `{api, model, endpoint host}` and errors are
// scrubbed). Session end = DELETE, idle timeout, or process death: every
// reference is dropped there. With no provider the endpoint answers a
// structured NO_PROVIDER refusal — it NEVER substitutes platform credentials
// (the platform convenience lane is task 2.2, not a silent fallback here).
//
// Auth reuses the service's existing identity seam (task 1.3): `resolveUser`
// (session cookie / 壹座 proxy identity / paired-device bearer) first, then a
// `wgk-` caller key, verified live against the registry (`GET /api/patch-keys`,
// the same liveness probe `facet connect` uses).

import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { createSession as createKernelSession, NO_PROVIDER_HELP, projectForkResult } from "../packages/facet-kernel/src/session.js";
import { createHarnessRegistry } from "../packages/facet-kernel/src/harness.js";
import { createDshAdapterFactory, materializeDshProfile, DSH_DEFAULT_PROVIDER } from "../packages/facet-kernel/src/dsh.js";
import { dshClientRuntime } from "../lib/dsh-client-launch.js";
import { HarnessClient } from "@deepseek-ai/dsh-sdk-client";
import { CREDENTIAL_RE } from "./credential-pattern.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

// Protocol → env wire map the kernel's dsh profile understands (same set as
// packages/facet-kernel/src/session.js PROVIDER_ENV).
const PROVIDER_APIS = new Set(["anthropic", "openai", "deepseek"]);

// Model / platform credential families we strip from the child env before the
// kernel projects the BYOK vars on top: a BYOK session must not inherit an
// ambient platform key by accident (never a silent platform credential).
const AMBIENT_MODEL_ENV = /^(ANTHROPIC_|OPENAI_|DEEPSEEK_|CIYUAN_|DOUBAO_|PLATFORM_|SUB2API_|WANXING_|LLM_|GATEWAY_|TOKEN_)/i;

const positive = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const DEFAULTS = Object.freeze({
  idleMs: positive(process.env.FACET_SESSION_IDLE_MS, 30 * 60 * 1000),
  // A local runaway guard (bounded process memory), not the run-domain cap.
  maxSessionsPerUser: Math.floor(positive(process.env.FACET_SESSION_MAX_PER_USER, 4)),
  callerKeyTtlMs: 5 * 60 * 1000,
});

const registryBase = () =>
  (process.env.FACET_REGISTRY_BASE || process.env.REGISTRY_URL || "https://mcp.finddatatech.cloud").replace(/\/+$/, "");

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

/** Replace known secret literals + credential-shaped tokens before anything lands in a log or event. */
export function scrubSecrets(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  // CREDENTIAL_RE is single-definition and non-global (credential-pattern.js);
  // clone it with `g` so EVERY credential-shaped token is masked, not just the
  // first one in the message.
  return out.replace(new RegExp(CREDENTIAL_RE.source, "g"), "[redacted]");
}

/** Secret-free provider projection: what a log line / response may carry. */
export function describeProvider(provider) {
  if (!provider || typeof provider !== "object") return null;
  let endpoint = null;
  try {
    endpoint = new URL(provider.baseUrl).host;
  } catch {
    /* baseUrl validated before this runs; keep null on a malformed leftover */
  }
  return { api: provider.api ?? "anthropic", model: provider.model ?? null, endpoint };
}

/**
 * Validate a request's provider field. `undefined` is the explicit
 * "no provider" state (structured refusal), not a validation error.
 */
export function normalizeProvider(raw) {
  if (raw === undefined || raw === null) {
    return { ok: false, code: "NO_PROVIDER", error: "no model provider configured", missing: ["baseUrl", "apiKey", "model"] };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "INVALID_PROVIDER", error: "provider must be an object { baseUrl, apiKey, model }" };
  }
  const provider = {};
  const missing = [];
  for (const field of ["baseUrl", "apiKey", "model"]) {
    const value = raw[field];
    if (typeof value !== "string" || !value.trim()) missing.push(field);
    else provider[field] = value.trim();
  }
  if (missing.length) {
    return { ok: false, code: "INVALID_PROVIDER", error: `provider is incomplete (missing ${missing.join(", ")})`, missing };
  }
  // The tool-surface key is a different domain — it cannot pay for model calls
  // (facet-editor-cli: the two domains are never collapsed).
  if (provider.apiKey.startsWith("wgk-")) {
    return {
      ok: false,
      code: "INVALID_PROVIDER",
      error: "a wgk- caller key is the tool-surface credential, not a model credential — supply the model provider key (sk-…)",
    };
  }
  let url;
  try {
    url = new URL(provider.baseUrl);
  } catch {
    return { ok: false, code: "INVALID_PROVIDER", error: "provider.baseUrl must be an absolute URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, code: "INVALID_PROVIDER", error: "provider.baseUrl must be http(s)" };
  }
  if (raw.api !== undefined) {
    if (typeof raw.api !== "string" || !PROVIDER_APIS.has(raw.api)) {
      return {
        ok: false,
        code: "UNKNOWN_PROVIDER_API",
        error: `unknown provider api '${String(raw.api)}' (known: ${[...PROVIDER_APIS].join(", ")})`,
      };
    }
    provider.api = raw.api;
  } else {
    // The stated request shape is {baseUrl, apiKey, model}. On the hosted lane
    // the default MUST be the wire the harness actually reads, or the kernel
    // would project ANTHROPIC_* while dsh reads DEEPSEEK_* — a 201 whose first
    // turn is already dead.
    provider.api = raw.api ?? "anthropic";
  }
  return { ok: true, provider };
}

/** Map a kernel/start failure onto an honest HTTP answer. */
function startFailure(err) {
  const code = err?.code;
  if (code === "NO_PROVIDER") {
    return { status: 400, body: { error: err.message, code, paths: err.paths ?? NO_PROVIDER_HELP } };
  }
  if (code === "INCOMPLETE_PROVIDER" || code === "UNKNOWN_PROVIDER_API") {
    return { status: 400, body: { error: err.message, code, ...(err.missing ? { missing: err.missing } : {}) } };
  }
  if (code === -32005) {
    return { status: 400, body: { error: err.message, code: "UNSUPPORTED_HARNESS", harness: err.harness ?? null } };
  }
  return { status: 500, body: { error: "session failed to start", code: "SESSION_START_FAILED", detail: err?.message ?? String(err) } };
}

// ── default caller-key verifier (wgk- lane) ─────────────────────────────────
//
// Liveness is the registry's own /api surface (the probe `facet connect`
// uses). Only a digest of the key is cached — never the key itself — and a
// verified key maps to a stable, non-guessable principal shared by every
// session it opens.
function createCallerKeyVerifier({ fetchImpl = globalThis.fetch, base = registryBase(), ttlMs = DEFAULTS.callerKeyTtlMs } = {}) {
  const cache = new Map(); // sha256(key) → { ok, at, principal }

  return async function verifyCallerKey(key) {
    if (typeof key !== "string" || !key.startsWith("wgk-")) return null;
    const digest = sha256(key);
    const hit = cache.get(digest);
    if (hit && Date.now() - hit.at < (hit.ok ? ttlMs : 60_000)) {
      return hit.ok ? hit.principal : null;
    }
    let res;
    try {
      res = await fetchImpl(`${base}/api/patch-keys`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw Object.assign(new Error(`caller-key verification unreachable (${err?.cause?.code || err?.message || err})`), {
        code: "CALL_KEY_VERIFY_FAILED",
      });
    }
    const ok = Boolean(res?.ok);
    const principal = ok ? { email: `callkey+${digest.slice(0, 16)}@callkey.local`, groups: [], via: "call-key" } : null;
    cache.set(digest, { ok, at: Date.now(), principal });
    return principal;
  };
}

// ── default execution factory (the kernel's dsh lane) ───────────────────────
//
// Mirrors the host recipe the kernel's own offline verification uses
// (scripts/verify-facet-kernel-offline.mjs): the kernel ships the profile and
// the adapter, the host ships the spawn transport. No second execution path.

function resolveDshRuntime() {
  if (process.env.DSH_BIN) return { command: process.env.DSH_BIN, prefix: [] };
  const bundled = path.join(REPO_ROOT, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
  if (existsSync(bundled)) return { command: process.execPath, prefix: [bundled] };
  return { command: "dsh", prefix: [] };
}

/** Child env for a hosted session: ambient model credentials removed. */
function childEnv(home, workspace) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || AMBIENT_MODEL_ENV.test(key)) continue;
    env[key] = value;
  }
  return { ...env, DSH_HOME: home, HOME: workspace };
}

function createHostedSessionFactory({ dataRoot, log }) {
  let profileCache = null;
  const runtime = resolveDshRuntime();

  const ensureProfile = (home) => {
    if (profileCache?.home === home) return profileCache.profile;
    const { profile } = materializeDshProfile({ home, modulesDir: path.join(REPO_ROOT, "node_modules") });
    profileCache = { home, profile };
    return profile;
  };

  return function createHostedDshSession({ id, provider, harness = "dsh" }) {
    if (harness !== "dsh") {
      throw Object.assign(new Error(`harness '${harness}' is not registered on the hosted lane`), { code: -32005, harness });
    }
    const home = process.env.DSH_HOME || path.join(dataRoot, "dsh-home");
    const workspace = mkdtempSync(path.join(os.tmpdir(), "facet-session-"));
    const profile = ensureProfile(home);

    const clientFactory = ({ args, cwd, env }) => {
      const client = new HarnessClient(
        {},
        dshClientRuntime({
          command: runtime.command,
          args: [...runtime.prefix, ...args],
          cwd,
          env,
          requestTimeoutMs: 150_000,
          shutdownTimeoutMs: 5_000,
          initializeTimeoutMs: 60_000,
        }),
      );
      return {
        start: () => client.start(),
        initialize: (params) => client.initialize(params),
        subscribe: () => client.subscribe(),
        prompt: (sessionId, blocks) => client.prompt(sessionId, blocks),
        pid: () => client.child?.pid ?? null,
        stop: async () => {
          await client.close?.();
        },
      };
    };

    const registry = createHarnessRegistry({
      adapters: { dsh: createDshAdapterFactory({ clientFactory, log: { info() {}, warn() {}, error() {} } }) },
    });

    const session = createKernelSession({
      harness: registry,
      key: harness,
      spawnSpec: {
        profile,
        cwd: workspace,
        provider: DSH_DEFAULT_PROVIDER,
        env: childEnv(home, workspace),
      },
      provider,
      sessionId: id,
    });
    log?.info?.(`[facet-session] runtime resolved harness=dsh profile=${profile} workspace=${workspace}`);
    return {
      session,
      cleanup: () => {
        try {
          rmSync(workspace, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
        } catch {
          /* best-effort scratch cleanup */
        }
      },
    };
  };
}

// ── route registration ──────────────────────────────────────────────────────

/**
 * Mount `/api/session*` on the facet express app.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req: any) => ({email: string, groups?: string[]} | null)} opts.resolveUser
 * @param {(key: string) => Promise<object|null>} [opts.verifyCallerKey] wgk- lane (registry liveness)
 * @param {string} [opts.dataRoot]    scratch root for runtime home / workspaces
 * @param {Function} [opts.createSession] kernel session factory seam (tests inject a fake)
 * @param {Function} [opts.rejectUnauthenticated]
 * @param {object} [opts.log]
 * @param {number} [opts.idleMs]
 * @param {number} [opts.maxSessionsPerUser]
 * @returns {{ size: () => number, hasProvider: (id: string) => boolean }}
 */
export function registerSessionRoutes(
  app,
  {
    resolveUser,
    verifyCallerKey = createCallerKeyVerifier(),
    dataRoot = process.env.FACET_DATA_ROOT || process.env.DATA_ROOT || path.resolve("data"),
    createSession = null,
    harness = "dsh",
    rejectUnauthenticated = (_req, res) => res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }),
    log = console,
    idleMs = DEFAULTS.idleMs,
    maxSessionsPerUser = DEFAULTS.maxSessionsPerUser,
    // 线程镜像（2026-12-17，ai-chat-facility us-chat-one-kit-many-hosts）：
    // AI-native 聊天设施要求「同一会话既能跑 agent 也能挂到任务卡上」。注入
    // 一个镜像钩子，每轮的用户消息与助手回复可选地落进 task thread；缺省
    // null = 不镜像（既有行为逐字节不变）。
    mirrorTurn = null,
  },
) {
  if (typeof resolveUser !== "function") throw new TypeError("registerSessionRoutes requires resolveUser(req)");
  const factory = typeof createSession === "function" ? createSession : createHostedSessionFactory({ dataRoot, log });

  const sessions = new Map(); // id → entry (the ONLY home of a live BYOK provider)
  const router = Router();

  const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  const countFor = (email) => {
    let n = 0;
    for (const entry of sessions.values()) if (entry.email === email) n += 1;
    return n;
  };

  /**
   * An active session is not idle: the timeout slides on every turn. Armed once
   * at create time it would end a live conversation 30 minutes in — and a
   * `setTimeout` handle has no `.refresh()`, so that slide must be explicit.
   */
  function armIdle(entry) {
    if (!entry || entry.closed) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      // Never tear down a runtime mid-turn; re-arm and let the turn settle.
      if (entry.busy) return armIdle(entry);
      void endSession(entry, "idle_timeout");
    }, idleMs);
    entry.timer.unref?.();
  }

  /**
   * End one session: every reference to the provider dies HERE (process
   * memory only — there is no store to clean because nothing was ever
   * written). Idempotent; safe from the idle timer, DELETE, and shutdown.
   */
  async function endSession(entry, reason) {
    if (!entry || entry.closed) return;
    entry.closed = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    sessions.delete(entry.id);
    const session = entry.session;
    const cleanup = entry.cleanup;
    entry.session = null;
    entry.cleanup = null;
    entry.provider = null; // BYOK credential: dropped, never persisted
    delete entry.provider;
    try {
      await session?.stop?.();
    } catch (err) {
      log?.warn?.(`[facet-session] stop(${entry.id}) failed: ${scrubSecrets(err?.message ?? err)}`);
    }
    try {
      await cleanup?.();
    } catch {
      /* best-effort */
    }
    log?.info?.(`[facet-session] end id=${entry.id} reason=${reason}`);
  }

  async function authenticate(req) {
    let user = null;
    try {
      user = resolveUser(req);
    } catch {
      user = null; // an identity resolver must never turn the door into a 500
    }
    if (user?.email) return { ...user, via: user.via ?? "session" };
    const auth = req.headers.authorization;
    if (typeof auth !== "string" || !auth.startsWith("Bearer wgk-")) return null;
    const key = auth.slice(7).trim();
    if (!key) return null;
    let principal;
    try {
      principal = await verifyCallerKey(key);
    } catch (err) {
      throw Object.assign(
        new Error(err?.message ? `caller-key verification unavailable: ${err.message}` : "caller-key verification unavailable"),
        {
          status: 503,
          code: err?.code === "CALL_KEY_VERIFY_FAILED" ? "CALL_KEY_VERIFY_FAILED" : "AUTH_UNAVAILABLE",
        },
      );
    }
    return principal ? { ...principal, via: "call-key" } : null;
  }

  router.use(
    asyncHandler(async (req, res, next) => {
      const user = await authenticate(req);
      if (!user) return rejectUnauthenticated(req, res);
      req.facetSessionUser = user;
      next();
    }),
  );

  // ── POST /api/session — start ──────────────────────────────────────────────
  router.post(
    "/",
    asyncHandler(async (req, res) => {
      const user = req.facetSessionUser;
      const body = req.body ?? {};
      if (typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ error: "body must be a JSON object", code: "INVALID_BODY" });
      }

      const normalized = normalizeProvider(body.provider);
      if (!normalized.ok) {
        return res.status(400).json({
          error: normalized.error,
          code: normalized.code,
          ...(normalized.missing ? { missing: normalized.missing } : {}),
          // The two ways out, named — never a silent platform substitution.
          ...(normalized.code === "NO_PROVIDER" ? { paths: NO_PROVIDER_HELP } : {}),
        });
      }

      const harnessKey = typeof body.harness === "string" && body.harness.trim() ? body.harness.trim() : harness;
      if (countFor(user.email) >= maxSessionsPerUser) {
        return res.status(429).json({
          error: `session limit reached (${maxSessionsPerUser} live sessions per user)`,
          code: "SESSION_LIMIT_EXCEEDED",
          limit: maxSessionsPerUser,
        });
      }

      const id = crypto.randomUUID();
      let made;
      try {
        made = await factory({ id, harness: harnessKey, provider: normalized.provider, email: user.email });
      } catch (err) {
        const failure = startFailure(err);
        log?.warn?.(`[facet-session] start failed user=${user.email} code=${failure.body.code}: ${scrubSecrets(failure.body.detail ?? failure.body.error, [normalized.provider.apiKey])}`);
        delete failure.body.detail; // never leak upstream internals to the client
        return res.status(failure.status).json(failure.body);
      }

      // Factories may return the kernel session directly (test doubles) or a
      // `{ session, cleanup }` pair (the hosted dsh lane's scratch workspace).
      const session = made?.session ?? made;
      const cleanup = made?.session ? made.cleanup ?? null : null;

      const entry = {
        id,
        email: user.email,
        via: user.via,
        harness: harnessKey,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        provider: normalized.provider,
        session,
        cleanup,
        busy: false,
        closed: false,
        timer: null,
      };
      sessions.set(id, entry);
      armIdle(entry);

      let info = null;
      try {
        info = session?.info?.() ?? null;
      } catch {
        info = null;
      }

      log?.info?.(
        `[facet-session] start id=${id} user=${user.email} via=${user.via} harness=${harnessKey} provider=${JSON.stringify(describeProvider(normalized.provider))}`,
      );

      res.status(201).json({
        id,
        harness: harnessKey,
        provider: info?.provider ?? { kind: "request", api: normalized.provider.api ?? "anthropic", model: normalized.provider.model },
        capabilities: info?.capabilities ?? {},
        hosted: true,
        localEquivalent: "facet chat",
        note: "hosted convenience layer over the kernel session runtime; local `facet chat` is the equivalent open-source path",
      });
    }),
  );

  // ── POST /api/session/:id/turn — one turn over SSE ─────────────────────────
  router.post(
    "/:id/turn",
    asyncHandler(async (req, res) => {
      const user = req.facetSessionUser;
      const entry = sessions.get(req.params.id);
      if (!entry || entry.closed || entry.email !== user.email) {
        return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      }
      if (entry.busy) {
        return res.status(409).json({ error: "a turn is already running on this session", code: "TURN_BUSY" });
      }
      const text = req.body?.text;
      if (typeof text !== "string" || !text.trim()) {
        return res.status(400).json({ error: "text is required", code: "INVALID_TURN" });
      }

      const secret = entry.provider?.apiKey ?? null; // captured for error scrubbing only
      // 线程镜像：用户这一轮原样落 thread（失败不阻断会话——镜像是旁路）。
      if (typeof mirrorTurn === "function") {
        try { await mirrorTurn({ taskId: entry.taskId ?? req.body?.taskId ?? null, sessionId: req.params.id, role: "human", text }); }
        catch (e) { log?.warn?.(`[session] mirror human failed: ${e?.message ?? e}`); }
      }
      entry.busy = true;
      entry.lastUsedAt = Date.now();
      armIdle(entry); // an active session is not idle

      res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders?.();

      let clientGone = false;
      res.on("close", () => {
        clientGone = true;
      });
      const write = (event, data) => {
        if (clientGone || res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
          clientGone = true; /* client already gone */
        }
      };
      const finish = () => {
        if (res.writableEnded) return;
        try {
          res.end();
        } catch {
          /* client already gone */
        }
      };

      try {
        const result = await entry.session.turn(text, {
          onDelta: (piece, reasoning) => write("delta", reasoning ? { text: String(piece ?? ""), reasoning: true } : { text: String(piece ?? "") }),
        });
        // `turnId` is the id the kernel recorded for THIS user turn — the key a
        // fork cut needs. The client keeps its own optimistic ids; without this
        // one the fork button would only ever send an id the server never saw.
        write("done", {
          text: result?.text ?? "",
          stopReason: result?.stopReason ?? "unknown",
          usage: result?.usage ?? null,
          turnId: typeof result?.turnId === "string" ? result.turnId : null,
        });
        // 线程镜像：助手回复原样落 thread（旁路，失败不阻断）。
        if (typeof mirrorTurn === "function") {
          try { await mirrorTurn({ taskId: entry.taskId ?? req.body?.taskId ?? null, sessionId: req.params.id, role: "ai", text: String(result?.text ?? ""), usage: result?.usage ?? null, turnId: result?.turnId ?? null }); }
          catch (e) { log?.warn?.(`[session] mirror ai failed: ${e?.message ?? e}`); }
        }
        finish();
      } catch (err) {
        write("error", {
          code: typeof err?.code === "number" || typeof err?.code === "string" ? err.code : "TURN_FAILED",
          message: scrubSecrets(err?.message ?? err, [secret]),
        });
        finish();
        log?.warn?.(`[facet-session] turn(${entry.id}) failed code=${err?.code ?? "TURN_FAILED"}: ${scrubSecrets(err?.message ?? err, [secret])}`);
      } finally {
        entry.busy = false;
        if (!entry.closed) armIdle(entry);
        finish();
      }
    }),
  );

  // ── POST /api/session/:id/fork — fork session at a turn ──────────────────────
  //
  // conversation-editor-replay 4.1. The source session is READ, never written:
  // the fork gets the history BEFORE the turn, the edited turn as prefill, and
  // the reply it replaces — so a host can render the prefix and the version
  // switch without a second query. An adapter that cannot inject history
  // answers 400 with its own reason (fail-closed, design D1).
  router.post(
    "/:id/fork",
    asyncHandler(async (req, res) => {
      const user = req.facetSessionUser;
      const entry = sessions.get(req.params.id);
      if (!entry || entry.closed || entry.email !== user.email) {
        return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      }
      if (entry.busy) {
        return res.status(409).json({ error: "a turn is already running on this session", code: "TURN_BUSY" });
      }
      const { fromTurnId } = req.body ?? {};
      if (typeof fromTurnId !== "string" || !fromTurnId.trim()) {
        return res.status(400).json({ error: "fromTurnId is required", code: "INVALID_FORK" });
      }

      const session = entry.session;
      if (typeof session.forkSession !== "function") {
        return res.status(400).json({ error: "fork not supported by this session", code: "FORK_UNSUPPORTED" });
      }

      try {
        // The id is ours, not the kernel's: generate it FIRST and hand it to
        // the fork, so the session the kernel builds, the adapter it binds and
        // the route entry all answer to the same id. Minting it afterwards
        // registered a live session under an id it did not know.
        const newId = crypto.randomUUID();
        const result = await session.forkSession(fromTurnId, { sessionId: newId });
        if (!result.ok) {
          // The adapter cannot seed a new session with a history prefix (dsh).
          return res.status(400).json({
            error: "fork not supported by the current harness adapter",
            code: "FORK_ADAPTER_UNSUPPORTED",
            reason: result.reason,
            capability: result.capability,
          });
        }

        const body = projectForkResult({ sessionId: newId, result });
        const newEntry = {
          id: newId,
          email: user.email,
          via: user.via,
          harness: entry.harness,
          createdAt: Date.now(),
          lastUsedAt: Date.now(),
          provider: entry.provider,
          session: result.session,
          cleanup: null,
          busy: false,
          closed: false,
          timer: null,
          forkedFrom: body.lineage.forkedFrom,
        };
        sessions.set(newId, newEntry);
        armIdle(newEntry);

        log?.info?.(`[facet-session] fork id=${newId} from=${entry.id} turn=${fromTurnId} user=${user.email}`);

        // `turns` is the prefix in the conversation-contract shape; `forkedTurn`
        // is what the composer pre-fills; `original` is what the switch shows.
        res.status(201).json(body);
      } catch (err) {
        if (err?.code === "TURN_NOT_FOUND") {
          return res.status(404).json({ error: err.message, code: "TURN_NOT_FOUND", turnId: err.turnId });
        }
        if (err?.code === "SESSION_MISMATCH") {
          return res.status(400).json({ error: err.message, code: "SESSION_MISMATCH" });
        }
        log?.warn?.(`[facet-session] fork(${entry.id}) failed: ${scrubSecrets(err?.message ?? err)}`);
        return res.status(500).json({ error: "fork failed", code: "FORK_FAILED", detail: err?.message ?? String(err) });
      }
    }),
  );

  // ── DELETE /api/session/:id — stop ─────────────────────────────────────────
  router.delete(
    "/:id",
    asyncHandler(async (req, res) => {
      const user = req.facetSessionUser;
      const entry = sessions.get(req.params.id);
      if (!entry || entry.closed || entry.email !== user.email) {
        return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      }
      await endSession(entry, "client");
      res.json({ id: req.params.id, stopped: true });
    }),
  );

  app.use("/api/session", router);

  // Structured failures for the async lane (a bad app token, an unreachable
  // caller-key verifier). Never an HTML stack trace on an API surface.
  app.use("/api/session", (err, _req, res, _next) => {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* already gone */
      }
      return;
    }
    const status = Number(err?.status) || 500;
    const safeMessage =
      status < 500 || err?.code === "CALL_KEY_VERIFY_FAILED" ? err?.message ?? "request failed" : "session service unavailable";
    res.status(status).json({ error: safeMessage, code: err?.code ?? "INTERNAL" });
  });

  // Diagnostics handles only — no provider / secret accessor on purpose.
  return {
    size: () => sessions.size,
    hasProvider: (id) => Boolean(sessions.get(id)?.provider),
    // Shutdown seam: end every live session so no runtime child outlives the
    // process (and every provider dies with its record).
    stopAll: async () => {
      await Promise.allSettled([...sessions.values()].map((entry) => endSession(entry, "shutdown")));
    },
  };
}
