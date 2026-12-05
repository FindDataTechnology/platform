## Why

Production (fd-prod, 2026-12-05): a `[satellite-host] req fleet GET 436269ms` — a GET (SSE stream) to the fleet satellite hung for 7 minutes 16 seconds. Normal same-satellite requests complete in 2.3s/8.1s. The root cause: `mcp-satellite-host.js` had no per-request timeout. The `callTool` handler had a 10-minute timeout (600000ms), and `listTools` had none. The GET SSE stream (opened by dsh during handshake) stays open until the client disconnects; if the client holds it open, `handleRequest` hangs indefinitely. In the incident, dsh's initial cold boot kept the SSE streams open for 7 minutes, pinning the cell's MCP lane.

## What changes

- Add a 60s request timeout on every satellite host request (GET or POST). On expiry: return 504 (or destroy the socket if headers already sent).
- Reduce the `callTool` timeout from 600000ms to 60000ms (same bound).
- Add a timeout race on `listTools()` so a hung satellite child cannot stall tools/list forever.

## Impact

- A hung satellite now fails in 60s instead of hanging forever. The cell's MCP lane is freed.
- No change to the happy path: normal tool calls (2-8s) and SSE streams (seconds) are far below the 60s bound.
- The fleet satellite's own HTTP calls already use `fetchWithTimeout` (10s default), so the satellite child is not the bottleneck — the satellite host's HTTP layer is.