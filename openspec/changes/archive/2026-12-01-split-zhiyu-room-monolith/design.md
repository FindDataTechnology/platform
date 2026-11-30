# Design

## Context

See proposal.md. The room page already exports/imports `RunRow`+helpers from `components/zhiyu/RoomRun.tsx`. The remaining page (~1700 lines) keeps, in order: state/effects (fetch, transport subscription, overlays, fleet/memory, widget), derived rows, header/menu, view switch, stream rendering (event rows with approval/routing actions, bubbles), meeting panel, private window, composer, roster aside, invite dialog, settings/control-deck dialog. The role/mode seam (`runView`, `isOwner`) already exists in the page and is the right cut axis.

## Goals / Non-Goals

**Goals:** move presentation leaves out of the page; keep every closure the leaves need as explicit props; page < 200 lines; unify primitives.

**Non-Goals:** any transport/data/behavior change; moving fleet/memory fetch logic if it couples the page (prefer pass data+callbacks); new visual language (stay in DESIGN.md one-lamp).

## Decisions

- **D1. Props over context.** Leaves take `t`, data, and callbacks as props; no new React context. Rationale: explicit, greppable, matches the repo's existing prop-driven components; context would hide the dependency graph the split is meant to clarify.
- **D2. Extract bottom-up in this order** (each independently type-checks and ships): `RoomRoster` (self-contained render + action callbacks) → `MeetingStatus` (wraps `MeetingPanel`) → `ControlDeck` (moves the already-consolidated settings dialog body; takes the widget/fleet/memory handlers) → `RoomStream` (the hard one: event-row rendering with approval/routing actions needs many callbacks — pass them as a small handler object). `RunTable` already done.
- **D3. Keep `visibleRows`/`runView` derivation in the page.** It's the role/mode brain; leaves render what they're given.
- **D4. Craft pass last**, on the extracted files, so it isn't re-done.

## Risks / Trade-offs

- **Prop-drilling a large handler object** into `RoomStream` is ugly but honest; the alternative (context) hides coupling. Accept the prop object.
- **Behavior drift during moves** is the main risk. Mitigation: move code verbatim first (no "while I'm here"), typecheck after each extraction, keep source-assertion script green, then craft-pass in a separate commit so a regression is attributable.
- **e2e selectors** are stable (testids preserved); the voice spec already opens the menu.
