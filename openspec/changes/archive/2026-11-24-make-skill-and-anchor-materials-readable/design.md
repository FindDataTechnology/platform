# Design

## Context

See `proposal.md` — Why. The constraints that shape the approach:

- Two skill read paths coexist behind one API. `facet/index.js` serves `/api/skills-catalog` from either the registry bridge (`registry-bridge.js`, names = bare `pathToName`) or, when `SUPPLY_STORE_CATALOG=1` (the live setting, `fd-infra-deploy/all-services/prod/facet.yaml`), the supply-store spine read (`gateway/supply-store.js:catalogSkillEntries`, names = stored `/skills/<name>`). Both funnel into `facet/mcp-catalog.js:listSkills`, which calls `projected(e.annotations)` — so the annotation must already be on the entry, attached by whichever source produced it.
- The annotation cache (`lib/market-annotations.js`) is keyed by the bare name; the spec (`supply-annotation-overlay`) fixes that key as the `pathToName` result with no leading slash. The supply-store entry names violate that key form.
- The plaza export (`scripts/plaza-export.mjs`) is a separate projection that runs in-service (facet `startExportSchedule`) against the local catalog API. It has its own `annotateSkill`, which today reads a curated-translations file that does not exist.
- `buildCatalog`'s `materials.map(({...}) => ...)` is a destructure whitelist: any key not named there is silently dropped. This already bit facade's `runnable`/`deployment` (documented in-file, 2026-11-21).

## Goals / Non-Goals

**Goals:**
- One normalization point so a skill annotation attaches no matter which read path served the entry, without touching the served `name`.
- The export consumes the annotation the API already carries, in every locale slot.
- `anchorKind`/`anchorSource` reach `catalog.json`; the fold becomes implementable from data alone.
- Provenance carries a face label, not a loopback URL.

**Non-Goals:**
- Building the fold UI beyond what already ships on the plaza gallery (the spec rule predates this change; if the web shell has no data-anchor surface, the fold is the gallery's job only).
- Composing per-indicator human descriptions (the 461 indicator anchors keep honest zh-fallback text; only their *presentation* is layered).
- Classifying the 65 third-party legal skills by origin/license; populating the empty `entity` kind.

## Decisions

**D1 — Normalize at the supply-store seam, not in `listSkills`.**
`catalogSkillEntries` builds the row and calls `repoAnnotationFn(r.name)`; the fix is to pass the bare form there (last path segment, matching `pathToName`). Rationale: `listSkills` is the shared projection for both paths and must not own key-shape knowledge; the bridge already passes bare names, so normalizing only the deviating producer keeps the seam symmetric. Alternative — normalize inside `getRepoSkillAnnotation` — rejected: it would make the cache accept any name shape and hide future producer drift instead of surfacing it.

**D2 — `annotateSkill` reads `skill.annotation` (the API-projected five-locale track), mirroring `annotateMcp`.**
The API face already projects `annotation` per locale; the export should consume that exactly as the MCP annotator does, not re-derive from a side asset. Delete `loadSkillTranslations` and its call. Rationale: single source of truth; the file never existed so the current branch is dead code masquerading as a fallback. Alternative — ship `site-plaza/translations/skills.json` from `market-annotations.json` — rejected: creates a second committed copy that drifts, and the API already carries the same text.

**D3 — `anchorKind`/`anchorSource` join the conditional-attach block in `buildCatalog`.**
Same shape as the facade `runnable`/`deployment` attach: `if (category === "official-data") Object.assign(entry, { anchorKind, anchorSource })`. Rationale: keeps the whitelist honest and self-documenting; the destructure must name the keys anyway. Alternative — spread the whole material — rejected: the whitelist is deliberate (prevents accidental leakage of internal fields).

**D4 — Provenance label is chosen by the annotator, not the caller.**
Each annotator already sets `provenance.source`; the export passes the fetch URL as `source`. Fix: pass a logical label per species into the annotator (`market-listing` / `skills-catalog` / `mcp-catalog`), matching what `annotateDataAnchor`/`annotateFacade` already hardcode (`daas-catalog`/`wanxing-facade`). Rationale: the annotator is where the species' provenance identity lives; the caller should not smuggle a URL through a field meant to be a label.

**D5 — Fold implementation lives on the plaza gallery (`site-plaza/script.js`), gated by `anchorKind`.**
The gallery's tab filter currently lumps `official-data` into the "agents" tab with no kind split. Add: in the official-data tab, render `source`-kind first, then a collapsed group of `indicator`-kind with its count. Rationale: the spec assigns the fold to "the directory"; the gallery is the directory. Advanced output is unchanged (data face complete).

## Risks / Trade-offs

- **[D1 fixes only the supply-store path; a future third producer with a new name shape drifts again]** → Add the slash-prefixed case to `scripts/test-skill-annotations.mjs` so any producer that deviates turns the test red, not silent.
- **[D2 changes all 108 skill entries' output simultaneously]** → Gate on the G1/G2 annotation-shape lint and a locale-distinctness check before deploy; a half-wired fix that only satisfies counts would look green while slots stay raw (the exact failure being fixed).
- **[Provenance relabel could still let an internal URL through a different species]** → Verification greps the whole generated `catalog.json` for `127.0.0.1`/port patterns across all species, not just skills.
- **[The `entity` kind stays empty and the fold has no entity bucket]** → Acceptable: the fold keys off whatever kinds the source enumerates; an absent kind renders no bucket. Not a regression.

## Migration Plan

1. Land the read-path normalization (D1) + test; verify `/api/skills-catalog` carries `annotation` on 108/108 before touching the export.
2. Land D2/D3/D4 in `plaza-export.mjs`; run the export against a fixture whose skills carry annotations and whose anchors carry kinds; assert the gates pass.
3. Roll out via the normal facet image ship; the in-service scheduler regenerates `catalog.json` on the next cadence or publish trigger. Rollback = previous image; generated surfaces republish on the next run (they are derived artifacts, no migration state).

## Open Questions

none — resolved during design: the 壹座 web shell has no data-anchor directory surface (its `data-anchor` hits are Studio form-field anchors, unrelated to the material species). The directory lives only in `site-plaza/script.js`, so the fold is gallery-only.
