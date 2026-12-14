# honest-wait-timing

## Why

The activity-group header in chat summarizes a finished group as a plain-language
line ("已思考 2 秒 · 执行了 3 步"). That duration is computed only between
`turn.activityStartedAt` (first non-text block lands) and `turn.activityEndedAt`
(first text block / finalization). The user's real wait — queue behind another
session's turn, cold-wake of the cell, model first-token, network — is not in
that window at all.

Production observation: a reply the user actually waited **18 seconds** for
showed "已思考 2 秒". The number describes only the visible reasoning, so users
read it as "the interface is lying / it is stuck", and when something is slow
the UI gives no way to see *where* the 16 missing seconds went. An honest
clock is also the precondition for the cold-wake work (`cut-cold-wake-latency`)
to be measurable from the user's side.

## What Changes

- Track the client send timestamp (`sentAt`) on the optimistic user turn at
  send time, and preserve it across the queued→echo path (a queued prompt's
  optimistic turn is spliced out and re-added by the authoritative `user`
  echo — without preservation the send time is lost and the wait reads 0).
- Stamp that `sentAt` onto the assistant turn it answers at `agent_start`, so
  the header derives wait from data already on the turn object.
- The finished group header shows **two segments** when the non-activity wait
  is material (≥ 2s): "已等待 W 秒 · 思考 T 秒" (+ " · 执行了 N 步" when the
  group executed steps). Fast turns keep the existing single-segment summary —
  the two-segment form must not turn every finished turn into a stopwatch.
- Queued prompts keep their existing "排队中" bubble (that surface already
  says 排队中); the queue wait is simply part of the honest 等待 segment once
  the turn starts.
- Errored groups keep the error summary (duration honesty is secondary to
  naming the failure).

## Impact

- `packages/core/src/store/chat-store.ts` — `TurnWithSendAt` type; `sentAt` on
  the optimistic user turn; queued splice preserves it; `user` echo re-attaches
  it; `agent_start` stamps it onto the assistant turn.
- `web/src/components/chat-kit/ActivityGroup.tsx` — `headerInfo` computes the
  wait segment and picks the two-segment key when the gap is material.
- `web/src/locales/{en,zh-CN,ja,fr,es}/common.json` — new keys
  `turn.activityDoneWait`, `turn.activityDoneWaitTimed`.
- `e2e/activity-wait-honesty.spec.js` — store-driven spec: a turn whose first
  content arrives 3s after send with 2s of reasoning shows the real wait, not
  just "思考 2 秒".

## Non-goals

- Not fixing the 18s itself (that is `cut-cold-wake-latency`, a separate
  in-flight change); this change makes the UI tell the truth about it.
- Not adding per-phase telemetry (queue vs cold-wake vs model) to the header —
  the header shows one honest wait number plus the activity duration.
- Not persisting `sentAt` into chat history; history reloads fall back to the
  activity-only summary (same honest fallback as today for reloaded turns).