# Design

## D1 — Where the send timestamp lives

The conversation model (`@finddatatechnology/fd-conversation-kit`) is a published
package shared by web and mini-program; extending it for one UI field would mean
a cross-repo publish. Instead the send timestamp rides as an optional field on
the turn objects inside `chat-store.ts` only:

```ts
export type TurnWithSendAt = Turn & { sentAt?: number };
```

A plain `Turn` is assignable wherever `TurnWithSendAt` is expected (the field is
optional), so store consumers that never read it are untouched. The assistant
turn carries `sentAt` = the send time of the user turn it answers, stamped once
at `agent_start` (the only moment the assistant turn is created fresh). That
keeps `headerInfo` a pure function of the turn it already receives — no store
lookup, no new prop threading, no memoization break.

## D2 — The queued→echo path must not lose it

`addUserTurnOptimistic` sets `sentAt`. If the server queues the prompt
(`queued` event), the optimistic user turn is spliced out (it is not history
yet) — a module-level `optimisticSentAt` stashes the value. When the
authoritative `user` echo re-adds the turn, the stash is re-attached; when the
optimistic turn matched by id, `sentAt` was already on it. Without this, a
queued turn's wait would read 0 — the exact class of silent lie this change
exists to remove.

## D3 — Two segments, thresholded

The finished header is:

- gap = wait − activity ≥ 1s → two segments:
  - no executions: `turn.activityDoneWait` — "已等待 W 秒 · 思考 T 秒"
  - executions > 0: `turn.activityDoneWaitTimed` — "已等待 W 秒 · 思考 T 秒 · 执行了 N 步"
- otherwise → the existing single-segment keys (`turn.activityThought`,
  `turn.activityDoneTimed`) so fast turns do not become stopwatches.

`wait` = firstContent − sentAt, where firstContent =
`activityStartedAt ?? activityEndedAt`. Rounding matches the existing
`Math.max(1, Math.round(...))` so a 300ms wait still renders as 1s.

## D4 — What stays honest and what stays quiet

- Errored groups keep `turn.activityErrored` — naming the failure outranks
  duration on a failure.
- While a prompt is queued there is no assistant turn yet, so nothing changes
  in the group header; the existing "排队中" queued bubble already tells the
  user it is waiting, and the queue time lands inside 等待 once the turn runs.
- History reloads have no `sentAt` (not persisted) → fall back to the current
  activity-only summary, identical to today's behavior for reloaded turns.