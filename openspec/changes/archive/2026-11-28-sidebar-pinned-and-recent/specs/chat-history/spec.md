## ADDED Requirements

### Requirement: Sessions can be pinned

A session SHALL be pinnable per browser user, persisted in
`chat_sessions.pinned_at` (NULL = not pinned) and returned on every session-list
read as `pinnedAt`. The session row's context menu (and the chat header's
overflow, which renders the same menu) SHALL offer「置顶」for an unpinned session
and「取消置顶」for a pinned one. A successful write SHALL be reflected by a
session-list refresh; a failed write SHALL surface its error in the menu rather
than failing silently.

#### Scenario: pin a session

- **WHEN** the owner selects「置顶」on a session in the row menu
- **THEN** the session's `pinnedAt` is set, the list refreshes, and the session
  appears in the sidebar's pinned group

#### Scenario: unpin a session

- **WHEN** the owner selects「取消置顶」on a pinned session
- **THEN** `pinnedAt` is cleared and the session returns to the recent list

### Requirement: Pin writes are ownership-gated and validated

Pin writes SHALL use `PATCH /api/chat-history/sessions/:id` with body
`{pinned: boolean}` — the same route as the title rename, dispatched on the
presence of `pinned` so the two never collide. The route SHALL apply the same
ownership gate as the other session routes (403 on a foreign session, 404 on an
unknown id) and SHALL reject a non-boolean `pinned` with 400 without writing.

#### Scenario: pinning a foreign session is refused

- **WHEN** a non-owner requests `PATCH /api/chat-history/sessions/:id` for a
  session they do not own (auth on)
- **THEN** the route answers 403 and the session's pin state does not change

#### Scenario: invalid body is rejected

- **WHEN** the request body carries no boolean `pinned`
- **THEN** the route answers 400 and nothing is written
