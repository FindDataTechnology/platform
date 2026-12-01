# Design

## Context

See proposal.md. The relevant pieces already exist and must be reused, not duplicated:

- `lib/pack-pillars.js::derivePillars()` is the one derivation every surface consumes.
- `POST /api/packs/preview-pillars` returns that derivation for a draft, authenticated, no persistence.
- `PackPillarsEditor` already renders the memory axes, per-role guidance, the registered-block dashboard picker, and the debounced preview via `AgentSpecSheet`. It is exported but imported nowhere.
- `PackDraftsView` is the creator surface mounted by `AgentMarketPage`; its `save()` rebuilds `entries` from editor state and omits `memory` / `console` / `fleet`, while `compileDraftManifest()` (used at publish) already carries them.
- `AgentResourcesPicker` already edits per-role `resources.skills` and `resources.mcpServers`; the catalog exposes `toolList` per MCP reference, already used by the pack-level allowlist picker.

## Goals / Non-Goals

**Goals:**

- An author can declare memory and dashboard in the editor, see the exact market rendering before publishing, and have the declaration survive save and publish.
- An author can narrow one role's tools to specific leaves, and that declaration survives the same path.
- Old drafts without declarations save byte-identically.

**Non-Goals:**

- No new derivation, validation, API, runtime or storage behavior. The server already validates and executes these declarations.
- No facet-shell authoring surface: `PackDraftsView` mounts only in 壹座 (`AgentMarketPage`), and this change keeps that boundary. 谦面 stays a consumption surface.
- No fleet composition editing here (`fleet` merely round-trips; its editor is out of scope).

## Decisions

### Mount the existing `PackPillarsEditor` instead of rebuilding fields

The component was built for exactly this contract and its preview already calls the server derivation. Re-implementing the fields in `PackDraftsView` would create a second reading of the manifest — the drift `pack-pillars.js` exists to prevent. Only its inputs need wiring.

### Pillar state lives in `PackDraftEditor` and is assembled by one pure function

`memory` / `console` state sits beside the other editor state, initialized from `draft.entries`. A pure `buildDraftEntries(state, existingEntries)` helper produces the save payload, preserving unedited `memory` / `console` / `fleet` and adding the editor's current values when present. Extracting the builder makes the round-trip rule node-testable without DOM.

Alternative considered: keep the builder inline in `save()`. Rejected because the bug being fixed (silent evaporation) is exactly what an untested inline assembly allowed.

### Preview manifest = the same compile the publish uses

The editor passes the current state through `compileDraftManifest()` before calling `previewPackPillars()`. This guarantees the preview shows what publish would freeze, including `mcpTools` on agent entries. Debounce remains 400ms as implemented.

### `mcpTools` picker extends `AgentResourcesPicker`, reusing the catalog tool list

The picker already receives `ownMcpNames`; it gains the selected reference's `toolList` (from the same `marketCatalog` entries the pack-level picker uses). Chips are restricted to that list, and a server absent from the map means inherit the pack-level allowlist. Validation stays server-side; the picker only offers legal names.

### No change to save semantics for unknown keys

The builder copies `draft.entries` keys it does not own. This preserves forward-compatible sections (and is the reason a declaration added by a future editor isn't dropped by an older surface).

## Risks / Trade-offs

- **Preview request volume** → 400ms debounce plus "keep last good preview on error"; the endpoint is authenticated and pure, and typing does not publish.
- **`fleet` round-trip is untested by this change** → the builder test asserts all three passthrough keys, so a future editor that starts editing one keeps the other two.
- **Catalog tool list can be empty for an unlisted server** → chips are not rendered; the author can still narrow the server dimension (existing behavior), and the publish gate names undeclared faces.

## Migration Plan

Deploy with the normal platform image roll. No data migration: drafts are stored as JSON and old drafts simply carry no declaration. Rollback is the previous image; declarations authored in the new editor remain valid manifests (the server already accepts them) and are ignored by an older editor on save only if that older surface is restored — avoid reverting after authors start declaring pillars.

## Open Questions

None.
