# Evidence — graduate-memory-and-zhiyu-surfaces

Implementation on `gitee/main` @ `2aabbe23e` (`feat(surfaces): graduate memory and zhiyu onto pack-declared surfaces`). Verified on a clean worktree off `gitee/main` `1f0f8e2e`.

## Baseline / regression (1.2, 6.1)

`FACTORY_PRESETS["standard-snapshot"].nav` is explicit: `memory` inserted right after `resources`, `zhiyu` right after `channels` (`packages/core/src/lib/surfaces.ts:436-437,453`). The pre/post comparison is pinned by the `test-layout-resolution.mjs` assertions (27/27 green) rather than a copied nav snapshot.

## Code facts (2.1-4.3)

- 2.1 `RESERVED_SURFACES` no longer lists `memory`/`zhiyu` (slugs: inbox, chat, resources, agents, tuning, fleets, machines, flows, fleet, tasks) — comments mark both as pack-declared.
- 2.2 `PUBLIC_NAV_SLUGS` = [..., "knowledge", "memory", "zhiyu"] (`surfaces.ts:207-211`).
- 3.1/3.2 `packs/memory/manifest.json`, `packs/zhiyu/manifest.json` exist with `surfaces:[{container:"nav", slug, i18nKey, route}]`.
- 3.3 `server.js:2070` bootstrap loop `["knowledge","memory","zhiyu"]`, tombstone-guarded via `bootstrap.removed.<packId>`.
- 4.1 `App.tsx:518` `/memory` mounts only when `memoryDeclared`.
- 4.2 `App.tsx:577-578` `/zhiyu` and `/zhiyu/:roomId` mount only when `zhiyuDeclared`.
- 4.3 visitor lanes `/zhiyu/embed/*`, `/zhiyu/join/*` return early (`App.tsx:353`) before any declaration gate.

## 4.4 mobile

`app/src/app/(tabs)/` (incl. `(tabs)/zhiyu/`) has **no** `resolvedLayout`/`declared` usage — the mobile tab does not consume the declared-surface contract. Conclusion: mobile not in scope for this change.

## Behavior change (6.3)

Default nav is no longer guaranteed by the reserved list; it is guaranteed by bootstrap-install of `packs/{knowledge,memory,zhiyu}` plus the explicit factory preset slots. A deployment that blocks bootstrap loses those two entries — a new failure mode replacing the old hardcoded reserved list. Documented in `surfaces.ts` header comments.

## Tests

```
node --test scripts/test-pack-surfaces.mjs       17/17 pass
node --test scripts/test-layout-resolution.mjs   27/27 pass
```

(Worktree reused the shared `node_modules`; run locally as single files per workspace policy.)
