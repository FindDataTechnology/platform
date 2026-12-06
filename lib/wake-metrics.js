// Pure helpers for the `[wake]` segment line (cut-cold-wake-latency C5).
// Kept out of server.js so the log shape and the child-stderr timeout parser
// can be tested without booting a cell.

// Money shot: dsh-mcp-client warns on stderr when a server's startup budget
// runs out (`mcp-client(<name>): connection attempt failed: … timed out`).
// The SDK keeps that stream private and never forwards it, so the bridge reads
// the lines itself; this returns the server name for a count of affected
// servers in the current wake.
//
// Two distinct failure shapes reach this counter, and only the first one used
// to be counted:
//
//   1. `connection attempt failed: … timed out`  — the startup budget elapsed.
//   2. `tool synchronization …` / `tool registration failed` — the transport
//      connected but `syncTools` was rolled back. dsh-mcp-client's swap phase
//      disposes the previous generation and, if any registration fails, throws
//      `McpToolRegistrationError`, which the supervisor answers with `lost()`
//      (close transport, clearTools, reconnect). The server is then connected
//      at the transport level and has ZERO tools for the whole
//      reconnect/reconnect-exhausted window, and `list_mcp_resources` reports
//      "server is disconnected".
//
// Not counting shape 2 is why a wake can report `mcp_timeout_count=0` while a
// server is in fact unavailable (measured 2026-12-03: `mcp_timeout_count=0`
// with the server absent from the model roster). Both shapes are returned so
// the count means "servers lost in this wake", not "servers slow in this wake".
const STARTUP_LOSS_PATTERNS = [
  /mcp-client\(([^)]+)\): connection attempt failed: .*timed out/,
  /mcp-client\(([^)]+)\): tool synchronization (?:failed|timed out)/,
  /mcp-client\(([^)]+)\): (?:initial )?connection or tool synchronization failed/,
];

// Every line the MCP client writes about a server carries this prefix. Used to
// decide what the bridge forwards to the platform log: the client's diagnostics
// used to live only on the child's stderr, which the bridge read during the
// handshake and discarded afterwards — so a server that failed an hour later
// left no trace anywhere. Not anchored on failure words on purpose: the
// connect/disconnect transitions are the evidence too.
export const MCP_CLIENT_LINE = /mcp-client\(/;

export function parseStartupTimeoutLine(line) {
  if (typeof line !== "string") return null;
  for (const pattern of STARTUP_LOSS_PATTERNS) {
    const match = line.match(pattern);
    if (match) return match[1];
  }
  return null;
}

export function formatWakeLine({
  totalMs,
  profileMs,
  spawnHandshakeMs,
  mcpReadyMs,
  declared,
  unreachable,
  timeoutCount,
  budgetMs,
  tiered,
  deferred,
}) {
  const v = (x) => (x === null || x === undefined ? "?" : x);
  return (
    `[wake] total=${v(totalMs)}ms profile=${v(profileMs)}ms spawn+handshake=${v(spawnHandshakeMs)}ms ` +
    `mcp_ready_ms=${v(mcpReadyMs)}ms mcp_declared=${v(declared)} mcp_unreachable=${v(unreachable)} ` +
    `mcp_timeout_count=${v(timeoutCount)} mcp_budget_ms=${v(budgetMs)} tiered=${tiered ? 1 : 0} ` +
    `deferred=${v(deferred ?? 0)}`
  );
}

/**
 * Tools the model never got, given what the registry actually holds.
 *
 * `mcp_declared` counts what was WRITTEN to the patch; it says nothing about
 * whether the child registered the server's tools. On 2026-12-03 a wake read
 * `declared=40 unreachable=1` while `fd-open-data-mcp` was absent from the
 * roster for a day — the patch was right the whole time and every rewrite of it
 * by a live-runtime caller put the budget back at 4s. The gap this reports is
 * the only signal that distinguishes "configured" from "usable".
 *
 * `registryNames` is the raw `mcp__<server>__<tool>` list from the child.
 */
export function unregisteredServers(serverNames, registryNames) {
  const seen = new Set();
  for (const name of registryNames ?? []) {
    if (typeof name !== "string" || !name) continue;
    // Accepts both shapes: registry keys ("fd-open-data-mcp") and raw tool
    // names ("mcp__fd-open-data-mcp__data_flow_list").
    const m = /^mcp__(.+?)__/.exec(name);
    seen.add(m ? m[1] : name);
  }
  return [...new Set(serverNames ?? [])].filter((n) => !seen.has(n));
}

/** One stderr line naming servers that never reached the model's roster. */
export function formatUnregisteredLine(missing) {
  const names = [...new Set(missing ?? [])];
  if (names.length === 0) return null;
  return `[wake] unregistered_mcp=${names.length} :: ${names.join(", ")}`;
}

/**
 * Name-level declaration-vs-registration drift for the health face
 * (surface-mcp-declaration-drift). `registeredNames` are `byServer` keys;
 * child-process counts are NOT evidence — streamable-http entries spawn no
 * child, so counting them would flag every healthy http server as missing.
 *
 * `byServer` is built from tool names, so a server that is CONNECTED but has
 * ZERO tools is absent from it and looks identical to a disconnected one.
 * `connectedZeroToolNames` carries the independent preflight evidence that
 * separates those two cases. Names in that set are reported as ambiguous, not
 * as violations: a reader that cannot judge exits 2, never a false red.
 *
 * `known=false` means the comparison never ran. It MUST NOT be collapsed into
 * an empty diff — that reads as "no drift" when in fact nothing was measured.
 */
export function declarationDriftFace({
  declaredNames = [],
  registeredNames = [],
  connectedZeroToolNames = [],
  known = true,
} = {}) {
  if (known === false) {
    return {
      mcpUnregistered: null,
      mcpUnregisteredKnown: false,
      mcpUnregisteredAmbiguous: null,
      mcpDeclaredCount: null,
      mcpRegisteredCount: null,
    };
  }
  const declared = [...new Set(declaredNames.filter((n) => typeof n === "string" && n))];
  const registered = [...new Set(registeredNames.filter((n) => typeof n === "string" && n))];
  const missing = unregisteredServers(declared, registered);
  const ambiguous = new Set(connectedZeroToolNames.filter((n) => typeof n === "string" && n));
  return {
    mcpUnregistered: missing,
    mcpUnregisteredKnown: true,
    // A zero-tool server is connected but absent from byServer; exclude it from
    // the violation candidate set so the probe can exit 2 instead of 1.
    mcpUnregisteredAmbiguous: missing.filter((n) => ambiguous.has(n)),
    mcpDeclaredCount: declared.length,
    mcpRegisteredCount: registered.length,
  };
}
