// server/dsh-mcp-delivery.js — the credential-change delivery decision for
// dshUpdateMcp (add-line-credential-renewal D5, hardened after the fleet-cell
// incident 2026-10-24 13:46).
//
// The incident: the writer composed the fresh patch correctly (wire-ops back
// in the file), but the runtime child kept the old one until a platform
// restart — the one-shot `bridge.restart()` had collided with a restart
// already in flight (dsh-bridge throws "dsh restart already in progress"),
// reapplyProfile's catch swallowed it, and nothing retried. Delivery of a
// renewed credential must therefore be a DECIDED, OBSERVED, RETRIED process,
// never a fire-and-forget call:
//
//   change detected → idle? restart now (retry on collision)
//                  → busy? defer to the turn boundary (poller + idle drain),
//                    with a hard cap — after maxDeferredMs a wedged stream
//                    must not hold the credential hostage (interrupted turns
//                    are re-runnable; an expired token fails every turn).
//
// "Busy" is whatever predicate the cell wires in (fix-fleet-round-discipline
// D1): the shared child is busy when the web turn streams OR any
// collector-registered turn (cron / delegation / bot-relay) is in flight —
// the wiring predicate, not this module, is what must stay honest.
// Non-credential-shaped restarts (profile fallback, skills patch) ride the
// same controller with their own label (D3) so no patch-delivery path can
// bypass the busy check.
//
// Every branch logs. Extracted from server.js so the branch matrix is unit
// testable without a bridge.

const RETRY_DELAYS_MS = [2000, 4000, 8000];
const DEFAULT_MAX_DEFERRED_MS = 5 * 60 * 1000;
const POLL_MS = 250;

// Pure hotswap-vs-restart decision for dshUpdateMcp. HMR dedupes by content:
// only a write fires cordis' watcher, and only a child that loaded those bytes
// can hot-swap. A child spawned with older bytes whose patch was rewritten by
// an earlier composition (so this one reports "unchanged") must restart —
// path equality alone would settle forever with zero tools published.
export function mcpPatchDeliveryDecision({ hotswapEnabled, patchPath, childPatchPath, patchChanged, childStale, credentialChanged }) {
  if (!hotswapEnabled || !patchPath || credentialChanged || childPatchPath !== patchPath) return "restart";
  return childStale && !patchChanged ? "restart" : "hotswap";
}

// Composition-time staleness guard shared by every writeMcpPatch caller that
// does not go through dshUpdateMcp (cron park, worker slots, chat/session
// restore, focus routes). Those writes used to rely on HMR alone, but HMR
// dedupes by content: when a composition reports "reused (unchanged)" and the
// child was spawned with older bytes, no watcher fires and the stale child
// keeps publishing zero tools until an unrelated CRUD happens to restart it.
//
// The wrapper snapshots the file around the composition:
//   - a real rewrite fires the watcher → record the bytes the child will load
//     (same assumption as dshUpdateMcp's hotswap branch), no restart;
//   - an unchanged file + a child holding older bytes → one delivery through
//     the controller, deduped across concurrent compositions and while a
//     deferred restart is already pending.
export function createStalePatchReloader({
  getPatchPath = () => null,
  getChildBytes = () => null,
  readBytes,
  markDelivered = () => {},
  hotswapEnabled = () => true,
  deliver = async () => {},
  isPending = () => false,
  log = console,
  label = "stale patch reload",
} = {}) {
  let scheduled = null; // { patchPath, bytes } while a delivery is in flight

  const schedule = async (patchPath, bytes) => {
    if (isPending()) return;
    if (scheduled?.patchPath === patchPath && scheduled.bytes === bytes) return;
    scheduled = { patchPath, bytes };
    log.log(`[mcp-delivery] ${label}: child holds older patch bytes — scheduling reload`);
    try {
      await deliver(patchPath, { label });
    } finally {
      scheduled = null;
    }
  };

  return async function composeMcpPatch(write) {
    const patchPath = getPatchPath();
    let before = null;
    if (patchPath) {
      try { before = readBytes(patchPath); } catch { /* no patch yet */ }
    }
    const result = await write();
    const writtenPath = typeof result === "string" ? result : result?.patchPath ?? patchPath;
    if (!writtenPath) return result;
    let current;
    try { current = readBytes(writtenPath); } catch { return result; }
    if (before !== current) {
      // This composition rewrote the file; the watcher hot-swaps it.
      if (hotswapEnabled()) markDelivered(current);
      else await schedule(writtenPath, current);
      return result;
    }
    if (getChildBytes() === current) return result; // fresh — no log, no reload
    await schedule(writtenPath, current);
    return result;
  };
}

