# Proposal

## Why

The three pillars (memory / toolkit / dashboard) are fully derived, validated, rendered on 壹座 and 谦面, and executed at runtime — but a normal author cannot create one. The editor component that writes the declarations (`PackPillarsEditor`) is never mounted, the draft save path rebuilds `entries` without `memory` / `console` / `fleet` (so an imported declaration evaporates on first save), and the per-role `mcpTools` dimension that `pack-authoring` already requires has no picker. As a result only hand-edited manifests and scripts produce the 14 packs with a declared dashboard and the 27 with a narrowed tool face.

## What Changes

- The pack editor mounts the existing pillar editor: pack-level memory axes, per-role memory guidance, dashboard block picker + headline, and the debounced server-side pillar preview.
- Saving a draft preserves `memory`, `console` and `fleet` declarations verbatim; absence stays absence (old drafts remain byte-identical).
- The per-role resource picker gains the `mcpTools` dimension required by `pack-authoring`: tool leaf chips restricted to the draft's own MCP references and their catalog-served tool lists; a role can only narrow, never widen.
- The `facet-pack-builder` skill documents how to declare the three pillars, what each surface reads, and where the publish-time preview lives.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pack-authoring`: the editor SHALL expose the pillar declarations that the manifest already accepts, and saving a draft SHALL NOT drop a declaration the draft carries. Add the per-role `mcpTools` picker to the editor surface (the validation rules already exist).

## Impact

- `web/src/components/packs/PackDraftsView.tsx` — editor state, save payload, mount point, per-role tool picker.
- `web/src/components/packs/PackPillarsEditor.tsx` — consumed as-is (already built); a small prop/type adjustment only if the mount needs it.
- `web/src/components/packs/AgentSpecSheet.tsx` — unchanged; reused for the preview.
- No server, gateway, derivation, validation, or runtime changes: `POST /api/packs/preview-pillars` and `derivePillars()` already provide the preview; `effectiveMcpTools()` already executes narrowing; `buildConsoleViewModel()` already serves the live board.
- Tests: a node test for the save-payload builder (declarations survive a save); existing pack-authoring tests remain green.
