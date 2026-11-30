# Proposal

## Why

`web/src/pages/ZhiyuRoomPage.tsx` is still ~1700 lines after the role/mode redesign (redesign-zhiyu-surfaces-by-role extracted only the run-report row). The page owns transport, event rendering, roster, control-deck wiring, invite/settings dialogs, and composer in one file. That is the remaining "复杂度" cost: every change re-reasons about a 1700-line component, and the seam that made the redesign work (role/mode) is not reflected in the file layout. The craft pass (§5 of the prior change) also left hand-rolled `h-7` buttons and raw inputs inconsistent with the design kit.

## What Changes

- Extract self-contained leaves from the room page into `web/src/components/zhiyu/`:
  - `RoomStream` — event timeline + message bubbles + overlays + composer wiring
  - `RoomRoster` — grouped presence (humans/agents/guests-collapsed) + member actions
  - `MeetingStatus` — meeting block that enters the full meeting view
  - `ControlDeck` — the settings dialog now holding room settings + embed/link + fleet + memory
- `ZhiyuRoomPage` becomes an orchestrator (role/mode/transport + data fetch), target < 200 lines.
- Craft pass: replace hand-rolled `h-7 px-2` action buttons and raw `<input>`/`<select>` with `ui/button`, `ui/input`, `ui/select`; unify text hierarchy and use `states-kit` for empty/loading/error.
- **No behavior change**: REST/WS,席位/邀请,私窗可见性,计费/预算,嵌入 entirely unchanged. This is a pure refactor + visual craft pass, hence `skip_specs`.

## Capabilities

### Modified Capabilities

_None._ This is an implementation-structure and visual-craft change with no requirement change (see `.openspec.yaml` `skip_specs: true`).

## Impact

- Code: `web/src/pages/ZhiyuRoomPage.tsx` and new `web/src/components/zhiyu/{RoomStream,RoomRoster,MeetingStatus,ControlDeck}.tsx`. No server, no API.
- Tests: `tsc --noEmit`; existing `e2e/zhiyu-room-voice.spec.js` + `e2e/zhiyu-room-attachment.spec.js`; `scripts/test-zhiyu-room-voice-ui.mjs` (source assertions must keep passing). Visual re-check via ego on prod after ship.
- Ships via the paas image pipeline like any web change.