export function createCredentialDelivery({
  isStreaming = () => false,
  restart = async () => {},
  log = console,
  maxDeferredMs = DEFAULT_MAX_DEFERRED_MS,
  retryDelaysMs = RETRY_DELAYS_MS,
  now = () => Date.now(),
} = {}) {
  let pending = null; // { patchPath, deferredAt }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Restart with collision retry: dsh-bridge refuses a concurrent restart —
  // that is a transient loss, not a delivery failure. Serializing behind the
  // mutation chain usually prevents this; the retry covers the paths that run
  // outside it (runtimeApplying fast-path) and future callers.
  const restartWithRetry = async (patchPath, label) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await restart({ mcpPatchPath: patchPath });
        log.log(`[mcp-delivery] ${label}: runtime child restarted with the fresh patch (attempt ${attempt + 1})`);
        return true;
      } catch (e) {
        const delay = retryDelaysMs[attempt];
        if (delay === undefined) {
          log.error(`[mcp-delivery] ${label}: restart failed after ${retryDelaysMs.length + 1} attempts: ${e?.message || e}`);
          return false;
        }
        log.warn(`[mcp-delivery] ${label}: restart collided (${e?.message || e}) — retrying in ${delay}ms`);
        await sleep(delay);
      }
    }
  };

  const drain = async () => {
    const p = pending;
    if (!p) return;
    pending = null;
    const waitedMin = Math.round((now() - p.deferredAt) / 60000);
    log.log(`[mcp-delivery] ${p.label ?? "deferred"}: deferred restart executing (waited ${waitedMin}min)`);
    await restartWithRetry(p.patchPath, p.label ?? "deferred");
  };

  const armPoller = () => {
    const poll = setInterval(() => {
      if (!pending) return clearInterval(poll);
      if (isStreaming()) {
        // Hard cap: a stream wedged past the cap must not hold the credential
        // hostage — the next turn fails on an expired token otherwise.
        if (now() - pending.deferredAt < maxDeferredMs) return;
        log.warn(`[mcp-delivery] credential restart deferred past ${Math.round(maxDeferredMs / 60000)}min cap — forcing (streaming still true; an in-flight turn may be interrupted and re-run)`);
      }
      void drain();
    }, POLL_MS);
    poll.unref?.();
  };

  return {
    // The decision point dshUpdateMcp calls after rewriting the patch.
    // `label` names the delivery in the logs — credential changes by default,
    // non-credential fallback restarts under their own name (D3). Returns
    // "restarted" | "deferred" | "skipped" for the caller to log.
    async onCredentialChange(patchPath, { label = "credential change" } = {}) {
      if (isStreaming()) {
        const first = !pending;
        pending = { patchPath, deferredAt: pending?.deferredAt ?? now(), label };
        if (first) armPoller();
        log.log(`[mcp-delivery] ${label} deferred until the turn boundary (the shared child is busy)`);
        return "deferred";
      }
      await restartWithRetry(patchPath, label);
      return "restarted";
    },

    // Turn-boundary drain: call from onRuntimeIdle / the pre-round hook.
    // Idle-only — the streaming check is re-evaluated here so a drain racing
    // a newly started turn does not interrupt it (the poller's cap still
    // applies to that pending restart).
    async drainIfIdle() {
      if (!pending || isStreaming()) return false;
      await drain();
      return true;
    },

    get pending() {
      return Boolean(pending);
    },
  };
}

// ── Roster verification (sh4-domains 1.5) ────────────────────────────────────
//
// A pack install can end with every DB/patch/preflight layer green and still
// publish NO tools: mcp.patch.yml is written, the platform-side preflight says
// `initialize 200`, and the child's own tool registry never mounts the server
// (failOnStartupError:false swallows it). Live 2026-12-08: pack install reported
// `fd-commitment-registry: installed`, patch 27 entries, preflight ok, child
// registry 11 servers / 101 tools — no `mcp__fd-commitment-registry__*` at all,
// and a chat turn could only see the server name.
//
// So the install must read the registry it delivered into: declared-but-absent
// servers get ONE idle restart (the documented fallback when HMR is off), then a
// bounded re-read. The result rides the install response so a silent partial
// mount can never again be mistaken for a delivered tool face.
export function missingDeclaredServers(declared = [], registered = []) {
  const have = new Set((registered || []).map((n) => String(n)));
  return [...new Set((declared || []).map((n) => (typeof n === "string" ? n.trim() : "")).filter(Boolean))]
    .filter((name) => !have.has(name));
}

