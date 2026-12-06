# Tasks

## 1. Shard decision observation

- [x] 1.1 `gateway/router-entry.js`: when `SHARD_DECISION_LOG=1`, print
      `[shard-decision] {emailHashPrefix, shard, via, status?}` per authenticated HTTP
      request; `via` is `"override"` or `"hash"`; `status: 503` on the unavailable arm.
      Never print the email (12-hex SHA-256 prefix only). Default: zero output.
- [x] 1.2 `gateway/router.js` `pick` carries `user` + `via` on the error path;
      `gateway/shard.js` error returns carry `viaOverride`.
- [x] 1.3 Unit test `scripts/test-cell-router-entry.mjs`: fake resolver + fake
      executor produces override, hash and 503 events, asserts no full email appears,
      and asserts zero output when the switch is off.

## 2. Verification

- [x] 2.1 Red then green: new test fails (0 events) on the pre-change source, passes
      after; related `test-cell-router` / `test-cell-shard` / `test-router-entry` stay green.
- [x] 2.2 `openspec validate add-shard-decision-logging --strict` passes.
