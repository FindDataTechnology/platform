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
