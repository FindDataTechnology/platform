# Proposal

## Why

`persona-live-via-scoped-skills` made pack-role persona switches live (no restart) by using dsh
0.2.2's `select`/`recompose` + per-preset scoped skill rows, but **gated live-select to pack
personas only** (`isPackPersonaPreset`). Custom presets ("我的专家") still restart, because their
MCP tool face is not in the tool-filter `byPreset` — `applyMcpToolRestrict(agentCtx, customId)`
falls back to the whole-home map (the boot persona's tools), which a live select would leak. But
the behavior contract from `persona-live-via-scoped-skills` already says a preset is parked when
its **full face is composable per session** — custom presets are now composable (skills via the
boot `skillDirsByPreset` map, tools via `customPresetToolScope`). This change fulfils that spec for
custom presets; it changes no requirement.

## What Changes

- **Add custom-preset MCP faces to the tool-filter `byPreset`** (`packPersonaToolFaces`): for each
  catalog preset def, `deriveScope(def.id)`; when `source === "custom"` and it narrows, record
  `byPreset[def.id] = { mcpTools }`. So `applyMcpToolRestrict(agentCtx, customId)` now narrows to
  the custom preset's own tools instead of the whole-home map.
- **Extend the live-select gate** to pack **or** custom presets (`isCustomPreset`); `standard` keeps
  the named restart (its face is the full surface, no clean byPreset entry).
- No spec change: `agent-preset-selection` (synced by `persona-live-via-scoped-skills`) already
  requires "park when the full face composes per session". `skip_specs: true`.

**Non-goals:** not making `standard` live (full-surface face, unsafe per-session); not changing the
WS vocabulary; not touching `TURN_DISPATCH`.

## Impact

- Code: `dsh-profile.js` (`packPersonaToolFaces` custom loop, `isCustomPreset`),
  `server/agent-session.js` (`switchPresetToInner` gate).
- Verification: contracts 21/21 unchanged (no custom preset in the harness ⇒ loop is a no-op there);
  the tool-face correctness is verified on a real cell (switch to a custom preset → live:preset/set-park,
  the session sees only that preset's tools).
- Deploy: same image build; `PERSONA_SCOPED_SKILLS=1` already live, so no flag change — the feature
  activates with the new image.
