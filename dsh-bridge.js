// dsh-bridge.js — stdio JSON-RPC bridge to a DeepSeek Harness runtime.
//
// Spawns `dsh --profile <name>` as a child process and drives it through the
// `@deepseek-ai/dsh-sdk-client` HarnessClient, which owns the wire-level
// concerns (spawn, newline-delimited JSON-RPC framing, request/response id
// correlation, notification subscription, the EOF→SIGTERM→SIGKILL close
// ladder). This module adds only what the SDK leaves to the host: process
// lifecycle (spawn on startup, unexpected-exit → restart-with-backoff,
// terminate on shutdown), a health/ready flag, and a single notification pump
// that fans every server notification into the `onEvent` callback. Task 2
// fills `onEvent` with the dsh→WS event-translation map.
//
// The command is `dsh --profile platform` rather than the `dsh-jsonrpc-agent`
// bin: the bin boots a bare cordis.yml and bypasses the profile's
// package.json bundles, so an empty tree exits 0 immediately. The `dsh` CLI
// applies the profile layers (dsh-base + cordis.patch.yml sdk-jsonrpc-server
// row), boots the `agents` service the server plugin injects, and serves
// clean JSON-RPC on stdio with no REPL/banner noise when stdin is a pipe.
//
// dsh is now the sole agent runtime — the pi path was removed in the
// migrate-pi-to-dsh change (no AGENT_RUNTIME branch left to roll back to).

import { HarnessClient, TransportClosedError } from "@deepseek-ai/dsh-sdk-client";
import { dshClientRuntime } from "./lib/dsh-client-launch.js";
import { parseStartupTimeoutLine, MCP_CLIENT_LINE } from "./lib/wake-metrics.js";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { guardProfileRouteExclusivity } from "./lib/profile-route-guard.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
// The one answer to "may this model take this level?" (server/effort-gate.js).
// Every level this bridge dispatches passes through it — constructor's
// initialize handshake, setModel's selection flip, and restart's handshake.
import { effortWasDropped, effectiveEffort } from "./server/effort-gate.js";

// Every child line that must reach the platform log with its server name, even
// when it carries no `mcp-client(` prefix. Live 2026-12-08: `mcp.patch.yml`
// declared 27 servers, the tier log said `deferred 20 server(s) written and
// child restarted (27 total, hot-swap off)`, and eighteen of them vanished from
// the child registry with ZERO child output forwarded — a cordis plugin that
// fails to load/apply/mount names itself (`failed to load …`,
// `plugin … failed`), but the old filter only knew the metrics prefix, so the
// cause was thrown away. Broader than MCP_CLIENT_LINE on purpose; that one
// stays narrow because it also feeds `mcp_timeout_count`.
//
// Exported for the unit test (test/mcp-tier-boot.test.mjs): the forwarding
// decision used to be verifiable only by hand.
export const CHILD_DIAG_LINE = /(mcp-client\(|plugin\s+\S+\s+(failed|error)|failed to (load|apply|mount|start)|already in use|Error:)/i;

// Resolve the dsh runtime command (win-install-smoke 2026-10-08: a packaged
// install ships no global `dsh` on PATH — spawn dsh ENOENT crash-looped the
// backend until the binary entered the dependency closure). Resolution order:
//   1. DSH_BIN env — explicit override, highest precedence.
//   2. Bundled runtime: this file lives at <app>/dsh-bridge.js in ALL layouts
//      (repo tree, asar:false resources/app/), so the sibling
//      node_modules/@deepseek-ai/dsh/lib/bin.js is the packaged binary entry.
//      Run it with process.execPath — under Electron's bundled-Node children
//      that IS the bundled node (server.js is its child), keeping the
//      native-addon ABI story intact and dodging Windows .bin shim issues
//      (no-extension `dsh` is not spawnable there; .cmd shims would be).
//   3. Bare `dsh` — dev machines with the global install.
const BRIDGE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_DSH_ENTRY = path.join(BRIDGE_ROOT, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");

let COMMAND = process.env.DSH_BIN || null;
let COMMAND_ARGS = [];
if (!COMMAND && existsSync(BUNDLED_DSH_ENTRY)) {
  COMMAND = process.execPath;
  COMMAND_ARGS = [BUNDLED_DSH_ENTRY];
} else if (!COMMAND) {
  COMMAND = "dsh";
}
// Which dsh processes are alive that are not `newPid`. Exported for its test:
// the container's /proc is the only evidence that two generations coexisted,
// and a diagnostic nobody can exercise is a diagnostic nobody trusts.
export function foreignDshProcesses(newPid, procDir = "/proc", scope = null) {
  let dirs;
  try { dirs = readdirSync(procDir); } catch { return []; }
  const procs = [];
  for (const entry of dirs) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    let cmdline;
    try { cmdline = readFileSync(path.join(procDir, entry, "cmdline"), "utf8"); } catch { continue; }
    let ppid = null;
    try { ppid = Number(readFileSync(path.join(procDir, entry, "stat"), "utf8").split(") ")[1].split(" ")[1]); } catch { /* unreadable */ }
    procs.push({ pid, ppid, cmdline });
  }
  const found = [];
  for (const p of procs) {
    if (p.pid === newPid || !/dsh\/lib\/bin\.js/.test(p.cmdline)) continue;
    if (scope && !p.cmdline.includes(scope)) continue;
    // How many children it still holds, and whether any is a non-dsh process —
    // those are the MCP stdio servers it spawned. That count, not the number of
    // stray dsh, is what says whether a leaked generation still owns channels.
    const children = procs.filter((c) => c.ppid === p.pid);
    const stdioServers = children.filter((c) => !/dsh\/lib\/bin\.js/.test(c.cmdline)).length;
    // ppid 1 means it was orphaned — exactly the leak that matters.
    found.push({ pid: p.pid, ppid: p.ppid, stdioServers });
  }
  return found;
}

// /proc stat reader for one pid: {ppid, pgid}. Null when /proc is absent
// (macOS/Windows) or the process vanished — callers degrade to the liveness
// kill below, which needs no /proc.
function procInfo(pid, procDir) {
  try {
    const stat = readFileSync(path.join(procDir, String(pid), "stat"), "utf8");
    const rest = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
    return { ppid: Number(rest[1]), pgid: Number(rest[2]) };
  } catch {
    return null;
  }
}

// The pid plus every process it currently owns — for a dsh, its MCP stdio
// servers are these children. Empty off Linux (/proc absent).
export function descendantPids(rootPid, procDir = "/proc") {
  const childrenOf = new Map();
  let dirs;
  try { dirs = readdirSync(procDir); } catch { return []; }
  for (const entry of dirs) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === rootPid) continue;
    const info = procInfo(pid, procDir);
    if (!info) continue;
    if (!childrenOf.has(info.ppid)) childrenOf.set(info.ppid, []);
    childrenOf.get(info.ppid).push(pid);
  }
  const out = [rootPid];
  const queue = [rootPid];
  while (queue.length) {
    for (const c of childrenOf.get(queue.shift()) ?? []) { out.push(c); queue.push(c); }
  }
  return out;
}