export function createMcpRosterVerifier({
  toolRegistry,
  restart,
  isBusy = () => false,
  log = console,
  settleMs = 60000,
  pollMs = 2500,
} = {}) {
  // Read names AND the child's own supervisor state in one round trip. The
  // child reports `connectState[server]` ({state, lastError, attempt, …}); a
  // declared server that is missing from `byServer` but present there with
  // state `failed`/`reconnecting` is a connect problem, not a patch problem —
  // without this field the two were indistinguishable from the outside.
  const readRegistry = async () => {
    const res = await toolRegistry({});
    const byServer = res?.byServer && typeof res.byServer === "object" ? res.byServer : {};
    const connectState = res?.connectState && typeof res.connectState === "object" ? res.connectState : {};
    return { servers: Object.keys(byServer), connectState };
  };
  // Only the declared servers' state, and only the observable fields.
  const stateOf = (all, names) => Object.fromEntries(
    names.filter((n) => all[n] !== undefined).map((n) => {
      const s = all[n] || {};
      const { state, lastError, attempt, maxAttempts, reason, nextRetryAtMs, closeConfirmed, cleanupError } = s;
      return [n, {
        connectState: state ?? "unknown",
        ...(lastError === undefined ? {} : { lastError: String(lastError) }),
        ...(attempt === undefined ? {} : { attempt }),
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
        ...(reason === undefined ? {} : { reason }),
        ...(nextRetryAtMs === undefined ? {} : { nextRetryAtMs }),
        ...(closeConfirmed === false ? { closeConfirmed: false } : {}),
        ...(cleanupError === undefined ? {} : { cleanupError: String(cleanupError) }),
      }];
    }),
  );
  return async function verifyMcpRoster(declared, { label = "mcp roster", repair = true } = {}) {
    const names = [...new Set((declared || []).map((n) => (typeof n === "string" ? n.trim() : "")).filter(Boolean))];
    if (!names.length) return { declared: 0, registered: [], missing: [], repaired: false, verified: true };
    let registered;
    let connectState = {};
    try {
      ({ servers: registered, connectState } = await readRegistry());
    } catch (err) {
      log.warn?.(`[${label}] registry read failed: ${err?.message || err}`);
      return { declared: names.length, registered: [], missing: names, repaired: false, verified: false, error: String(err?.message || err) };
    }
    let missing = missingDeclaredServers(names, registered);
    const state = stateOf(connectState, names);
    if (!missing.length) {
      log.log?.(`[${label}] MCP roster verified: ${names.length}/${names.length} declared server(s) mounted`);
      return { declared: names.length, registered, missing: [], repaired: false, verified: true, connectState: state };
    }
    log.warn?.(`[${label}] ${missing.length}/${names.length} declared MCP server(s) not mounted: ${missing.join(", ")}`);
    if (!repair) return { declared: names.length, registered, missing, repaired: false, verified: false, connectState: state };
    if (isBusy()) {
      log.warn?.(`[${label}] child busy — roster repair deferred to the next idle restart`);
      return { declared: names.length, registered, missing, repaired: false, verified: false, deferred: true, connectState: state };
    }
    try {
      await restart({});
    } catch (err) {
      log.warn?.(`[${label}] roster repair restart failed: ${err?.message || err}`);
      return { declared: names.length, registered, missing, repaired: false, verified: false, error: String(err?.message || err) };
    }
    const deadline = Date.now() + settleMs;
    do {
      await new Promise((r) => setTimeout(r, pollMs));
      try {
        ({ servers: registered, connectState } = await readRegistry());
      } catch {
        continue;
      }
      missing = missingDeclaredServers(names, registered);
      if (!missing.length) break;
    } while (Date.now() < deadline);
    const repairedState = stateOf(connectState, names);
    if (!missing.length) {
      log.log?.(`[${label}] MCP roster repaired by restart: ${names.length}/${names.length} mounted`);
      return { declared: names.length, registered, missing: [], repaired: true, verified: true, connectState: repairedState };
    }
    // Name the actual state instead of guessing: `reconnecting`/`failed` with a
    // lastError is a connect problem; a server with no connectState at all was
    // never even instantiated by the child (patch/roster problem).
    const why = missing.map((n) => `${n}=${repairedState[n]?.connectState ?? "no-client"}`).join(", ");
    log.warn?.(`[${label}] after restart ${missing.length}/${names.length} still not mounted (${why}); connectState carries lastError`);
    return { declared: names.length, registered, missing, repaired: true, verified: false, connectState: repairedState };
  };
}
