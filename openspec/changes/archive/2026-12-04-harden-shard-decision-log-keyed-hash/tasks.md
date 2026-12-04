# Tasks

## 1. Keyed prefix, fail-closed

- [x] 1.1 `gateway/router-entry.js`: derive `emailHashPrefix` from
      `HMAC-SHA256(key, email.trim().toLowerCase())[:12]` with
      `key = SHARD_LOG_HMAC_KEY || SESSION_SECRET`.
- [x] 1.2 Fail closed: `SHARD_DECISION_LOG=1` with no key emits no decision
      line (one-time stderr warning). Legacy unkeyed SHA-256 only when
      `SHARD_DECISION_LOG_ALLOW_UNKEYED=1`.

## 2. Tests

- [x] 2.1 Update the existing log test to set a key and assert the prefix
      equals the expected HMAC, is stable across requests, and differs from
      the bare SHA-256 prefix.
- [x] 2.2 Add fail-closed test: log on + no key → zero decision lines; and
      the explicit unkeyed opt-in → SHA-256 prefix still emitted.

## 3. Verification

- [x] 3.1 Red then green on `node scripts/test-cell-router-entry.mjs` (new
      assertions fail before the source change, pass after).
- [x] 3.2 `openspec validate harden-shard-decision-log-keyed-hash --strict`
      passes; archive the change.
