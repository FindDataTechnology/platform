## Context

See `proposal.md` — Why.

Current facts that shape the approach (all verified against production and source):

- **Share link.** `POST /api/zhiyu/rooms/:id/share-link` (`gateway/zhiyu/index.js:1204`) revokes the
  room's existing `kind='link'` row and mints a new one, returning `{url, token, fingerprint}`.
  `GET /api/zhiyu/rooms/:id/widget` already returns `linkToken: {fingerprint, createdAt}` — the web
  page's status type includes it and **never renders it**.
  `GET /zhiyu/join/:token` (`:1389`) answers `res.status(404).json({error:"not found"})` for a token
  that is missing, revoked, or of the wrong kind — three causes already collapse to one response.
  Tokens store only `sha256(sec)`; there is no lookup by plaintext, so a lost URL cannot be recovered.
- **IM bridge.** `GET /api/zhiyu-im-bridge/bots/:botId/room` (`server/routes/zhiyu-im-bridge.js:33`)
  returns `{botId, name, zhiRoomId, enabled}` with no liveness. `PUT` validates the room via the
  gateway's loopback `/api/zhiyu/im-bridge/rooms/:id` before persisting, so a binding is valid at
  bind time and can only die afterwards (the production case: the room row was deleted directly).
  `handleInbound` (`server/zhiyu-im-bridge.js:63`) returns `false` on gateway 404, and the caller
  silently falls back to the legacy bot-session path — the one thing a bound operator never expects.
- The gateway's room ids are the authority; the cell cannot read `zy_rooms` directly (different
  processes, different DBs). Any liveness answer must be asked over the existing loopback bridge.

## Goals / Non-Goals

Goals:
- Every failure on these two outbound lanes tells the person holding the credential what happened
  and what to do next.
- The management surfaces stop hiding state they already fetch.
- Deployable inside the existing platform image, no schema migration.

Non-Goals:
- Recovering or listing previously issued share URLs (impossible by design).
- Multi-link support, link expiry policies, or per-link allowlists.
- Changing the IM bridge's routing, echo suppression, chunking or billing.

## Decisions

**D1. The join-404 becomes an HTML page — served at the lane, not the SPA.**
`/zhiyu/join/:token` already owns its response (it hand-serves the guest shell). The failure branch
returns a small server-rendered page: status 404, `Content-Type: text/html`, the same
`frame-ancestors 'self'` posture, a one-line explanation and no URL parameter echoed back. Reusing
the SPA shell was rejected: the SPA has no notion of "this token is invalid", and shipping an invalid
token into the client just moves the confusion one layer down.

**D2. Keep "one live link per room", make the replacement explicit.**
Changing to multiple concurrent links would change the token model (which rows count as "current")
and is not needed for the reported problem. Instead: the response from `POST .../share-link` carries
`replaced: true|false` (was there a live link before), and the panel says so. This is a
backward-compatible additive field; existing callers ignore it.

**D3. Liveness is asked, never inferred, and reported as a tri-state.**
`GET .../room` gains `roomLive: true|false|"unknown"`. Implementation asks the gateway's existing
loopback room endpoint (`GET /api/zhiyu/im-bridge/rooms/:id`, which already exists and already
answers 404 for a missing room). On a network/5xx failure the answer is `"unknown"` and the UI shows
"无法确认" — never a false "失效". A false invalidation is worse than an honest unknown: it would
prompt an operator to unbind a working bot.

**D4. The degradation gets a stable tag, not a reworded warn.**
`handleInbound`'s fallback log gains a machine-greppable tag (`[zhiyu-im-bridge][binding-stale]`),
carrying `botId` and `zhiRoomId`. Rewording an existing warn would be unfalsifiable later; a tag can
be asserted in a test and grepped in prod. The tag is emitted ONLY for the stale-binding case (the
gate-off and unreachable cases keep their own distinct wording), so an alert rule can target it.

**D5. The panel renders state it already has.**
`RoomBindingSection` (`web/src/pages/BotsPage.tsx:430`) already receives `bot.zhiRoomId`; it gains
the tri-state row + "解绑/重新绑定" affordance. The zhiyu settings panel gains one row from
`widgetStatus.linkToken` (already fetched at `ZhiyuRoomPage.tsx:192`), including an explicit
"尚无进房链接" empty state.

## Risks / Trade-offs

- [Asking the gateway on every bot-list render adds a loopback round trip] → The liveness check is
  per-expanded-bot-panel, not per-list-row; it rides the same `fetchWithTimeout` discipline as `PUT`.
  If it ever shows up, cache the answer for the panel's lifetime.
- [An HTML 404 for `/zhiyu/join/*` changes the response shape for any script probing that path] →
  Acceptable and intended: the path is a human entry point. Automated checks use the API lanes, which
  keep JSON.
- [Tri-state `roomLive` widens the contract] → Additive; existing consumers read `zhiRoomId` only.
  Tests pin all three values so a regression to a boolean is caught.
- [The 3ms revoke/mint pair in production suggests the panel's button can be double-clicked] → The
  existing `widgetBusy` guard covers the component; this change does not add server-side idempotency,
  and the spec only requires the replacement be visible, not prevented.

## Migration Plan

1. Gateway: join-404 HTML + `replaced` field. Web: render `linkToken` + replacement notice.
2. Cell: tri-state liveness + stable degradation tag. Web: bot panel tri-state + rebind affordance.
3. Locales (five), then the routine four-image release.
4. Verify in prod: open a revoked join URL → HTML page; open the settings panel → link status row
   present; open the bound bot's panel → "已失效" for the known stale binding
   (`智语·WeCom` → `zy_37b2d22ac5ebeaa60e`), with a `[binding-stale]` log line to match.
5. Rollback = previous image tag. No data migration to undo. (The stale production binding itself is
   data, fixed by re-binding or unbinding — a manual step, listed in tasks.)

## Open Questions

（无）
