# Proposal

## Why

Two material species reach the public catalog unreadable, and in both cases the content already exists — a wire is cut, not a gap to fill.

- **Skills**: `market-annotations.json` carries 278 skills with full five-locale human tracks (zh/en/ja/es/fr), and those render correctly in-product. On the anonymous catalog face they render nothing: all 108 skill entries carry byte-identical text in all five locale slots (measured 108/108). Two independent dead seams — (A) the supply-store read path serves skill names as `/skills/<name>` while the annotation cache is keyed by the bare `pathToName` form, so the merge misses on every entry (verified: `getRepoSkillAnnotation("/skills/3-statement-model")` = MISS, bare = HIT); (B) the plaza exporter's `annotateSkill` reads a curated-translations file (`site-plaza/translations/skills.json`) that does not exist, so it falls back to raw source text in every slot and never consults the annotation the API already holds.
- **Official data anchors**: the DAAS catalog face feeds 483 entries — 22 readable `source`-kind rows (CKAN, NBS, World Bank, 交通运输部…) and 461 `indicator`-kind rows that are bare labels like `SPY_ma5（yfinance）`. The spec already requires the directory to list sources and fold indicators behind a counted affordance, but no face implements the fold, and `buildCatalog` strips `anchorKind`/`anchorSource` before they reach the machine face, so no consumer could fold even if it tried. The "agents" tab is therefore 70% near-identical indicator names.
- A separate credibility defect rides the same files: the in-service exporter's `base` defaults to the pod's own loopback, so 279 of 824 `catalog.json` entries publish `provenance.source = "http://127.0.0.1:3200/api/..."` on a public machine surface, while anchors and facades already use logical labels (`daas-catalog`, `wanxing-facade`).

## What Changes

- **Skill annotations reach both public faces.** Normalize the skill-annotation lookup to the annotation key form at the merge seam so it hits regardless of which catalog read path (bridge or supply-store) serves the entry; make `annotateSkill` consume the entry's upstream five-locale annotation instead of the nonexistent translations file, and delete that dead loader.
- **Data-anchor kind survives to the consumer.** Carry `anchorKind` and `anchorSource` through `buildCatalog`'s projection (same conditional-attach shape already used for facade's `runnable`/`deployment`), and implement the spec's already-written presentation rule — list `source`-kind, fold `indicator`-kind behind a counted affordance — on the plaza gallery.
- **Provenance names a face, not a loopback.** Catalog entries' `provenance.source` SHALL be a logical source label (`skills-catalog`, `market-listing`, `mcp-catalog`) rather than an internal URL; anchors and facades already honor this.
- No new content is authored: 278 translations and 22 source one-liners already exist and are simply reconnected. No runtime contract changes (skill names, tool names, install-by-name, pack closure keys untouched).
- **Not in scope** (separate change): the origin/license classification of the 65 third-party legal skills, and the `entity`-kind emptiness (a source-data gap: `entity_collection_items` has 0 rows in prod — `catalog_export.py` reads it with no filter).

## Capabilities

### New Capabilities

none — this is conformance repair to existing capabilities, not a new behavior area.

### Modified Capabilities

- `supply-annotation-overlay`: the skill annotation merge SHALL key on the annotation's own name form regardless of the catalog read path serving the entry, so the five-locale track attaches on the supply-store path as it already does on the bridge path.
- `supply-catalog`: data-anchor entries on the catalog projection SHALL carry `anchorKind` and `anchorSource` (self-describing, so any presenting surface can layer by kind); and every entry's `provenance.source` SHALL be a logical source label naming the source face, never an internal/loopback address.
- `agent-materials-plaza`: the exported skill entry SHALL carry its curated five-locale annotation when one exists upstream (the zh-in-all-slots fallback applies only where no annotation exists); and machine-surface provenance SHALL be a logical label.

## Impact

- **Code**: `facet/supply-store.js` / `facet/index.js` (skill annotation lookup normalization), `registry-bridge.js` (merge-seam guard), `scripts/plaza-export.mjs` (`annotateSkill`, `buildCatalog` whitelist, provenance labels, delete `loadSkillTranslations`), `site-plaza/script.js` (anchor fold), `web/src` catalog view (anchor fold if the shell hosts it).
- **Tests**: `scripts/test-skill-annotations.mjs` currently only exercises the bare-name form — it must gain a slash-prefixed case so the supply-store regression cannot return; `scripts/test-plaza-export.mjs` must assert `anchorKind` survives projection and that a skill with annotation renders distinct locale slots.
- **No** DB migration, no new dependency, no runtime-contract change. DAAS-side `catalog_export.py` untouched.
- **Verification (must fire on real data)**: `/api/skills-catalog` entries carrying `annotation` go 0 → 108; `catalog.json` skill five-locale slots stop being 108/108 identical; `catalog.json` `anchorKind` non-null with indicator-fold count = 461; `grep 127.0.0.1` on `catalog.json` goes 279 → 0.
