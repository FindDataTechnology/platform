# Design

## Context

See proposal. `persona-live-via-scoped-skills` gates live-select to `isPackPersonaPreset`;
`applyMcpToolRestrict(agentCtx, presetId)` reads `byPreset[presetId]` and falls back to the
whole-home map when absent. `packPersonaToolFaces()` builds `byPreset` from installed packs only.
`deriveScope(customId)` returns `{ source: "custom", mcpTools }` (a narrowed subset via
`customPresetToolScope`). Custom-preset skills already ride the boot `skillDirsByPreset` map
(knownPresetIds includes catalog defs), so skills swap on select like pack personas.

## Decisions

### D1 — Put the custom preset's face in `byPreset` (same source the gate reads)

In `packPersonaToolFaces`, after the installed-pack loop, iterate `catalogPresetDefinitions()` and
`await deriveScope(def.id)`; when `source === "custom"` and `mcpTools` non-empty, set
`byPreset[def.id] = { mcpTools }`. Key = `def.id` (= the mounted preset id = what
`applyMcpToolRestrict` receives). Degrade open: a deriveScope failure skips that preset (it stays
on restart via the gate).

**Alternative rejected:** computing the face at select time in the bridge — the child has no
dsh-profile / DB; the byPreset doc is the host→child channel for exactly this.

### D2 — Gate = pack OR custom; standard stays restart

`isCustomPreset(id)` = `deriveScope(id).source === "custom"`. `switchPresetToInner` live branch when
`decision.live && (isPackPersonaPreset(id) || isCustomPreset(id))`. `standard` (full surface, no
clean byPreset entry) keeps the named restart.

## Risks / Trade-offs

- **[Boot cost]** N extra `deriveScope` calls at cell boot (custom presets are few). Acceptable;
  cold-boot profiling is a separate item.
- **[Face mismatch]** If `deriveScope(custom).mcpTools` diverges from what `applyMcpToolRestrict`
  expects — covered by the real-cell verify (session sees only the custom preset's tools).
- **[standard regression]** none — standard is not in the new gate.

## Migration

Code ships with `PERSONA_SCOPED_SKILLS=1` already live; no env change. Verify on a cell: switch to a
custom preset → `[config-apply] preset → live:preset/set-park`, no restart, session tools = that
preset's. Rollback = previous image.
