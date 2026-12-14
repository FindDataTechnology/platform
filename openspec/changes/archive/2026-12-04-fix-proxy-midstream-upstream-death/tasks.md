# Tasks

## 1. Fix the relay path

- [x] 1.1 Add `relayUpstream(up, res, target)` in `gateway/proxy.js`: `up.on("error")` and `up.on("close")` (when `!up.complete`) call `res.destroy()`; sanitized `console.warn` (host:port + reason only). Verify: a fake cell that sends headers + partial body then `socket.destroy()` makes the client end immediately.
- [x] 1.2 Use `relayUpstream` in both `proxyHttp` and `proxyBufferedBody`; change `respondCellDown`'s headers-sent branch from `res.end()` to `res.destroy()`.
- [x] 1.3 Add optional idle timeout `GATEWAY_PROXY_IDLE_TIMEOUT_MS` (default `0` = off) via `up.setTimeout(...)`; do not add any total-duration cap. Verify: unset → a long stream that keeps sending is never cut; set → a silent stream closes after the interval.

## 2. Tests

- [x] 2.1 `scripts/test-gateway-proxy-upstream-death.mjs`: upstream sends headers + partial body then dies → client does not hang (outcome is aborted/error, not timeout/end; partial bytes preserved).
- [x] 2.2 Normal long stream (chunked over time, then `end`) → client receives the full body.
- [x] 2.3 Idle timeout: with `GATEWAY_PROXY_IDLE_TIMEOUT_MS=50`, a silent stream closes. Red/green control: the death + idle cases fail on the pre-fix `proxy.js`, the normal-stream case passes both ways.

## 3. Acceptance

- [x] 3.1 `node --test scripts/test-gateway-proxy-upstream-death.mjs` green; run against the pre-fix file to confirm red.
- [x] 3.2 `openspec validate fix-proxy-midstream-upstream-death --strict` passes.
