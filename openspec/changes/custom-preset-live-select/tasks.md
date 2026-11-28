# Tasks

## 1. Code (done)

- [x] 1.1 `packPersonaToolFaces` adds custom-preset faces to `byPreset` via `deriveScope(def.id)` (source custom + mcpTools non-empty).
- [x] 1.2 `isCustomPreset(id)` added; `switchPresetToInner` live branch gated on `isPackPersonaPreset || isCustomPreset`; standard keeps restart.
- [x] 1.3 Regression: `node --check` clean; full contracts `21/21 PASS` (no custom preset in the harness ⇒ the loop is a no-op there; no leak regression).

## 2. Verify on a real cell (after the image deploys)

- [ ] 2.1 Switch a cell to a CUSTOM preset ("我的专家"): bridge log shows `[config-apply] preset → live:preset/set-park (capability-declared)` with no `spawn generation=` restart.
- [ ] 2.2 The custom preset's session sees only that preset's MCP tools (not the boot persona's) — the byPreset face narrowed correctly.
- [ ] 2.3 `standard` still shows `restart:preset` (unchanged).

## 3. Deploy

- [ ] 3.1 Public snapshot → image-publish → bump platform-core (4 files same tag to sha-<new>) → ArgoCD rolls. `PERSONA_SCOPED_SKILLS=1` already live; no env change.

## Workflow follow-up

- Archive after prod verify. Rollback = previous image.
