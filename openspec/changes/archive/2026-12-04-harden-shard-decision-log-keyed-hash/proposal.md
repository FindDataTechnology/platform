# Proposal

## Why

The shard decision log added on 2026-12-04 prints
`emailHashPrefix = sha256(email)[:12]` — an unkeyed hash of an identifier
with a small, enumerable domain. Anyone with the log and a candidate email
list can recompute the prefix offline and confirm which users hit which
shard. The verification reviewer flagged this as a dictionary-matchable
identity leak, and the current spec ("only a fixed-length hash prefix")
permits it.

## What Changes

- Compute `emailHashPrefix` as `HMAC-SHA256(key, normalizedEmail)[:12]`
  (same 12 hex chars, same lowercase/trim normalization), where `key` is
  `SHARD_LOG_HMAC_KEY` if set, else `SESSION_SECRET`.
- Fail closed: when `SHARD_DECISION_LOG=1` but neither key exists, emit no
  decision line. The legacy unkeyed SHA-256 prefix is kept only behind an
  explicit `SHARD_DECISION_LOG_ALLOW_UNKEYED=1` opt-in (with a one-time
  stderr warning), so local debugging stays possible without silently
  reintroducing the leak.
- Prefixes stay stable for the same user within one deployment (same key),
  and differ from the bare SHA-256 prefix.
- Unit tests: keyed prefix is stable and matches the expected HMAC and is
  not the SHA-256 prefix; no key + log on emits nothing; the explicit
  unkeyed opt-in restores the old prefix.

## Impact

- Files: `gateway/router-entry.js`, `scripts/test-cell-router-entry.mjs`,
  `openspec/specs/cell-gateway/spec.md`.
- No route, status, forwarding, or default-output behavior changes; the log
  still ships dark unless `SHARD_DECISION_LOG=1` and a key is present.
- Risk: low. In deployments that set `SESSION_SECRET` (the normal case) the
  log keeps working; a deployment that sets neither key now logs nothing
  until `SHARD_LOG_HMAC_KEY` or `SESSION_SECRET` is provided.

## Non-goals

- No rotation, per-tenant keying, or log shipping.
- WebSocket upgrade decisions remain unlogged.
