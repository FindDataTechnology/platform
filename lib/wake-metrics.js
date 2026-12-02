// Pure helpers for the `[wake]` segment line (cut-cold-wake-latency C5).
// Kept out of server.js so the log shape and the child-stderr timeout parser
// can be tested without booting a cell.

// Money shot: dsh-mcp-client warns on stderr when a server's startup budget
// runs out (`mcp-client(<name>): connection attempt failed: … timed out`).
// The SDK keeps that stream private and never forwards it, so the bridge reads
// the lines itself; this returns the server name for a count of affected
// servers in the current wake.
export function parseStartupTimeoutLine(line) {
  if (typeof line !== "string") return null;
  const match = line.match(/mcp-client\(([^)]+)\): connection attempt failed: .*timed out/);
  return match ? match[1] : null;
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
