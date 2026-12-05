# Tasks

- [x] Add `TurnWithSendAt` type; set `sentAt` on the optimistic user turn in
      `addUserTurnOptimistic`
- [x] Preserve `sentAt` across the queued→echo path (stash on splice, re-attach
      on the `user` echo)
- [x] Stamp the preceding user turn's `sentAt` onto the assistant turn at
      `agent_start`
- [x] `headerInfo`: show two-segment "等待 W · 思考 T" when the non-activity
      wait is ≥ 2s; keep the single-segment summary otherwise
- [x] Add i18n keys `turn.activityDoneWait` / `turn.activityDoneWaitTimed` to
      en/zh-CN/ja/fr/es
- [x] Add `e2e/activity-wait-honesty.spec.js`: 3s wait + 2s reasoning asserts
      the header shows the real wait, not just 思考 2 秒 (red on baseline)
- [x] Verify: spec red on baseline, green after; typecheck clean
- [x] Sync delta spec into `openspec/specs/chat-activity-collapse/spec.md` and
      archive the change