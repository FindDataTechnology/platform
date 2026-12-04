# Proposal

## Why

`gateway/proxy.js` relays a cell response with `up.pipe(res)`. `SHARD_UPSTREAM_TIMEOUT_MS`
already bounds connect + the first answer, but once the response headers are on the
wire that timer is cleared and nothing watches the body. When the cell dies **mid-body**,
Node's `http` client emits only `aborted` / `close` on the upstream response — it does
**not** emit `error` — so `pipe()` never ends `res`. The request-level `error` branch,
`respondCellDown`, calls `res.end()` when headers are sent, which leaves a body short of
its `content-length` on an open connection. The client hangs until its own timeout
(observed as `UND_ERR_BODY_TIMEOUT`). This is a real, already shipped gap — not
hypothetical.

## What Changes

- `relayUpstream(up, res, target)` shared by `proxyHttp` and `proxyBufferedBody`:
  listen on the upstream response's `error` and `close`; on close without
  `up.complete` (or on error) immediately `res.destroy()` so the client fails
  fast instead of hanging. Already-delivered bytes are preserved.
- Log one sanitized line (host:port + reason; no path — share tokens live there —
  and no identity headers).
- Optional idle timeout `GATEWAY_PROXY_IDLE_TIMEOUT_MS` (default `0` = off): a
  long stream that is still delivering data is never capped; a permanently silent
  stream can be bounded. Existing no-total-timeout semantics are unchanged.
- When the request-level error fires after headers were sent, `respondCellDown`
  destroys the socket instead of `res.end()` (a truncated body end leaves the
  client waiting for bytes that never come).

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `cell-gateway`: add the "upstream death after headers fails the client
  promptly" requirement (and its scenarios).

## Impact

- `gateway/proxy.js` — the two relay paths share one helper.
- Behavior: any HTTP route proxied to a cell (all of `gateway/index.js`'s
  `proxyHttp` / `proxyBufferedBody` callers) now fails fast on a mid-body cell
  death.
- Tests: `scripts/test-gateway-proxy-upstream-death.mjs` (`node --test`).
- No total-duration cap added; long SSE turns keep working.

**Non-goals**: WebSocket upgrade path (already destroys the socket on error),
per-route retry/resume, and changing the pre-headers 502 behavior.
