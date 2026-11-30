# Tasks

## 1. Leaves (verbatim moves first — no behavior edits)

- [ ] 1.1 Extract `RoomRoster.tsx`: grouped presence (humans/agents/guests-collapsed) + member actions (call/takeOver/handBack/remove/voice) as props/callbacks; page imports it
- [ ] 1.2 Extract `MeetingStatus.tsx`: meeting block wrapping `MeetingPanel`; same props as today
- [ ] 1.3 Extract `ControlDeck.tsx`: the settings dialog body (room settings + embed/link + fleet + memory) with its handlers passed in
- [ ] 1.4 Extract `RoomStream.tsx`: event rows (incl. approval + route actions), bubbles, overlays; takes a handler object + `isOwner`/`active`/`runView`
- [ ] 1.5 Page is an orchestrator < 200 lines (fetch, transport, derive `runView`/`visibleRows`, compose leaves)

## 2. Craft pass (separate commit)

- [ ] 2.1 Replace hand-rolled `h-7 px-2 text-xs` action buttons with `ui/button` size sm/variant
- [ ] 2.2 Replace raw `<input>`/`<select>` (fleet id, route target, billing/scope selects) with `ui/input`/`ui/select`
- [ ] 2.3 Unify text hierarchy (title / meta / status pill) and use `states-kit` for empty/loading/error in the extracted leaves
- [ ] 2.4 Confirm one-lamp discipline: no new accent hue; status uses existing semantic tokens

## 3. Verify & ship

- [ ] 3.1 `tsc --noEmit` green after each extraction
- [ ] 3.2 `node --test scripts/test-zhiyu-room-voice-ui.mjs` still 4/4; run `e2e/zhiyu-room-voice.spec.js` + `e2e/zhiyu-room-attachment.spec.js`
- [ ] 3.3 Ship via paas image pipeline; ego re-check owner 对话/运行 + menu + control deck on prod
