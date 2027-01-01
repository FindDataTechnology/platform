// MCP preflight health signal (add-mcp-credential-hygiene D5).
//
// At every MCP-patch composition moment (install, server edits, profile
// apply — all funnel through dsh-profile.js writeMcpPatch) the host probes
// each streamable-http server with the EXACT url+headers the patch carries,
// and records ok / auth-rejected / server-error / unreachable / unknown per
// server. This is the platform-side replacement for flipping
// failOnStartupError (which would let one flaky upstream kill the whole
// session — dsh-mcp-client's "throw" registration failure fires in plugin
// apply): the patch still writes, the tools still (don't) register
// silently, but the diagnosis endpoint says WHY.
//
// Contract (spec mcp-integration, preflight scenarios):
//   - probing NEVER blocks or fails the patch write (fire-and-forget),
//   - a probe that cannot run at all reports `unknown`, never ok/failed,
//   - each initialize session is explicitly DELETEd — daas-mcp's session
//     pool filled up with abandoned sessions once (2026-10-13 503); a
//     liveness probe must not become the next leak source.
//
// State: in-memory map + write-through JSON (atomicWriteJsonSync → 0600),
// loaded once at import so restarts keep timestamps. Secret-free by
// construction: server names, states, timestamps, HTTP status snippets.

import { join } from "node:path";
import { readJsonOr, atomicWriteJsonSync } from "./lib/persistence.js";
import { storeDir } from "./paths.js";

// State lands beside the other runtime stores (storeDir, not repoRoot): the
// image ships the app tree read-only under /app, so a repo-root write fails
// in every hosted deployment.
const STATE_FILE = process.env.MCP_PREFLIGHT_FILE || join(storeDir("data"), "mcp-preflight.json");
const PROBE_TIMEOUT_MS = Number(process.env.MCP_PREFLIGHT_TIMEOUT_MS) || 4000;

const PERSISTED = readJsonOr(STATE_FILE, { servers: {} }, { label: "mcp-preflight" });
const state = new Map(Object.entries(PERSISTED.servers || {}));

function persist() {
  try {
    atomicWriteJsonSync(STATE_FILE, { servers: Object.fromEntries(state) });
  } catch (e) {
    console.warn(`[mcp-preflight] state persist failed (continuing in-memory): ${e?.message || e}`);
  }
}

function setState(name, probeState, detail) {
  state.set(name, { state: probeState, checkedAt: new Date().toISOString(), detail: detail || "" });
}

// Probe ONE streamable-http server. Exported for tests (fetchImpl injection).
// Returns the recorded state entry.
export async function probeOne(serverName, { url, headers = {} }, { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "platform-mcp-preflight", version: "1" },
    },
  });
  const rpcHeaders = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(headers || {}),
  };
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: rpcHeaders,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Terminate the session we just opened (best effort; stateless servers
    // return no mcp-session-id and skip this).
    const sessionId = res.headers?.get?.("mcp-session-id");
    if (sessionId) {
      void fetchImpl(url, {
        method: "DELETE",
        headers: { ...rpcHeaders, "mcp-session-id": sessionId },
        signal: AbortSignal.timeout(timeoutMs),
      }).catch(() => {});
    }
    if (res.ok) {
      let server = "";
      try {
        const payload = JSON.parse(await res.text());
        const si = payload?.result?.serverInfo;
        if (si) server = ` (${si.name ?? "?"}@${si.version ?? "?"})`;
      } catch { /* SSE/plain bodies — detail is advisory only */ }
      setState(serverName, "ok", `initialize 200${server}`.trim());
    } else if (res.status === 401 || res.status === 403) {
      setState(serverName, "auth-rejected", `initialize ${res.status}`);
    } else {
      setState(serverName, "server-error", `initialize ${res.status}`);
    }
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError" || err?.name === "TypeError") {
      setState(serverName, "unreachable", String(err?.message || err?.name || err).slice(0, 120));
    } else {
      // The probe itself broke (unexpected exception shape) — per the spec
      // this is `unknown`, never a verdict on the server.
      setState(serverName, "unknown", String(err?.message || err).slice(0, 120));
    }
  }
  return state.get(serverName);
}

// A 401/403 at initialize is the SAME auth failure the tool-layer 401 handler
// loses sleep over, but it never reaches a tool event — the server simply
// registers no tools. Marking the backing credential ref stale is what stops
// the platform from re-shipping a rejected token on every write and lets the
// connection center prompt the (browser-only) re-mint.
//
// BUT the registry ref is ONE token shared by every registry-origin server
// (fd-open-data-mcp, fd-erp-ledger-mcp, facet-ops-mcp, …). Invalidating it on
// one server's 401 wiped every OTHER server of the same ref from the patch —
// live measured 2026-12-02: fd-open-data-mcp probed 200 while facet-ops-mcp
// probed 401 in the same pass, and all 13 registry servers were omitted. So a
// ref is only invalidated when EVERY probed server carrying it was
// auth-rejected; one failing upstream is a per-server problem, not proof the
// shared credential is dead. Groups are split by `slot` too, because
// connector-binding hands a different token to each slot. Best-effort: the
// probe verdict stands even if invalidation cannot run.
function credentialGroups(httpEntries, credentials) {
  const groups = new Map();
  for (const e of httpEntries) {
    const name = e.config.serverName;
    const config = credentials?.byName?.[name];
    if (!config?.credentialRef) continue;
    const key = `${config.credentialRef}\u0000${config.slot ?? ""}`;
    const g = groups.get(key) ?? { ref: config.credentialRef, config, names: [], rejected: 0 };
    g.names.push(name);
    if (state.get(name)?.state === "auth-rejected") g.rejected += 1;
    groups.set(key, g);
  }
  return groups;
}

