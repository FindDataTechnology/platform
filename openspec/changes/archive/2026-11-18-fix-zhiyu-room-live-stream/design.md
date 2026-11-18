## Context

See `proposal.md` — Why. The relevant current state:

- One state machine, three clients: `packages/core/src/zhiyu-room-client.ts` (`ZhiyuRoomClient`)
  owns the cursor, tail-first start, catch-up, prepend-on-demand and dedupe. Each client supplies
  a `RoomTransport`.
- Web's transport is `web/src/lib/zhiyu-room-transport.ts` (`createEventSourceTransport`). Its
  `increment()` is what OPENS the `EventSource`; nothing else does. So the stream's existence is
  conditional on somebody calling `poll()`/`catchUp()`.
- Mobile clients drive the machine with `PollDriver` (`packages/core/src/zhiyu-poll.ts`), which
  exposes `start/pause/resume/stop` and a 1s→3s failure ladder.
- `ZhiyuRoomPage.tsx` calls `void client.start()` and nothing else → `increment()` never runs →
  no stream, one snapshot at mount. `d624848f9` removed the hand-rolled loop and did not add a driver.
- Guest surfaces (`ZhiyuEmbedPage.tsx`, `/zhiyu/join/*`) still hand-roll their `EventSource`; they
  are live, which is why the symptom looks like "the share link works but the room doesn't".

Constraint that shapes the fix: `scripts/test-zhiyu-clients-share-the-machine.mjs` currently asserts
`assert.equal(/createPollingTransport/.test(src.web), false, "web does not poll")`. Any fix must keep
a real meaning for that assertion or replace it with a stronger one — it exists to stop a second
hand-rolled cursor, not to stop the page from being driven.

## Goals / Non-Goals

Goals:
- The member room view updates without a manual refresh, for human rows, agent rows and system events.
- The browser reuses the shared machine and the shared driver; no second cursor, no second ladder.
- A wiring gate that fails when a room screen is not driven (the current gate cannot fail that way).

Non-Goals:
- Changing the SSE route, the round protocol, or the guest surfaces.
- Reworking mobile clients (they already drive correctly).
- Touching the attachment/voice lanes.

## Decisions

**D1. Drive web with the existing `PollDriver`, at `holdMs: 0`.**
The EventSource transport resolves `increment()` from its buffer as soon as a row arrives, and
resolves empty when the wait window closes. With a 5s hold that would mean "SSE rows are only handed
to the state machine every 5s" — a real, visible latency on a stream that has no polling cost. With
`holdMs: 0` the driver is a zero-delay tick loop against an in-memory buffer: rows land the moment
SSE delivers them.

Alternatives rejected:
- *Restore the hand-rolled `EventSource` + `setRows` loop* — reintroduces exactly the second cursor
  the shared machine exists to prevent, and the wiring gate is written to forbid it.
- *Have the transport push into the client on `onmessage` (event-driven, no driver at all)* — cleaner
  in spirit, but `ZhiyuRoomClient` has no public "apply these rows" seam; adding one changes a
  three-client contract (`applyIncoming` exists only in `zhiyu-mobile-model`). A driver call is the
  seam that already exists.

**D2. Driver lifecycle = component lifecycle.**
`driver.start()` on mount, `driver.stop()` in the effect cleanup. `pause()`/`resume()` on
`visibilitychange` is deliberately NOT added: the browser's SSE connection is cheap to keep open and
pausing would suppress a stream the user is looking at in a background tab. Mobile pauses because a
phone in a pocket should not poll; a browser tab already has no polling traffic.
(If tab-background throttling ever becomes a problem, the change is `pause()` in a
`visibilitychange` listener — no protocol impact.)

**D3. Connection state is already carried; render it.**
`createEventSourceTransport`'s `onConnectionChange` is wired to `setStreamOpen`, and the page
already reads `streamOpen` in places. The spec requires it to be VISIBLE. Minimal honest form: a
one-line banner/inline marker while `streamOpen === false` and the room is active.

**D4. The wiring gate gets a positive assertion.**
Today it only forbids (`new EventSource`, `setInterval`, `?after=`) — a page that does nothing at all
passes. Add: each room screen MUST reference a driver (web: `PollDriver`; mobile: already does) AND
MUST call `start()` on it. Prove red by deleting the driver line from the page.

Note the existing `assert.equal(/createPollingTransport/.test(src.web), false)` must be KEPT: web's
transport is the EventSource one, and that line guards against swapping in a polling transport that
would silently degrade the stream. The new assertion is additive.

**D5. No server-side change.**
`/api/zhiyu/rooms/:id/events` already pumps new rows every 1s and emits overlays. Nothing to fix
there; and this keeps the fix inside one image with no migration.

## Risks / Trade-offs

- [A zero-delay tick loop burns CPU when idle] → The loop resolves against an in-memory buffer with
  `setTimeout(0)`-style yielding; it is one promise per tick per open room tab, comparable to the
  mobile long-poll but without a network round trip. If profiling shows it, the alternative is the
  `holdMs: 250` compromise, which costs ≤250ms of perceived latency.
- [`start()` inside an effect can race a fast unmount] → `PollDriver.start()` is idempotent and
  `stop()` cancels the timer; the existing effect already returns a cleanup that closes the transport,
  so the driver stops first (order: `driver.stop()` then `transport.close()`).
- [Red-proof discipline: a green gate that never could be red is the original bug] → Task order is
  fix-then-gate is WRONG here; the gate change lands and is proven red against the current page
  BEFORE the page fix.
- [Same four-image fanout gate as always] → Release via `fd-build-channel pick platform`; this change
  touches only `web/`, but fd-infra-deploy refuses a partial fanout, so the routine four-image push
  applies.

## Migration Plan

1. Land the gate assertion + prove it red on the current `ZhiyuRoomPage.tsx` (record the failure text).
2. Fix the page; gate goes green; run the full zhiyu suite (`scripts/test-zhiyu-*.mjs`).
3. Build + release the four images; verify in prod that a message sent in the room appears without a
   refresh, and that `document.visibilityState` changes do not kill the stream.
4. Rollback = revert to the previous image tag (`sha-52f402e` lineage). No data change to roll back.

## Open Questions

（无）
