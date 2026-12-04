# Proposal

## Why

`gateway/router-entry.js` decides a shard for every authenticated request (override
first, else `shardFor` hash, else 503 when that shard has no executor), but emits
nothing. L3 acceptance and troubleshooting therefore had to infer "which shard did
this land on, and why" from downstream effects — the 2026-12-04 park cutover blocked
on exactly that: no direct way to observe the decision at the front door.

## What Changes

- Add an opt-in structured log line on every authenticated HTTP request:
  `{emailHashPrefix, shard, via: "override"|"hash", status?}` to stdout.
- Never print the email: only a 12-hex-char SHA-256 prefix (same normalization as
  shard selection).
- Gate on `SHARD_DECISION_LOG=1`; unset means zero output (steady state unchanged).
- Cover the three decision arms: override hit, hash placement, and the
  `503 shard_unavailable` arm (`status: 503`).
- `router.pick` carries `user` + `via` on the error path too, so the 503 log names
  the same decision a forward would; `resolveShard` error returns gain
  `viaOverride` so `via` is known without re-reading the override map.

## Impact

- Files: `gateway/router-entry.js` (logger), `gateway/router.js` (`pick` propagates
  `user`/`via`), `gateway/shard.js` (error returns carry `viaOverride`),
  `scripts/test-cell-router-entry.mjs` (unit tests).
- No route, status, or forwarding behavior changes; only an opt-in stdout line.
- Risk: low — the log is off by default and contains no PII beyond a hash prefix.

## Non-goals

- WebSocket upgrade decisions are not logged (only HTTP requests).
- No metrics backend, sampling, or log shipping; stdout only.
