# Evidence

## Baseline (2026-12-04)

Worktree off `gitee/main` at `4fd2e9c47` (one commit ahead of the `951f3e531` named in the change; a parallel push landed while this worktree was cut — the change files are from `951f3e531`).

Staleness proof, before the fix (paths at `4fd2e9c47`):

- `web/src/main.tsx:31` — the only `loadAppConfig()` call was the boot one.
- `web/src/App.tsx:226-232` — the `catalog_changed` (catalogVersion) effect called `listCacheInvalidate("catalog")` only; `resolvedLayout` was never refetched.
- `web/src/components/Sidebar.tsx:155-170` and `App.tsx:171-175` (route gate) both read that cached `resolvedLayout.declared`.
- Server side is fresh on every request: `server/layout.js:220-232` derives `declared` from `db.listInstalledPacks()` per call — so the defect is purely the client cache.

## Discovery: `loadAppConfig(0)` would abort immediately

Design D1 (and proposal) proposed `loadAppConfig(0)` "no timeout limit". Measured on node: `AbortSignal.timeout(0)` aborts on the next tick (`aborted` printed before a 20ms timer). The implementation therefore calls `refreshAppConfig()` → `loadAppConfig()` with the default 1500 ms budget. The unit test pins a non-zero, non-aborted signal.

## Implementation

- New `web/src/lib/app-config-store.ts`: the config store and `loadAppConfig`, extracted from the hook module so it is DOM-free and `node --test` can drive it. Adds `refreshAppConfig()` (comment states why a catalog change makes the layout stale) and `subscribeAppConfig`/`getAppConfig` for the hook.
- `web/src/hooks/useAppConfig.ts`: now only the React bindings (`useAppConfig`, `useBranding`) plus re-exports, so no caller changed.
- `web/src/App.tsx`: the `catalog_changed` effect adds `void refreshAppConfig()`. Chosen over packs-api callbacks because the three write paths (install `server/routes/packs.js:548`, bundle import `:641`, uninstall `:672`) all broadcast `catalog_changed`, so this one handler covers every path **and** other tabs. The refetch itself broadcasts nothing, so it cannot re-enter.

## Tests

- `scripts/test-app-config-refresh.mjs` (5 cases, green): declared [] → refresh → declared [knowledge] and subscribers notified; declared [knowledge] → refresh → []; a throwing fetch keeps the previous layout (spec: refresh failure must not blank the nav); the fetch signal is not already aborted; and `App.tsx` still wires `void refreshAppConfig()` into the effect. Red-green: removing the wiring line turns the last case red.
- `e2e/packs.spec.js`: "a pack-declared nav surface appears without a reload, and leaves on uninstall" — seeds a pack declaring `nav/knowledge`, subscribes, asserts `nav-knowledge` appears and `/knowledge` becomes navigable with **no** `page.reload()`, then uninstalls in-session and asserts the entry disappears. Runs in CI (`test:e2e` fast project); not run locally (no playwright on the 8 GB Mac).