// Live, not "a signal was sent". Node's `child.killed` flips true the moment
// kill() is called — even if the process never exits — which is exactly why the
// old shutddown path skipped SIGKILL when it was most needed.
function alive(pid, kill) {
  try { kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

async function waitGone(pids, ms, pollMs, kill) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pids.some((p) => alive(p, kill))) return;
    await sleep(pollMs);
  }
}

/**
 * Kill a dsh AND the MCP stdio servers it owns. `client.close()` can RESOLVE
 * while the OS process is still alive, so a restart's predecessor survives and
 * keeps holding the stdio channels — the next generation then registers none of
 * its servers (`unregistered_mcp=N`, 2026-12-04 production). `known` is the tree
 * captured BEFORE close: a dying dsh's children reparent to 1 and lose their
 * ppid link, so they must be remembered to be reaped. Kills by liveness and
 * escalates TERM→KILL; a group kill is used when the root is its own leader.
 */
export async function reapProcessTree(rootPid, {
  known = [], procDir = "/proc", kill = process.kill,
  termMs = 1500, killMs = 2500, pollMs = 50,
} = {}) {
  const targets = new Set(
    [rootPid, ...known, ...descendantPids(rootPid, procDir)].filter((p) => alive(p, kill)),
  );
  if (!targets.size) return { survived: [] };
  const pgid = procInfo(rootPid, procDir)?.pgid;
  const groupKill = (sig) => {
    if (pgid && pgid === rootPid) { try { kill(-rootPid, sig); } catch { /* not a leader */ } }
  };
  groupKill("SIGTERM");
  for (const p of targets) { try { kill(p, "SIGTERM"); } catch { /* gone */ } }
  await waitGone([...targets], termMs, pollMs, kill);
  for (const p of descendantPids(rootPid, procDir)) if (alive(p, kill)) targets.add(p);
  const still = [...targets].filter((p) => alive(p, kill));
  if (still.length) {
    groupKill("SIGKILL");
    for (const p of still) { try { kill(p, "SIGKILL"); } catch { /* gone */ } }
    await waitGone(still, killMs, pollMs, kill);
  }
  return { survived: [...targets].filter((p) => alive(p, kill)) };
}