// Probe every streamable-http entry of a freshly composed patch. Called
// fire-and-forget from writeMcpPatch — never awaited on the write path.
export async function probeHttpServers(entries, opts = {}) {
  const httpEntries = (entries || []).filter((e) => e?.config?.transport === "streamable-http" && e?.config?.url);
  if (httpEntries.length === 0) return [];
  // Bounded pool (openspec: copilot-wake-latency 4.2). A wake composes ~15
  // servers; firing every probe at once turned the wake into a burst against
  // the same hosts the runtime is about to connect to. Four at a time keeps
  // the signals while the child is starting; failures stay per-server.
  const limit = Math.max(1, Number(opts.concurrency) || 4);
  await runBounded(httpEntries, limit, async (e) => {
    await probeOne(e.config.serverName, { url: e.config.url, headers: e.config.headers }, opts);
  });
  // Remember which ref+slot each probed server carries: the tool-layer 401
  // handler has no composition at hand and must judge the shared ref against
  // this recorded group (refAuthRejectedByAll below).
  for (const e of httpEntries) {
    const name = e.config.serverName;
    const config = opts.credentials?.byName?.[name];
    const s = state.get(name);
    if (s && config?.credentialRef) {
      state.set(name, { ...s, credentialRef: config.credentialRef, slot: config.slot ?? "" });
    }
  }
  persist();
  const invalidated = [];
  if (opts.credentials?.ownerEmail !== undefined) {
    for (const g of credentialGroups(httpEntries, opts.credentials).values()) {
      if (g.rejected === 0 || g.rejected < g.names.length) continue;
      try {
        const refs = await import("./credential-refs.js");
        if (refs.invalidateRef(g.ref, opts.credentials.ownerEmail, g.config)) {
          invalidated.push({ names: g.names, ref: g.ref });
        }
      } catch { /* best effort: never fail the write path */ }
    }
  }
  for (const e of httpEntries) {
    const s = state.get(e.config.serverName);
    if (s && s.state !== "ok") console.warn(`[mcp-preflight] ${e.config.serverName}: ${s.state} (${s.detail})`);
  }
  for (const { names, ref } of invalidated) {
    console.warn(
      `[mcp-preflight] ${names.join(", ")}: initialize auth rejected — ${ref} credential for the owner marked stale (every probed server of the ref rejected it)`,
    );
  }
  return httpEntries.map((e) => ({ name: e.config.serverName, ...state.get(e.config.serverName) }));
}

// Boot reuse: writeMcpPatch probes during profile composition; startDshRuntime
// used to probe the SAME urls again for the wake line. Two initialize sessions
// per server per wake put needless load on the hosts the child is connecting
// to. Keep the last composition's probe promise so the metrics reader can reuse
// it. Key = url+headers (credentials change headers), NOT opts: the wake reader
// wants the verdict from the boot probe, not a fresh one.
let lastProbe = null;
export function probeHttpServersOnce(entries, opts = {}) {
  const key = (entries || [])
    .filter((e) => e?.config?.transport === "streamable-http" && e?.config?.url)
    .map((e) => `${e.config.serverName}\0${e.config.url}\0${JSON.stringify(e.config.headers || {})}`)
    .join("\n");
  if (!key) return Promise.resolve([]);
  if (lastProbe?.key === key) return lastProbe.promise;
  const promise = probeHttpServers(entries, opts);
  lastProbe = { key, promise };
  return promise;
}

// Tool-layer counterpart of the group rule above. A failed tool call carries
// no composition, so judge the ref against the last probe of every server
// recorded with it. The caller's server is rejected by definition (that is
// why we are here); every OTHER server of the same ref+slot must also have
// been. `null` = the group was never recorded — callers stay conservative.
export function refAuthRejectedByAll(serverName) {
  const self = state.get(serverName);
  if (!self?.credentialRef) return null;
  return [...state.entries()].every(
    ([name, s]) =>
      name === serverName ||
      s.credentialRef !== self.credentialRef ||
      (s.slot ?? "") !== (self.slot ?? "") ||
      s.state === "auth-rejected",
  );
}

// Read side for /api/diagnostics/mcp.
export function getPreflightStatus() {
  return [...state.entries()]
    .map(([name, s]) => ({ name, ...s }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Run `fn` over `items` with at most `limit` in flight; never rejects. */
async function runBounded(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) return;
      try {
        await fn(item);
      } catch {
        /* probeOne already classifies its own failures */
      }
    }
  });
  await Promise.all(workers);
}
