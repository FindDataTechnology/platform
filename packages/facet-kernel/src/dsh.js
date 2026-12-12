// ── dsh built-in harness (facet-kernel-session-runtime 3.1/3.2) ─────────────
//
// The kernel ships the dsh PROFILE (dsh-profile/, a minimal standalone SDK
// tree) and the turn adapter that drives it; the host ships the TRANSPORT
// (a clientFactory that spawns its dsh binary). That split is the design's
// open question answered: what a turn needs to boot is the profile scaffold
// plus a provider route; how the process is spawned stays host policy.
//
// This adapter is deliberately shallow — no pods, presets, parking, budgets,
// asks, or stream bridge. It speaks exactly the adapter contract (start /
// turn / stop / pid / capabilities) and settles a turn on the runtime's idle
// notification, the same shape the host's full DshHarnessAdapter uses.

import { copyFileSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Bundle id of the scaffolded profile (the standalone minimal SDK tree). */
export const DSH_PROFILE_BUNDLE = "@deepseek-ai/dsh-sdk-minimal";
/** Default profile name (the directory under $DSH_HOME/profiles). */
export const DSH_DEFAULT_PROFILE = "facet-kernel";
/** The one provider route the minimal tree registers. */
export const DSH_DEFAULT_PROVIDER = "deepseek-official";
// Per-process session id (see turn()): unique enough to never collide with a
// persisted 'main' from an earlier launch in the same workspace.
export const DSH_DEFAULT_SESSION = `facet-${process.pid}-${Date.now().toString(36)}`;
/** Where the kernel ships its profile scaffold. */
export const DSH_PROFILE_SOURCE = fileURLToPath(new URL("../dsh-profile/", import.meta.url));

const SCAFFOLD_FILES = ["package.json", "cordis.yml", "cordis.patch.yml"];

/**
 * Materialize the scaffold into a DSH home.
 *
 * The host owns the home (per-user / per-cell); this only writes the three
 * files the dsh loader reads and, when `modulesDir` is given, links the
 * installed dsh tree at `profiles/node_modules` so the bundle resolves.
 * Existing files are kept (a host's overlay edits survive); `force` rewrites.
 *
 * @param {{ home: string, name?: string, modulesDir?: string|null, force?: boolean }} options
 * @returns {{ profile: string, home: string, profileDir: string, moduleDir: string|null }}
 */
export function materializeDshProfile({ home, name = DSH_DEFAULT_PROFILE, modulesDir = null, force = false } = {}) {
  if (!home || typeof home !== "string") {
    throw new TypeError("materializeDshProfile requires a string 'home' ($DSH_HOME)");
  }
  if (!name || typeof name !== "string") {
    throw new TypeError("materializeDshProfile requires a string profile 'name'");
  }
  const profileDir = join(home, "profiles", name);
  mkdirSync(profileDir, { recursive: true });
  for (const file of SCAFFOLD_FILES) {
    const target = join(profileDir, file);
    if (force || !existsSync(target)) copyFileSync(join(DSH_PROFILE_SOURCE, file), target);
  }
  let moduleDir = null;
  if (modulesDir) {
    const link = join(home, "profiles", "node_modules");
    moduleDir = link;
    if (!existsSync(link)) {
      mkdirSync(dirname(link), { recursive: true });
      try {
        symlinkSync(modulesDir, link, "dir");
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
    }
  }
  return { profile: name, home, profileDir, moduleDir };
}

/** A dsh runtime that went idle with no assistant text (the silent model-failure shape). */
function emptyTurn() {
  return Object.assign(new Error("turn ended without any assistant output (model unavailable or refused)"), { code: -32005 });
}

function runtimeGone() {
  return Object.assign(new Error("dsh runtime exited mid-turn"), { code: -32002 });
}

export class DshSessionAdapter {
  /**
   * @param {{
   *   key?: string,
   *   spawnSpec: { profile: string, cwd?: string, env?: object, provider?: string, route?: string, model?: string, patchPaths?: string[] },
   *   clientFactory: Function,
   *   log?: object,
   *   turnTimeoutMs?: number,
   * }} options
   */
  constructor({ key = "dsh", spawnSpec, clientFactory = null, log = console, turnTimeoutMs = 120_000 } = {}) {
    this.name = "dsh";
    this.key = key;
    this.spawnSpec = spawnSpec;
    this.clientFactory = clientFactory;
    this.log = log;
    this.turnTimeoutMs = turnTimeoutMs;
    this.client = null;
    this.startResult = null;
    this.activeTurns = 0;
  }

  // Honest and minimal: the tree has no live model switch, no native cancel,
  // no delta bridge (the platform/stream lane is a host bridge), no presets,
  // no co-hosting, no ask lane, no history injection (spike 2026-12-11).
  capabilities() {
    // agent-session-supervisor 4.1: no cancel, no resume, no reset — the kernel
    // dsh adapter has a hard turn timeout and no session store, so the
    // supervisor may only reach `restart` here (planTiers names the skips).
    return { liveModel: false, cancel: false, stream: false, perSessionPreset: false, cohost: false, asks: false, resume: false, reset: false, historyInjection: false };
  }

  // Best-effort runtime process id. The host's client owns the spawn; whatever
  // shape it exposes is accepted, null means "no live runtime" (never a
  // function or a stale handle leaking through).
  pid() {
    const client = this.client;
    if (!client) return null;
    const direct = typeof client.pid === "function" ? client.pid() : client.pid;
    if (Number.isInteger(direct)) return direct;
    const nested = client.proc?.pid ?? client.child?.pid ?? null;
    return Number.isInteger(nested) ? nested : null;
  }

  /**
   * Spawn (via the host's clientFactory) and perform the initialize handshake.
   * A failed handshake closes the just-started runtime — no orphan process.
   */
  async start() {
    if (this.client) return this.startResult;
    const spec = this.spawnSpec ?? {};
    if (!spec.profile || typeof spec.profile !== "string") {
      throw new TypeError("dsh harness requires spawnSpec.profile (materializeDshProfile returns one)");
    }
    if (typeof this.clientFactory !== "function") {
      throw new TypeError("dsh harness requires a host-injected clientFactory (spawn policy stays host-side)");
    }
    const args = ["--profile", spec.profile, ...(spec.patchPaths ?? []).flatMap((p) => ["--patch", p])];
    const client = this.clientFactory({ args, cwd: spec.cwd, env: spec.env ?? {} });
    if (!client) throw new TypeError("dsh clientFactory returned no client");
    client.start();
    const route = spec.route ?? spec.provider ?? DSH_DEFAULT_PROVIDER;
    if (!spec.model || typeof spec.model !== "string") {
      await client.stop?.();
      throw new TypeError("dsh harness requires spawnSpec.model (the initialize route names it)");
    }
    let result;
    try {
      result = await client.initialize({ cwd: spec.cwd, provider: route, model: spec.model });
    } catch (err) {
      // The spawn is already live; closing it here is the difference between
      // a failed cold start and an orphaned runtime.
      try {
        await client.stop?.();
      } catch { /* best-effort — the handshake error is what surfaces */ }
      throw err;
    }
    this.client = client;
    this.startResult = result;
    return result;
  }

  /**
   * One turn: prompt, then settle on this session's idle notification.
   * Settles exactly once; a dead runtime, a timeout, and an empty turn are
   * distinct structured failures (the host error family, same codes).
   *
   * @param {string} sessionId
   * @param {string} text
   * @param {{ onDelta?: Function, timeoutMs?: number }} [options]
   * @returns {Promise<{ text: string, stopReason: string, usage: object|null }>}
   */
  async turn(sessionId, text, { timeoutMs = this.turnTimeoutMs } = {}) {
    if (!this.client) throw new Error("dsh session is not running (call start first)");
    // dsh persists sessions on disk keyed by cwd; a FIXED id collides on the
    // second process in the same workspace ("session 'main' already exists",
    // found live 2026-12-10 — facet chat used to work once per workspace).
    // facet owns cross-run continuity (chat-sessions.json); each dsh process
    // gets its own id so every run starts clean.
    const sid = String(sessionId ?? DSH_DEFAULT_SESSION);
    const sub = this.client.subscribe((notification) => notification?.params?.sessionId === sid);
    this.activeTurns += 1;

    const collected = (async () => {
      let finalText = "";
      let lastUsage = null;
      let turnEnd = null;
      for (;;) {
        let notification;
        try {
          notification = await sub.next();
        } catch {
          throw runtimeGone();
        }
        const params = notification?.params ?? {};
        const ev = params.event;
        const usage = ev?.data?.usage ?? ev?.usage ?? params.usage;
        if (usage && typeof usage === "object") lastUsage = usage;
        if (ev?.type === "assistant/message") {
          const blocks = ev.data?.message?.content;
          if (Array.isArray(blocks)) {
            const t = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
            if (t) finalText = t;
          }
          continue;
        }
        if (ev?.type === "turn/end" && typeof ev.data?.reason?.kind === "string") turnEnd = ev.data.reason.kind;
        if (notification.method !== "session.status" || params.status !== "idle") continue;
        if (!finalText.trim()) throw emptyTurn();
        return {
          text: finalText,
          usage: lastUsage,
          stopReason: turnEnd === null || turnEnd === "completed" ? "complete" : turnEnd,
        };
      }
    })();
    // A rejection must never be unhandled, and the turn must never hang: the
    // prompt write and the collector race, whichever settles first wins.
    collected.catch(() => {});
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`turn timeout after ${timeoutMs}ms`), { code: -32001 })), timeoutMs);
      timer.unref?.();
    });
    const promptOutcome = this.client.prompt(sid, [{ type: "text", text }]);
    try {
      await Promise.race([promptOutcome, collected.catch(() => {}), deadline]);
      return await Promise.race([collected, deadline]);
    } finally {
      clearTimeout(timer);
      this.activeTurns -= 1;
      try { sub.close(); } catch { /* subscription cleanup is best-effort */ }
    }
  }

  /**
   * Conversation fork — BY DESIGN UNSUPPORTED (spike 2026-12-11, see
   * openspec/changes/conversation-editor-replay/notes/).
   *
   * The dsh SDK exposes `prompt(sessionId, blocks)` (queue one user message,
   * creating the session lazily) and `session/resume` (reattach a PERSISTED
   * session). There is no wire method that seeds a NEW session with a history
   * array — `Session.create(id, seed, …)` is internal to the runtime. So a
   * fork here would have to hand the model a prefix it cannot receive.
   *
   * Returns the same structured refusal the kernel reports, so a caller that
   * reaches the adapter directly (or a future adapter with the capability)
   * gets an answer in ONE shape. It never starts a runtime and never returns a
   * context-free session: that would be a fork that silently lost its history.
   */
  async forkSession(_sessionId, _historyPrefix) {
    return { ok: false, reason: "history_injection_not_supported", capability: "historyInjection" };
  }

  /** Release the runtime. Idempotent. */
  async stop() {
    const client = this.client;
    this.client = null;
    this.startResult = null;
    try {
      await client?.stop?.();
    } catch { /* best-effort */ }
  }
}

/**
 * Build the adapter factory a host registers under `"dsh"`:
 *
 *   createKernel({ adapters: { dsh: createDshAdapterFactory({ clientFactory }) } })
 *
 * The clientFactory shape is `({args, cwd, env}) => client`, the client
 * exposing start/initialize/subscribe/prompt/pid/stop — the host's spawn
 * policy, unchanged by the kernel.
 */
export function createDshAdapterFactory({ clientFactory = null, log = console, turnTimeoutMs } = {}) {
  return (options = {}) =>
    new DshSessionAdapter({
      ...options,
      clientFactory: options.clientFactory ?? clientFactory,
      log: options.log ?? log,
      ...(turnTimeoutMs === undefined ? {} : { turnTimeoutMs }),
    });
}
