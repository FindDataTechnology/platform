# Tasks

## 1. Save round-trip

- [x] 1.1 Extract the draft save payload into a pure builder in `web/src/lib/packDraftPillars.ts` + `assembleEntries()` in `PackDraftsView.tsx` that copies `draft.entries.memory`, `.console`, `.fleet` when present and applies the editor's current values when set; save() uses it. Verify: saving a draft without declarations yields the same entries as before (byte-identical JSON), and a draft with a `console` declaration reopened and saved keeps it.
- [x] 1.2 Add a node test (`paas/scripts/test-pack-draft-pillar-roundtrip.mjs`) over the builder: declaration present → preserved; editor-set value → wins; absent → absent for all three keys. Verify: `node --test scripts/test-pack-draft-pillar-roundtrip.mjs` is green (6/6).

## 2. Pillar editor mount

- [x] 2.1 Mount `PackPillarsEditor` in `PackDraftEditor` with `memory` / `console` state initialized from `draft.entries`, the per-role guidance handler updating `agents[].memory.guidance`, and `previewManifest` compiled from current state through `compileDraftManifest`. Verify: in the editor, declaring blocks and memory axes updates the preview; clearing them removes the keys from the saved draft.
- [x] 2.2 The preview manifest is the same `assembleEntries()` → `compileDraftManifest()` path covered by 1.2; the endpoint itself is pinned by `scripts/test-packs-route-surface.mjs` (`POST /api/packs/preview-pillars`). Verify: route test still lists the endpoint; end-to-end behavior checked in 5.2.
- [x] 2.3 Add the `packs.editor.pillars.*` + `roleTools*` locale keys in all five locales (the editor component referenced them but they were never authored). Verify: `node scripts/check-locales.js` → all 5 locales OK.

## 3. Per-role tool narrowing picker

- [x] 3.1 Extend `AgentResourcesPicker` with the `mcpTools` dimension: tool chips per role-mounted MCP reference from the catalog `toolList` (falling back to the pack allowlist); absent map = inherit, empty array = no tools; only the draft's own references are offered. Verify: selecting leaves for one role writes `resources.mcpTools` on that agent only; unselecting all tools of a server writes an empty array, and "inherit" removes the key.
- [x] 3.2 Add the picker's data plumbing (`packTools` / `toolLists` from `marketCatalog`) and unit-test the map-shaping helpers (inherit/narrow/clear/toggle). Verify: `node --test scripts/test-pack-draft-pillar-roundtrip.mjs` asserts all four states.
- [x] 3.3 Widen `PackManifestAgent.resources` with `mcpTools` and the agent `memory.guidance` type so the editor can carry them without a cast. Verify: `scripts/test-pack-pillars-type-mirror.mjs` still passes (21/21 with sections test).

## 4. Documentation

- [x] 4.1 Add a "三支柱声明" section to `~/.claude/skills/facet-pack-builder/SKILL.md`: the three declarations, what each surface reads (market detail, live console), the editor preview, and the tool-narrowing rules. Verify: section names `memory`, `mcpTools`, `console`, `preview-pillars`, and the console share link.

## 5. Verification and release

- [x] 5.1 Run the affected node tests and the pack-detail pillar render test in CI (GitHub Actions on the public snapshot); confirm every job green. Verify: CI run URL with 16/16 success.
- [x] 5.2 Roll the platform image and verify on prod: in 壹座 declare memory + console blocks + per-role tool leaves, watch the preview, save and reopen (values persist), verified via `/api/pack-drafts`; on 谦面 the published ERP pack detail shows 「岗位工具面」and「看板」sections; a live team console renders its declared blocks with real member/report data. Test-pack publish was blocked by the pre-existing official en-coverage/manifest gate (unrelated to this change), so the detail-page check used an already-published pack. Verify: UI snapshots + API responses above.
