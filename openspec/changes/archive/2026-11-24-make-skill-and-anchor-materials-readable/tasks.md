# Tasks

## 1. Skill annotations attach on the supply-store read path

- [x] 1.1 In `gateway/supply-store.js` `catalogSkillEntries`, pass the bare annotation key (last non-empty path segment, matching `pathToName`) to `repoAnnotationFn` instead of the raw `/skills/<name>` name; leave the served `name` untouched.
- [x] 1.2 Add a slash-prefixed regression case (in `scripts/test-supply-store.mjs`, where the seam lives) that fails if the supply-store form misses the annotation, so the regression cannot return silently.
- [x] 1.3 Verify on the real catalog API: `/api/skills-catalog` entries carrying `annotation` go from 0 to 108 (all skills), and a spot-checked entry returns distinct zh/en/fr summaries per `locale`. **Done post-ship (sha-1598c34): 108/108 carry annotation; `/skills/3-statement-model` returns distinct zh/en/fr.**

## 2. Export skill entries consume the annotation

- [x] 2.1 Rewrite `annotateSkill` in `scripts/plaza-export.mjs` to read the entry's upstream `annotation.human` five-locale track, mirroring `annotateMcp`; keep the zh-in-all-slots fallback only for skills with no annotation.
- [x] 2.2 Delete `loadSkillTranslations` and its call site (the `site-plaza/translations/skills.json` asset does not exist; the branch is dead).
- [x] 2.3 Assert in `scripts/test-plaza-export.mjs` that an annotated skill renders distinct locale slots and an un-annotated one repeats zh; run the export against a fixture carrying annotations.

## 3. Data-anchor kind survives to the machine face

- [x] 3.1 Carry `anchorKind` and `anchorSource` through `buildCatalog`'s destructure whitelist in `scripts/plaza-export.mjs`, as a conditional attach for `category === "official-data"` (same shape as the facade `runnable`/`deployment` block).
- [x] 3.2 Assert in `scripts/test-plaza-export.mjs` that a source-kind anchor's exported entry carries non-null `anchorKind`/`anchorSource` and an indicator-kind does too, so a consumer can separate them.
- [x] 3.3 The human fold: **already shipped** by `facet-catalog-species-curation` in the live `facet/web/src/CatalogView.tsx` + `catalog-model.ts` (`splitAnchors`/`defaultView`, testid `catalog-anchor-fold`), reading the data-anchor API's `kind` — it predated this change and works. A redundant fold was added to the retired `site-plaza/script.js` (not served; the site-root `index.html` is deleted and the SPA owns `/`) and a duplicate to the orphaned `MaterialGallery.tsx`; both were **reverted**. Net: this change contributes only the machine-face `anchorKind` (task 3.1); the human fold was not a gap.

## 4. Provenance names a source face, not a loopback

- [x] 4.1 Change the export to pass a logical label per species into each annotator (`market-listing` / `skills-catalog` / `mcp-catalog`) instead of the fetch URL; anchors/facades already use `daas-catalog`/`wanxing-facade`.
- [x] 4.2 Verify on the generated `catalog.json`: `127.0.0.1` / internal-host hits across all species go from 279 to 0, and every `provenance.source` is a label. **Done on a real export (live facet): 279 → 0; labels are `market-listing`/`skills-catalog`/`mcp-catalog`/`daas-catalog`/`wanxing-facade`/`registry-agentcard`.**

## 5. Gates and acceptance

- [x] 5.1 Run `test-plaza-export.mjs` (G1 count equality, G2 annotation shape, locale distinctness) green against the fixture and against a real export. **Done: 22/22 fixture tests pass; real export against live facet succeeds (824 materials, 0 gate violations).**
- [x] 5.2 Re-run the real-data acceptance from 1.3, 3.1, 4.2 in one pass after a facet ship; record the before/after counts. **Done (sha-1598c34, in-pod export + live public catalog.json): skill slots identical 108→0; anchors with kind 0→483; provenance leaks 279→0.**
