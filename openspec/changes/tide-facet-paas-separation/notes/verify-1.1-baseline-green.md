# 1.1 Verify — baseline green, zero diff

## Status: PASS (no edits needed)

Acceptance: `node --test packages/facet-acceptance/src/acceptance.test.mjs`
Result: 65 pass, 0 fail, rc=0

Whitelisted files already present in baseline, zero diff vs baseline commit `3c6ece3e2`:
- `packages/facet-acceptance/package.json` — identical
- `packages/facet-acceptance/src/acceptance.js` — identical to `facet/acceptance/acceptance.js` at baseline
- `packages/facet-acceptance/src/acceptance.test.mjs` — identical

This is a pure migration card: the source `facet/acceptance/acceptance.js` was already copied
into the new package in a prior wave. No behavior changes, no new code needed.

## Boundaries

- `facet/acceptance/acceptance.js` (the shim) is NOT in 1.1's whitelist — it belongs to 1.2's
  import-repoint work. The current facet file is still a full copy, not a re-export shim.
- No new test files added; existing 65 tests all pass without modification.