const PROFILE = process.env.DSH_PROFILE || "platform";
const REQUEST_TIMEOUT_MS = Number(process.env.DSH_REQUEST_TIMEOUT_MS) || 60_000;
const SHUTDOWN_TIMEOUT_MS = 5000;
// Backoff ceiling for restart-with-backoff (exponential, capped at 30s).
const MAX_RESTARTS = Number(process.env.DSH_MAX_RESTARTS) || 5;
// RACE: llm-pi-ai registers the volces adapter asynchronously via
// ctx.inject(["settings"]), which fires only AFTER the settings-file provider
// loads+publishes settings.yaml. An initialize arriving before that injection
// → "no adapter registered for provider X". Retry with a short backoff until
// the adapter registers (or this ceiling is hit). 20×500ms = 10s ceiling.
const INIT_RETRIES = Number(process.env.DSH_INIT_RETRIES) || 20;
// Per-attempt bound on the initialize handshake. NOT the SDK's 10s default:
// measured 2026-11-14, a cold e2e spawn (nine patch files, loaded host) needs
// longer than 10s and the whole cell then boots "without the agent runtime"
// ("agent init failed — initialize timed out after 10000ms"). 30s is ~5× the
// measured steady-state spawn (1.2–6.0s) while the spawn budget below still
// bounds the whole thing, so a wedged child cannot hold the bridge either.
const INIT_TIMEOUT_MS = Number(process.env.DSH_INIT_TIMEOUT_MS) || 30_000;
// A spawn is bounded in TOTAL wall time, not only per attempt. The ladder above
// retries the "no adapter" race INIT_RETRIES times (≈210s at 10s a handshake),
// and `restart()` holds `#restarting` for the whole spawn — so one unlucky
// ladder makes every later restart answer "already in progress" while
// `isReady()` stays false. That is the "No agent modes are available in this
// deployment" state (2026-11-14 e2e: focus-overlay:174, pack-agent-scoping:144;
// openspec/changes/fix-catalog-preset-roster-convergence task 5). Past this
// budget the child is abandoned — closed, reported as a FAILURE — so the
// caller's bounded retry gets a turn instead of the bridge wedging for minutes.
const SPAWN_BUDGET_MS = Number(process.env.DSH_SPAWN_BUDGET_MS) || 45_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The --patch flag list, in load order: an absent path (no MCP servers, no
// skills dir, an unresolvable preset root) simply omits its flag, which is what
// makes every overlay additive and individually optional. The preset overlay
// MUST come before the MCP overlay — the preset bridge's plugin start installs
// the registration-time tool-scope shadow (add-tool-scope-register-shadow),
// which misses dsh-mcp-client's first generation if it loads first — and the
// row-swapping overlays MUST come after the row they disable: permissions after
// presets (swaps the preset bridge), user-questions after permissions (swaps
// that row), plugin-supply after user-questions (swaps THAT row). The
// insert-only overlays (tool-search, chart-bind, save-library) touch no
// existing row. Mirrors agent-runner/compose.js's ordering.
export function patchArgs(paths = {}) {
  const order = [
    paths.presetsPatchPath,
    paths.mcpPatchPath,
    paths.skillsPatchPath,
    paths.permissionsPatchPath,
    paths.toolSearchPatchPath,
    paths.chartBindPatchPath,
    paths.userQuestionsPatchPath,
    paths.pluginSupplyPatchPath,
    paths.saveLibraryPatchPath,
    paths.costAttributionPatchPath,
  ];
  return order.filter(Boolean).flatMap((p) => ["--patch", p]);
}

// Classify a `preset/set` failure (add-cell-session-persona D2): the
// live-session refusal is a CONTRACT, not a string coincidence — the presets
// patch bridge's spec (dsh-runtime-bridge, "Per-session preset selection parks
// until the session exists") pins the "persona is creation-time composition"
// wording, so matching it is contract-backed. An UNMATCHED error must never be
// misread as a refusal: it returns refused:false and the caller takes the
// legacy restart fallback with the error recorded.
export function classifyPresetSetError(err) {
  const msg = String(err?.message ?? err ?? "");
  if (/persona is creation-time composition|already has a live agent/i.test(msg)) {
    return { refused: true };
  }
  return { refused: false, error: err instanceof Error ? err : new Error(msg || "preset/set failed") };
}

// Gate a level against the LANDED model before it can leave the process.
// `undefined` means "no opinion" (keep / inherit); null and "" mean an explicit
// clear; anything else must be declared by the target model.
// `declaredEffortsFor(modelId)` is injected by the host (it owns the catalog);
// without it no level is trusted — "unknown" is never permission.
export function gateEffort({ level, model, provider = "?", declaredEffortsFor = null } = {}) {
  if (level === undefined) return { level: undefined, dropped: false };
  if (level === null || level === "") return { level: null, dropped: false };
  const declared = typeof declaredEffortsFor === "function" && model ? declaredEffortsFor(model) : null;
  const capability = { reasoningEfforts: declared };
  const gated = effectiveEffort(String(level), capability);
  const dropped = gated === null && effortWasDropped(String(level), capability);
  if (dropped) {
    console.warn(`[dsh-bridge] thinking level "${level}" is not declared by ${provider}/${model} — dropped (never sent)`);
  }
  return { level: gated, dropped };
}

export class DshBridge {
  #client = null;
  #subscription = null;
  #ready = false;
  // Servers whose startup budget ran out during this spawn's handshake.
  #startupTimeoutServers = new Set();
  #shuttingDown = false;
  #restarts = 0;
  #onEvent = () => {};
  // Host-injected capability answer: modelId → declared level list. The host
  // owns the catalog; the bridge only asks.
  #declaredEffortsFor = null;
  #provider;
  #model;
  #effort;
  #cwd;
  #mcpPatchPath;
  // The bytes the CURRENT child read from #mcpPatchPath at spawn (null when
  // booted without a patch). dshUpdateMcp compares these against the file on
  // disk: path equality alone cannot tell "child loaded this patch" from
  // "child was spawned with older bytes and never hot-swapped".
  #mcpPatchBytes = null;
  #skillsPatchPath;
  #presetsPatchPath;
  #permissionsPatchPath;
  #toolSearchPatchPath;
  #chartBindPatchPath;
  #userQuestionsPatchPath;
  #pluginSupplyPatchPath;
  #saveLibraryPatchPath;
  #costAttributionPatchPath;
  // The profile's own patch layer (cordis.patch.yml), passed in by the caller
  // that owns the profile. The bridge never resolves DSH_HOME itself: importing
  // dsh-profile here would freeze its module-level path constants earlier in
  // the graph (the env-freeze incident) and add a second reader of one path.
  #profilePatchPath;
  #agentPreset;
  #env;
  // Preset roster cache, per child generation: null until the first successful
  // `presets/list` of the current child, cleared on every (re)spawn so a
  // restart (which may carry a different profile composition) re-reads it.
  #presetCache = null;
  // Sessions whose persona was PARKED on this child generation
  // (add-cell-session-persona): sessionId → presetId, recorded after a
  // successful `preset/set`. Same generation discipline as #presetCache —
  // a (re)spawn empties it, because the new child holds no live agents and
  // every persisted session composes from a fresh park (or the runtime
  // default) at its next prompt. `deleteSession` drops the entry with the
  // session (fleet rounds rotate child ids, so stale entries are pure noise).
  #preparedPresets = new Map();
  // True while a restart() is in flight (shutdown → spawn → initialize). A
  // second restart (e.g. a set_model WS call arriving mid-restart) is rejected
  // with a restart-in-progress error rather than racing the spawn ladder.
  #restarting = false;
  // When the in-flight restart started (ms epoch, 0 = none). Only used to say
  // HOW LONG the blocking restart has been running: "already in progress" alone
  // reads like a collision, and a 3-minute-old one is a wedged spawn instead.
  #restartingSince = 0;
  #generation = 0;
  // Single-flight spawn + lifecycle epoch (2026-12-25):
  // start() used to call #spawn() unconditionally whenever `#client` was not
  // assigned yet — but `#client` is assigned only AFTER the 30s initialize
  // handshake. Concurrent callers (boot retry, profile/MCP restart, route
  // wake) therefore each spawned another dsh; close() on the abandoned one
  // could hang, leaving 8-10 live dsh (~250MB each) under one cell until the
  // host OOM'd. Every spawn is now owned by one promise; shutdown bumps the
  // epoch so a half-initialized child aborts and is reaped instead of leaking
  // into the next generation.
  #startPromise = null;
  #restartPromise = null;
  #lifecycleEpoch = 0;

  constructor({ onEvent, provider, model, effort, declaredEffortsFor = null, cwd, mcpPatchPath, skillsPatchPath, presetsPatchPath, permissionsPatchPath, toolSearchPatchPath, chartBindPatchPath, userQuestionsPatchPath, pluginSupplyPatchPath, saveLibraryPatchPath, costAttributionPatchPath, profilePatchPath, agentPreset, env } = {}) {
    if (onEvent) this.#onEvent = onEvent;
    this.#provider = provider || "deepseek-official";
    this.#model = model || "deepseek-v4-flash";
    // Thinking depth baked into the initialize handshake (add-agent-config-
    // dims): runtimes without the live model/set RPC can only take the effort
    // at initialize, so it must survive restarts like provider/model do.
    //
    // It is GATED here, not just at the call sites: a level the model does not
    // declare never reaches the child, and a dropped one becomes an explicit
    // clear instead of "inherit" (inherit is what silently kept a stale level
    // on a route whose default used to carry it).
    if (typeof declaredEffortsFor === "function") this.#declaredEffortsFor = declaredEffortsFor;
    this.#effort = this.#gateEffort(effort, this.#model);
    this.#cwd = cwd || process.cwd();
    this.#mcpPatchPath = mcpPatchPath || null;
    this.#skillsPatchPath = skillsPatchPath || null;
    this.#presetsPatchPath = presetsPatchPath || null;
    this.#permissionsPatchPath = permissionsPatchPath || null;
    this.#toolSearchPatchPath = toolSearchPatchPath || null;
    this.#chartBindPatchPath = chartBindPatchPath || null;
    this.#userQuestionsPatchPath = userQuestionsPatchPath || null;
    this.#pluginSupplyPatchPath = pluginSupplyPatchPath || null;
    this.#saveLibraryPatchPath = saveLibraryPatchPath || null;
    this.#costAttributionPatchPath = costAttributionPatchPath || null;
    this.#profilePatchPath = profilePatchPath || null;
    this.#agentPreset = agentPreset || null;
    // When provided, the dsh child is spawned with this env instead of the
    // inherited process env — used to scrub upstream API keys (LLM_API_KEY /
    // LITELLM_API_KEY) so dsh-credentials-local's .credentials.yaml is the
    // winning resolution layer and a rotated key reaches the next request
    // without a restart (design D3). The parent keeps its own process.env copy
    // for its server-side consumers (documents RAG, LiteLLM cookie login).
    this.#env = env;
  }

  // Spawn the runtime, perform the initialize handshake, subscribe to
  // notifications, and start the fan-out pump. Idempotent while live, and
  // single-flight while a spawn is already in flight.
  async start() {
    if (this.#client && this.#ready) return;
    // A crash-restart or explicit restart owns the lifecycle. Wait for it
    // rather than racing a second #spawn() beside it (same leak shape as the
    // old boot-retry collision).
    if (this.#restarting) {
      if (this.#restartPromise) { try { await this.#restartPromise; } catch { /* caller retries */ } }
      if (this.#client && this.#ready) return;
      if (this.#restarting) throw new Error("dsh restart already in progress");
    }
    if (this.#startPromise) return this.#startPromise;
    let p;
    p = (async () => {
      try {
        return await this.#spawn();
      } finally {
        if (this.#startPromise === p) this.#startPromise = null;
      }
    })();
    this.#startPromise = p;
    return p;
  }

  // Bounded close + liveness-based reap for ONE client. close() resolving (or
  // hanging until timeout) does not prove the OS process exited; the old
  // catch block only awaited close(), so a wedged child stayed behind while
  // the next spawn started a second generation beside it.
  async #closeClientBounded(client, label = "close") {
    if (!client) return;
    const pid = client.child?.pid ?? null;
    const known = pid ? descendantPids(pid) : [];
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), SHUTDOWN_TIMEOUT_MS); });
    try {
      const outcome = await Promise.race([
        Promise.resolve().then(() => client.close()).then(() => "closed"),
        deadline,
      ]);
      if (outcome === "timeout") console.error(`[dsh-bridge] ${label} exceeded ${SHUTDOWN_TIMEOUT_MS}ms (pid=${pid ?? "?"})`);
    } catch (e) {
      console.error(`[dsh-bridge] ${label} error (pid=${pid ?? "?"}):`, e?.message || e);
    } finally {
      clearTimeout(timer);
    }
    if (pid) {
      const { survived } = await reapProcessTree(pid, { known });
      if (survived.length) console.error(`[dsh-bridge] leaked dsh pid(s) survived SIGKILL: ${survived.join(",")}`);
    }
  }

  // ── Live runtime control (live-runtime-control) ────────────────────────────
  // Custom bridge RPCs over the same stdio transport. `#liveMethods` is probed
  // once per spawn via platform/capabilities; an older child (template without
  // the methods) answers unknown-method and the set stays empty — callers then
  // keep the legacy restart-based behavior.
  #liveMethods = new Set();

  hasLiveMethod(method) {
    return this.#liveMethods.has(method);
  }

  async #probeLiveMethods(client, timeoutMs) {
    this.#liveMethods = new Set();
    try {
      const res = await client.request("platform/capabilities", undefined, timeoutMs);
      if (Array.isArray(res?.methods)) {
        for (const m of res.methods) if (typeof m === "string") this.#liveMethods.add(m);
      }
    } catch {
      /* older child — empty set is the degradation signal */
    }
  }

  // One choke point for every level this bridge bakes or dispatches.
  #gateEffort(level, model) {
    const { level: gated } = gateEffort({
      level,
      model: model || this.#model,
      provider: this.#provider,
      declaredEffortsFor: this.#declaredEffortsFor,
    });
    return gated === undefined ? undefined : gated;
  }

  // Flip the live model selection. `effort`: undefined = keep the selection's
  // current level, null = clear to the provider default, string = the level.
  // `sessionId` optional — omitted means process defaults for new sessions.
  async setModel({ provider, model, effort = undefined, declaredEfforts = null, sessionId = undefined }) {
    this.#requireReady();
    // The caller's declaration for the TARGET wins; otherwise ask the host.
    const gated = gateEffort({
      level: effort,
      model,
      provider,
      declaredEffortsFor: declaredEfforts
        ? () => declaredEfforts
        : this.#declaredEffortsFor,
    });
    // A level the target does not declare leaves as an explicit CLEAR — sending
    // it is the live failure this gate exists for, and "leave it alone" would
    // silently keep whatever the previous model had.
    const effective = gated.level === undefined ? undefined : (gated.level ?? "");
    // Cached through the SAME choke point as the other two paths: a second,
    // ungated assignment is how a bypass appears later.
    if (effective !== undefined) this.#effort = this.#gateEffort(gated.level ?? null, model);
    return this.#client.request("model/set", {
      provider,
      model,
      ...(effective !== undefined ? { reasoningEffort: effective } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
  }

  // Abort a session's active turn natively (agent.cancel). The turn's close
  // still surfaces through the session.status idle → finishTurn path.
  async cancelSession(sessionId) {
    this.#requireReady();
    return this.#client.request("session/cancel", { sessionId });
  }

  // Flip a per-session MCP server gate (default-closed set declared at
  // initialize). Takes effect on the next tool call — no restart.
  async setToolGate({ sessionId, server, enabled }) {
    this.#requireReady();
    return this.#client.request("tools/set", { sessionId, server, enabled });
  }

  // Read-only introspection of what this child can actually call
  // (`debug/toolRegistry`, added 2026-12-03). The registry lives in the child
  // and is reachable from nowhere else — the bridge taps stderr only during
  // the handshake and the SDK exposes no registry RPC — so a server that is
  // healthy at every probeable layer yet reports "server is disconnected"
  // could not be explained. `filter` narrows the returned names by substring.
  async toolRegistry({ filter = "" } = {}) {
    this.#requireReady();
    return this.#client.request("debug/toolRegistry", { filter });
  }

  // Whether this child generation accepts `preset/set` reads through the
  // existing hasLiveMethod("preset/set") probe — callers take the legacy
  // restart path when it answers false (add-cell-session-persona D2).

  // The preset this child generation already has parked for the session
  // (null = not parked here). The turn executor consults this before
  // prompting so a bound session is parked once per generation, not per turn.
  preparedPreset(sessionId) {
    return this.#preparedPresets.get(sessionId) ?? null;
  }

  // Every preset currently parked/live on this child generation, deduped. The
  // scoped MCP composition unions their private server sets, so one session's
  // preset switch never clobbers another live session's servers
  // (cell-mcp-scoped-isolation D4).
  activePresetIds() {
    return [...new Set(this.#preparedPresets.values())];
  }

  // Park a per-session persona (add-cell-session-persona): parked-only
  // upstream — the composition mounts when the session is lazily created or
  // resumed; a LIVE session refuses with the contract message. A successful
  // park records the generation-local entry; a refusal must NOT (the live
  // session keeps its own composition and the caller falls back).
  async setPreset({ sessionId, presetId }) {
    this.#requireReady();
    await this.#client.request("preset/set", { sessionId, presetId });
    this.#preparedPresets.set(sessionId, presetId);
    return true;
  }

  // Live blank-session persona swap (persona-live-via-scoped-skills D6): the
  // bridge composes `preset/select` → agentPresets.select (in-place recompose,
  // no restart) when the session's agent is live and blank, or parks it when
  // not created yet. A non-blank session rejects with `agent-preset/locked`
  // (the framework guard) — the caller surfaces it, never restarts.
  async selectPreset({ sessionId, presetId }) {
    this.#requireReady();
    const res = await this.#client.request("preset/select", { sessionId, presetId });
    this.#preparedPresets.set(sessionId, presetId);
    return res;
  }

  async #spawn() {
    const epoch = this.#lifecycleEpoch;
    this.#startupTimeoutServers = new Set();
    // Route exclusivity at boot (harden-plugin-supply-gates D5, fail closed):
    // the write path already refuses to COMPOSE a foreign model route, but the
    // patch file is also hand-editable, so assert on what is on disk before the
    // child starts. A profile that routes models outside the platform loses the
    // 萬星词元 lane AND the metering lane — a half-working boot is worse than a
    // loud failure, so this throws and the caller sees a failed start.
    //
    // Scope, stated honestly: this inspects the profile's patch layer, which is
    // the whole composition the platform owns. Entries a bundle contributes
    // from its own package are not visible here; that half is covered by the
    // supply whitelist's contribution classes.
    this.#assertProfileRouteExclusivity();

    // Build CLI args: profile + optional patch overlays (dsh-profile generators).
    // The flag order is load-bearing (see patchArgs).
    const args = [...COMMAND_ARGS, "--profile", PROFILE, ...patchArgs(this.#patchPaths())];
    // Which provider/model this generation was spawned with: a restart carries
    // the values current at spawn time, and a wrong one here is the difference
    // between a working turn and "no API key for provider route" — worth one
    // line in the log rather than a debugging session.
    const startedAt = Date.now();
    const budgetMs = SPAWN_BUDGET_MS;
    const remaining = () => budgetMs - (Date.now() - startedAt);
    console.log(`[dsh-bridge] spawn generation=${this.#generation} provider=${this.#provider} model=${this.#model} cwd=${this.#cwd} budget=${budgetMs}ms`);
    const client = new HarnessClient(
      {},
      dshClientRuntime({
        command: COMMAND,
        args,
        cwd: this.#cwd,
        env: this.#env,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
        initializeTimeoutMs: INIT_TIMEOUT_MS,
      }),
    );
    // Snapshot the bytes the child is about to load. HMR dedupes by content,
    // so a patch rewritten before this spawn but never hot-swapped into the
    // previous child leaves that child stale even though the path matches;
    // dshUpdateMcp needs this snapshot to decide restart vs settle.
    this.#mcpPatchBytes = null;
    if (this.#mcpPatchPath) {
      try { this.#mcpPatchBytes = readFileSync(this.#mcpPatchPath, "utf8"); } catch { /* no patch yet */ }
    }
    client.start();
    // `shutdown()` bounds its wait, but a leaked generation can still survive
    // (SIGKILL raced, or the old child finished shutting down after we moved
    // on). Surface it here rather than silently stacking a second dsh on the
    // same cell: two live generations fight over the stdio children of the
    // first, and the loser's servers report disconnected with no other symptom.
    this.#warnOnLiveGenerations(client.child?.pid ?? null);
    // Broader probe than MCP_CLIENT_LINE (which stays the narrow metrics prefix
    // `mcp-client(`): declared servers whose cordis plugin never even reaches a
    // connect attempt fail at mount time and their line carries no prefix. See
    // CHILD_DIAG_LINE's declaration for the live 2026-12-08 shape.
    // Startup timeouts surface only on the child's stderr (`mcp-client(<name>):
    // connection attempt failed: … timed out`); the SDK captures that stream
    // privately. Tap it for the child's whole life: during the handshake it
    // feeds `mcp_timeout_count`, and always it forwards those lines to the
    // platform log — dropping them after ready is why a server could sit
    // disconnected all day with its own explanation discarded.
    // shortcut: reads HarnessClient's non-public `child`; replace when the SDK
    // exposes a stderr event.
    client.child?.stderr?.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        // Forwarded for the child's whole life, not just the handshake. After
        // `#ready` these lines used to be dropped, so a server could sit
        // disconnected for hours with every cause it logged thrown away.
        if (MCP_CLIENT_LINE.test(line)) console.log(`[dsh-bridge] mcp-client: ${line.trim()}`);
        else if (CHILD_DIAG_LINE.test(line)) console.log(`[dsh-bridge] child: ${line.trim()}`);
        if (this.#ready) continue;
        const server = parseStartupTimeoutLine(line);
        if (server) this.#startupTimeoutServers.add(server);
      }
    });
    // The client's diagnostics do not all land on stderr — some go through its
    // logger, whose stream is the child's stdout. A lazy listener cannot steal
    // bytes from the JSON-RPC stream, and the filter means protocol frames are
    // scanned but never printed.
    client.child?.stdout?.on("data", (chunk) => {
      const text = String(chunk);
      if (!MCP_CLIENT_LINE.test(text) && !CHILD_DIAG_LINE.test(text)) return;
      for (const line of text.split("\n")) {
        if (MCP_CLIENT_LINE.test(line)) console.log(`[dsh-bridge] mcp-client: ${line.trim()}`);
        else if (CHILD_DIAG_LINE.test(line)) console.log(`[dsh-bridge] child: ${line.trim()}`);
      }
    });
    const tSpawned = Date.now() - startedAt;
    console.log(`[dsh-bridge] child process spawned at +${tSpawned}ms generation=${this.#generation}`);
    // Retry the initialize handshake — it may race the async adapter
    // registration (see INIT_RETRIES). Only the "no adapter" race is retried;
    // other failures throw immediately. The deepseek-official fallback path
    // (no provider route needed) never races.
    //
    // The ladder also stops when the wall budget is spent: a child that has not
    // taken the handshake by then is abandoned rather than retried, because
    // keeping `#restarting` true is what blocks every later restart.
    let res;
    let abandoned = false;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          res = await client.initialize({
            cwd: this.#cwd,
            provider: this.#provider,
            model: this.#model,
            ...(this.#effort ? { reasoningEffort: this.#effort } : {}),
            ...(this.#agentPreset ? { agentPreset: this.#agentPreset } : {}),
            // Session-gated MCP servers (live-runtime-control): default-closed
            // per-session servers the child's tools/set gate enforces.
            sessionGatedMcp: ["websearch"],
          });
          // Cold-boot phase split: process-start (spawn→+Xms above) vs the
          // handshake (child profile load + MCP connect + tool catalog). The
          // handshake is where the ~20s goes; this names it per boot.
          console.log(
            `[dsh-bridge] initialize ack at +${Date.now() - startedAt}ms ` +
              `(process-start ${tSpawned}ms, handshake ${Date.now() - startedAt - tSpawned}ms)`,
          );
          break;
        } catch (e) {
          const race = /no adapter registered for provider/.test(e?.message || "");
          if (!race || attempt >= INIT_RETRIES) throw e;
          if (remaining() <= 0) {
            abandoned = true;
            throw new Error(
              `dsh spawn abandoned after ${Date.now() - startedAt}ms (budget ${budgetMs}ms): ${e?.message || e}`,
            );
          }
          if (attempt === 0)
            console.warn(`[dsh-bridge] initialize racing adapter registration; retrying...`);
          await sleep(500);
        }
      }
      if (epoch !== this.#lifecycleEpoch || this.#shuttingDown) {
        await this.#closeClientBounded(client, "superseded spawn cleanup");
        throw new Error("dsh spawn superseded by shutdown");
      }
      // Best-effort capability probe — its own request must not outlive the
      // budget either (one wedged child would hold the restart open on it).
      await this.#probeLiveMethods(client, Math.min(REQUEST_TIMEOUT_MS, Math.max(1, remaining())));
    } catch (e) {
      // Whatever the failure, this child must not be left running: an unclosed
      // half-initialized process keeps a lock on the profile/dsh home and the
      // next spawn races it. Closing is bounded inside the client (protocol
      // shutdown → EOF → SIGTERM → SIGKILL).
      if (abandoned) {
        console.error(
          `[dsh-bridge] spawn ABANDONED after ${Date.now() - startedAt}ms (budget ${budgetMs}ms) — closing the child so the next restart can run (this is a timeout, NOT a restart collision)`,
        );
      }
      await this.#closeClientBounded(client, "spawn cleanup");
      throw e;
    }
    // shutdown()/restart() may have run while this child was handshaking:
    // #client was still null then, so shutdown could not close it. Abort here
    // or the stale generation would be assigned as live beside the new one.
    if (epoch !== this.#lifecycleEpoch || this.#shuttingDown) {
      await this.#closeClientBounded(client, "superseded spawn cleanup");
      throw new Error("dsh spawn superseded by shutdown");
    }

    this.#client = client;
    this.#ready = true;
    // Fresh child = fresh roster: the preset cache is per generation.
    this.#presetCache = null;
    // Fresh child = no live agents: every prepared-park entry died with the
    // old process; the next prompt re-parks (or composes the runtime default).
    this.#preparedPresets.clear();
    this.#subscription = client.subscribe();
    const generation = ++this.#generation;
    this.#pump(generation);
    // Spawn duration on the ready line: the budget above is a guess until this
    // number is measured on a loaded host, and a rollout that starts logging
    // 20s+ here is the evidence that the budget needs raising (or that the
    // adapter race is back).
    console.log(`[dsh-bridge] ready generation=${generation} in ${Date.now() - startedAt}ms`);
    try { this.#onEvent({ method: "bridge.ready", params: {} }); } catch { /* host callback best-effort */ }
    return res;
  }

  // The agent-preset roster the running child composes (`presets/list` on the
  // preset bridge). Cached per child generation — the roster only changes when
  // the child (or a preset file on disk) does, and a restart clears it. An
  // empty array also covers a deployment that composes no roster: the bridge
  // answers `[]` and callers render no picker.
  async listPresets() {
    this.#requireReady();
    if (!this.#presetCache) {
      this.#presetCache = await this.#client.request("presets/list", {});
    }
    return this.#presetCache;
  }

  // The permission preset roster + the session's effective preset
  // (`permissions/list` on the permission bridge). Deliberately NOT cached:
  // unlike the static preset roster, the payload carries the live `current`,
  // and every call is a rare, user-triggered refresh. After a restart the
  // fresh child answers with the deployment default — the honest post-restart
  // value the strip should show.
  async listPermissionPresets(sessionId) {
    this.#requireReady();
    return this.#client.request("permissions/list", sessionId ? { sessionId } : {});
  }

  // Switch the live session's permission preset (`permissions/set`). No child
  // restart — the runtime appends the durable `permission/preset` session
  // event and writes the sandbox/approval knobs; the event flows back through
  // the pump so every client corrects its view.
  async setPermissionPreset(sessionId, name) {
    this.#requireReady();
    return this.#client.request("permissions/set", { sessionId, name });
  }

  // Read the profile's whitelisted dsh bundle roster (`plugins/list`,
  // add-dsh-plugin-supply). The bridge answers an empty roster when the
  // deployment composes no plugin-manager service — the Plugins section then
  // renders "no bundles supplied" rather than erroring.
  async listPluginBundles() {
    this.#requireReady();
    return this.#client.request("plugins/list", {});
  }

  // Toggle one bundle LAYER (`plugins/set_enabled`). The child writes through
  // the plugin-manager service's own semantics (profile manifest bundles-list
  // edit + reload) and reports `application`: "applied" when the HMR reload
  // reconciled the live composition in place, "restart-required" when no HMR
  // is present (the caller then restarts this bridge through restart()), and
  // "failed"/"cancelled" with an error otherwise. Unknown bundles and
  // version-gate refusals throw → JSON-RPC error to the caller.
  async setPluginBundleEnabled(name, enabled) {
    this.#requireReady();
    return this.#client.request("plugins/set_enabled", { name, enabled });
  }

  // Drain notifications until the runtime dies; a rejection (TransportClosed)
  // from subscription.next() is the exit signal — HarnessClient fails all
  // subscriptions when the child exits.
  async #pump(generation) {
    while (generation === this.#generation && this.#client && this.#ready) {
      let notif;
      try {
        notif = await this.#subscription.next();
      } catch {
        if (generation !== this.#generation || this.#shuttingDown) return;
        // Child died mid-pump. Signal the host so a turn in flight is aborted
        // (error + done) rather than wedging on isStreaming=true; then restart.
        try { this.#onEvent({ method: "_bridge_crash", params: {} }); } catch {}
        await this.#onExit();
        return;
      }
      if (generation !== this.#generation) return;
      try {
        this.#onEvent(notif);
      } catch (e) {
        console.error("[dsh-bridge] onEvent error:", e?.message || e);
      }
    }
  }

  // Unexpected-exit → restart-with-backoff (exponential, 30s ceiling, max
  // retries). Reset on a successful re-init. No-op during shutdown.
  async #onExit() {
    this.#ready = false;
    this.#client = null;
    if (this.#shuttingDown || this.#restarting) return;
    // Own unexpected-exit recovery so an explicit restart cannot race the
    // backoff ladder (or two pump exits cannot start two ladders).
    this.#restarting = true;
    this.#restartingSince = Date.now();
    const run = (async () => {
      try {
        // Signal the host so an in-flight turn (isStreaming wedged true) gets
        // error+done and the UI unwedges; the runtime is gone and won't emit
        // session.status idle itself. (Task 2.4 child-crash-mid-turn)
        try { this.#onEvent({ method: "bridge.exit" }); } catch { /* host callback best-effort */ }
        while (this.#restarts < MAX_RESTARTS) {
          const delay = Math.min(1000 * 2 ** this.#restarts, 30_000);
          this.#restarts += 1;
          console.warn(
            `[dsh-bridge] runtime exited; restarting in ${delay}ms (attempt ${this.#restarts}/${MAX_RESTARTS})`,
          );
          await sleep(delay);
          if (this.#shuttingDown) return;
          try {
            await this.#spawn();
            this.#restarts = 0;
            return;
          } catch (e) {
            console.error("[dsh-bridge] restart failed:", e?.message || e);
          }
        }
        console.error(`[dsh-bridge] gave up after ${MAX_RESTARTS} restarts`);
      } finally {
        this.#restarting = false;
        this.#restartingSince = 0;
      }
    })();
    this.#restartPromise = run;
    try {
      await run;
    } finally {
      if (this.#restartPromise === run) this.#restartPromise = null;
    }
  }

  // Queue one prompt; returns the durable message id (fast — the turn plays
  // out as notifications, not as this request's result).
  async prompt(sessionId, contentBlocks) {
    this.#requireReady();
    return this.#client.prompt(sessionId, contentBlocks);
  }

  // Best-effort delete of a persisted dsh session. dsh has no documented
  // session-delete RPC in 0.0.1-rc.1; we send `session/delete` and swallow
  // "method not found" so a non-supporting runtime just logs a warning and the
  // host-side SQLite/file cleanup is the winning delete.
  async deleteSession(sessionId) {
    if (!sessionId) return false;
    if (!this.#ready || !this.#client) return false;
    try {
      await this.#client.request("session/delete", { sessionId });
      // The session is gone from this child generation — its prepared-park
      // entry is noise after this point (a deleted session is never resumed).
      this.#preparedPresets.delete(sessionId);
      return true;
    } catch (err) {
      console.warn(`[dsh] session/delete for ${sessionId} failed (ignored): ${err.message}`);
      return false;
    }
  }

  // Resolve or cancel a pending user-questions ask in the child
  // (add-user-questions). Returns the child's receipt — {accepted:true} or
  // {accepted:false, reason} for an unknown/already-resolved ask (that IS the
  // first-wins semantics). Throws only on transport/timeout failures.
  async answerUserQuestion({ sessionId, askId, answers = null, cancelled = false }) {
    this.#requireReady();
    return this.#client.request("userQuestions/answer", {
      sessionId,
      askId,
      ...(cancelled ? { cancelled: true } : { answers: answers ?? [] }),
    });
  }

  // Re-initialize the child with a new provider/model/cwd/preset/patch. dsh
  // bakes all of these into the `initialize` handshake and exposes no stock
  // `setModel`/`setCwd`/reload RPC, so a live model switch, a workspace
  // switch, an agent-preset switch (blank sessions only — a session with
  // turns cannot recompose), OR an MCP add/remove (Task 4.5) means a fresh
  // child.
  // ponytail: this drops the child's in-memory session state (v1 ceiling); a
  // non-disruptive switch needs a custom dsh RPC.
  async restart({ provider, model, effort, cwd, mcpPatchPath, agentPreset } = {}) {
    if (this.#restarting) {
      // Name the age: "already in progress" alone reads like two callers
      // colliding, which is normal and self-heals; a restart that has been
      // running for minutes is a wedged spawn and needs a different response.
      const heldFor = this.#restartingSince ? Date.now() - this.#restartingSince : 0;
      throw new Error(
        `dsh restart already in progress (running ${Math.round(heldFor / 1000)}s)`,
      );
    }
    this.#restarting = true;
    this.#restartingSince = Date.now();
    const run = (async () => {
      try {
        // A boot start() may still be handshaking (its client lives only in
        // that call's local until #spawn finishes). Shut it down after it
        // lands, otherwise shutdown() sees #client === null and the pending
        // child survives as a second generation.
        if (this.#startPromise) { try { await this.#startPromise; } catch { /* failed start leaves no client */ } }
        try { this.#onEvent({ method: "bridge.exit", params: { reason: "restart" } }); } catch { /* host callback best-effort */ }
        await this.shutdown();
        this.#shuttingDown = false;
        this.#restarts = 0;
        if (provider) this.#provider = provider;
        if (model) this.#model = model;
        // effort rides restarts too (add-agent-config-dims): undefined = keep,
        // null = clear back to the deployment default.
        if (effort !== undefined) this.#effort = this.#gateEffort(effort, model || this.#model);
        // Stored on the instance, so the unexpected-exit backoff path respawns
        // in the switched directory rather than reverting to the startup one.
        if (cwd) this.#cwd = cwd;
        if (mcpPatchPath !== undefined) this.#mcpPatchPath = mcpPatchPath;
        if (agentPreset) this.#agentPreset = agentPreset;
        return await this.#spawn();
      } finally {
        this.#restarting = false;
        this.#restartingSince = 0;
      }
    })();
    this.#restartPromise = run;
    try {
      return await run;
    } finally {
      if (this.#restartPromise === run) this.#restartPromise = null;
    }
  }

  getCwd() {
    return this.#cwd;
  }

  // DSH_ROUTE_EXCLUSIVITY=warn runs the observation pass the change's task list
  // requires (prove zero violations on a real deployment before enforcing);
  // =off skips it entirely for one-off diagnostics. Anything else enforces.
  #assertProfileRouteExclusivity() {
    guardProfileRouteExclusivity(this.#profilePatchPath);
  }

  // The overlay paths this instance spawns with, as patchArgs expects them.
  #patchPaths() {
    return {
      mcpPatchPath: this.#mcpPatchPath,
      skillsPatchPath: this.#skillsPatchPath,
      presetsPatchPath: this.#presetsPatchPath,
      permissionsPatchPath: this.#permissionsPatchPath,
      toolSearchPatchPath: this.#toolSearchPatchPath,
      chartBindPatchPath: this.#chartBindPatchPath,
      userQuestionsPatchPath: this.#userQuestionsPatchPath,
      pluginSupplyPatchPath: this.#pluginSupplyPatchPath,
      saveLibraryPatchPath: this.#saveLibraryPatchPath,
      costAttributionPatchPath: this.#costAttributionPatchPath,
    };
  }

  // The mcp.patch.yml this child was spawned watching (null when booted with
  // zero MCP servers). dshUpdateMcp needs it to tell "cordis is watching the
  // file we just rewrote" (HMR works) from "the child never loaded this patch"
  // (HMR is a silent no-op — a restart with the path is required).
  getMcpPatch() {
    return this.#mcpPatchPath;
  }

  // Bytes the current child loaded. A write that triggers HMR updates this via
  // markMcpPatchDelivered; a restart re-snapshots in #spawn.
  getMcpPatchBytes() {
    return this.#mcpPatchBytes;
  }

  markMcpPatchDelivered(bytes) {
    this.#mcpPatchBytes = bytes;
  }

  #requireReady() {
    if (!this.#ready || !this.#client) {
      throw new TransportClosedError("dsh runtime not ready");
    }
  }

  isReady() {
    return this.#ready;
  }

  // Servers abandoned by the per-server startup budget in the last spawn
  // (cut-cold-wake-latency C5). The child logs these on stderr; the SDK keeps
  // stderr private, so #spawn taps it directly.
  startupTimeoutCount() {
    return this.#startupTimeoutServers.size;
  }

  // The model/provider this runtime LANDED on (spawn params, or the values a
  // restart carried). Read-only facts about the child, not aspirations: the
  // worker pool's turn accounting stamps these so a worker round is priced
  // against the model that actually served it — the serial chain reads the
  // same fact off its own session (`ctx.session?.model?.id`), the pool had no
  // door, so EVERY worker turn settled with `model: null` and the pricing seam
  // (pricingFor(null) → no rates) priced none of them. Getters, not exported
  // fields: #model is mutable across restarts, and callers must read the
  // CURRENT value at settlement, not a stale copy taken at spawn.
  get runtimeModel() {
    return this.#model ?? null;
  }

  get runtimeProvider() {
    return this.#provider ?? null;
  }

  // A restart (credential delivery, preset switch, crash respawn) tears the
  // child down and re-initializes it, so isReady() is false for that whole
  // window even though the runtime is about to come back. A readiness gate that
  // only polls isReady() cannot tell "down and coming back" from "never
  // booted": it burns its budget and the round is lost (2026-11-08 live).
  isRestarting() {
    return this.#restarting === true;
  }

  // Terminate: best-effort protocol `shutdown` then the close ladder.
  /**
   * Report any dsh process already alive in this container that is NOT the one
   * we just spawned. Runs only on a platform that exposes /proc (the image
   * does); everywhere else it is a silent no-op, so it cannot break a dev boot.
   */
  #warnOnLiveGenerations(newPid) {
    const scope = (() => {
      for (const p of [this.#mcpPatchPath, this.#skillsPatchPath, this.#presetsPatchPath, this.#cwd]) {
        const m = /\/data\/cells\/[^/]+\//.exec(p || "");
        if (m) return m[0];
      }
      return null;
    })();
    const stale = foreignDshProcesses(newPid, "/proc", scope);
    if (!stale.length) return;
    const holding = stale.filter((s) => s.stdioServers > 0).length;
    const list = stale.map((s) => `pid=${s.pid} ppid=${s.ppid} stdio=${s.stdioServers}`).join(", ");
    console.error(`[dsh-bridge] ${stale.length} other dsh process(es) alive alongside pid=${newPid}, ${holding} still holding MCP stdio children: ${list} — a generation that died still owning a channel is why the next one reports its servers disconnected`);
  // Same-cell stale generations are leaks by definition (one bridge owns one
    // live child). Reap them so a lifecycle race cannot stack memory forever.
    if (scope) {
      for (const s of stale) {
        void reapProcessTree(s.pid).then(({ survived }) => {
          if (survived.length) console.error(`[dsh-bridge] stale generation pid ${s.pid} survived: ${survived.join(",")}`);
        }).catch(() => {});
      }
    }
  }

  async shutdown() {
    this.#shuttingDown = true;
    this.#lifecycleEpoch += 1;
    this.#ready = false;
    this.#generation += 1;
    try { this.#subscription?.close(); } catch { /* closing a dead sub is fine */ }
    const client = this.#client;
    this.#client = null;
    if (!client) return;
    // Bounded protocol close + liveness reap (the shared helper also cleans
    // up half-initialized and superseded spawns).
    await this.#closeClientBounded(client, "close");
  }
}

// Self-check: spawn, initialize, close. Proves the command, framing, and
// handshake without an LLM round-trip (Task 1.5 adds a real prompt).
// Usage: node dsh-bridge.js
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const b = new DshBridge();
  let serverInfo;
  try {
    serverInfo = await b.start();
    const name = serverInfo?.serverInfo?.name;
    if (name !== "deepseek-harness-sdk-runtime") {
      throw new Error(`unexpected serverInfo: ${JSON.stringify(serverInfo)}`);
    }
    console.log("OK initialize —", name);
  } catch (e) {
    console.error("FAIL:", e?.constructor?.name, e?.message || e);
    process.exitCode = 1;
  } finally {
    await b.shutdown();
    console.log("closed");
  }
}
