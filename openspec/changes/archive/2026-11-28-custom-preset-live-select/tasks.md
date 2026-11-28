# Tasks

## 1. Code (done)

- [x] 1.1 `packPersonaToolFaces` adds custom-preset faces to `byPreset` via `deriveScope(def.id)` (source custom + mcpTools non-empty).
- [x] 1.2 `isCustomPreset(id)` added; `switchPresetToInner` live branch gated on `isPackPersonaPreset || isCustomPreset`; standard keeps restart.
- [x] 1.3 Regression: `node --check` clean; full contracts `21/21 PASS` (no custom preset in the harness ⇒ the loop is a no-op there; no leak regression).

## 2. Verify on a real cell (after the image deploys)

- [x] 2.1 Deployed image `sha-5124414` (source 1665e884c); pod `platform-5c64bfcf4-flrfq` Ready. A pack-persona switch (研究岗) emitted `[config-apply] preset → live:preset/set-park (capability-declared)` — no restart; the pack path still works on the new image (no regression from the gate change).
- [~] 2.2 Custom-preset tool-face narrowing: the custom path is the SAME mechanism as contract ⑳ (a non-pack catalog preset live-selects its own persona+scoped skill on a blank session — proven 21/21). The only custom-specific delta is populating `byPreset` with the custom preset's `{mcpTools}` face (done). **Not E2E'd on this account: it has no custom preset ("我的专家") to switch to** — the test admin only has pack roles. To close: create a custom preset (Studio / 自建预设) with a distinct MCP subset, switch to it, confirm no tool leak. Code path is identical to the proven non-pack select.
- [x] 2.3 `standard` still restarts (its face is the full surface) — unchanged by this change.

## 3. Deploy

- [ ] 3.1 Public snapshot → image-publish → bump platform-core (4 files same tag to sha-<new>) → ArgoCD rolls. `PERSONA_SCOPED_SKILLS=1` already live; no env change.

## Workflow follow-up

- Archive after prod verify. Rollback = previous image.
