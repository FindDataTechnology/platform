# Tasks

- [x] Add template literal detection (`TEMPLATE_T_RE`) to check-locales.js
- [x] Add ternary detection (`TERNARY_T_RE`) to check-locales.js
- [x] Add pure variable detection (`PURE_VAR_T_RE`) with whitelist support
- [x] Create `scripts/dynamic-key-whitelist.txt` with format docs
- [x] Create `scripts/test-dynamic-key-gate.mjs` with 16 regex test cases
- [x] Verify all existing dynamic prefixes in locale still pass (warn-only)
- [x] Run `node scripts/test-dynamic-key-gate.mjs` — all green
- [x] Run `npm run check:locales` — no new red from gate change

## Implementation Evidence

**Commit:** `91b5c7463`

**Key files:**
- `scripts/check-locales.js:264` — `TEMPLATE_T_RE` regex
- `scripts/check-locales.js:266` — `extractStaticPrefix()` helper
- `scripts/check-locales.js:272` — `TERNARY_T_RE` regex
- `scripts/check-locales.js:276` — `dynamicWhitelist` loaded from `scripts/dynamic-key-whitelist.txt`
- `scripts/check-locales.js:303` — template literal matching loop
- `scripts/check-locales.js:329` — ternary matching loop
- `scripts/check-locales.js:346` — `PURE_VAR_T_RE` regex (with negative lookbehind)
- `scripts/dynamic-key-whitelist.txt` — 15 entries with per-entry reasons
- `scripts/test-dynamic-key-gate.mjs` — 16 regex unit tests

**Test results:**
- `node scripts/test-dynamic-key-gate.mjs` → 16 passed, 0 failed
- `npm run check:locales` → 7 locale bundles OK; 188 warn-only prefixes (no false red); 8 genuinely missing prefixes reported (pre-existing gaps); 0 new red caused by gate change