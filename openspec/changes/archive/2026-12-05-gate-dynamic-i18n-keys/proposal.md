# gate-dynamic-i18n-keys

## Why

`check-locales` only recognizes static literal `t("x.y")` calls. Dynamic keys
(`t(\`a.${b}\`)`, `t(cond ? "a" : "b")`, `t(keyFromServer)`) are completely
unchecked — missing keys render as raw key strings while CI stays green.

## What

Extend `check-locales.js` to detect and validate three dynamic key patterns:

1. **Template literal** `t(\`prefix.${var}\`)` — extract static prefix, check
   against `DYNAMIC_KEY_PREFIXES` (expand values) or warn if prefix exists
   in locale, or error if prefix is completely missing.
2. **Ternary** `t(cond ? "a" : "b")` — validate both literal branches
   against the locale bundle.
3. **Pure variable** `t(keyFromServer)` — truly runtime keys go through an
   explicit whitelist (`scripts/dynamic-key-whitelist.txt`) with per-entry
   reasons. Not silently passed.

## Impact

- `scripts/check-locales.js` — new dynamic key detection section
- `scripts/dynamic-key-whitelist.txt` — new file (empty, with format docs)
- `scripts/test-dynamic-key-gate.mjs` — new regex unit tests (16 cases)
- No existing code changes required