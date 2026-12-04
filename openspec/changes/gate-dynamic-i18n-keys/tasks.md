# Tasks

- [x] Add template literal detection (`TEMPLATE_T_RE`) to check-locales.js
- [x] Add ternary detection (`TERNARY_T_RE`) to check-locales.js
- [x] Add pure variable detection (`PURE_VAR_T_RE`) with whitelist support
- [x] Create `scripts/dynamic-key-whitelist.txt` with format docs
- [x] Create `scripts/test-dynamic-key-gate.mjs` with 16 regex test cases
- [x] Verify all existing dynamic prefixes in locale still pass (warn-only)
- [x] Run `node scripts/test-dynamic-key-gate.mjs` — all green
- [x] Run `npm run check:locales` — no new red from gate change