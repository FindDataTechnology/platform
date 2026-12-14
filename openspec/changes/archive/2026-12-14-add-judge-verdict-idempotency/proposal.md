---
story: none
story_exempt_reason: "判官 verdict 幂等升级——调度机制面，产品故事由 tide 蓝图另行承接"
---
# Proposal: add-judge-verdict-idempotency

## Why（数据）

- **Memo B3** (`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md` §B3)：19:45 那波 74 会话/h 的判官空转是「回合有产物（写了 review.md）但产物无信息量（重复判词）」，有产物 ≠ 有推进。修法：判官卡增加「同一 change 同一 verdict 连续 N 次（N=2）→ 不再派判官，强制走 rework 或 escalate 事件」。验收：同一 change 同 verdict 的判官回合数 ≤2；超出的以 `task.escalated` 落账。

- **实测 2026-12-13** `~/.facet/tide.db` wave_reviews：total 145 block rows vs 77 pass rows。连续同判词组：`bl-acp-harness-execute-rollout--verify` 13× block (2026-12-12T09:24:57Z → 13:43:39Z)，`bl-add-payment-ledger-infrastructure--verify` 13× block，`bl-flotilla-multi-device-session-layer--verify` 11× block，`bl-tide-needs-gate-env-gated--3.1` 9× block。对 13-block streak：`git log --since=2026-12-12T14:00 --until=2026-12-12T20:00 -- openspec/changes/acp-harness-execute-rollout/` 返回 **零提交**（树未变），且该 change 无 `task.rework` / `task.forced_redo` 事件——判官仅重复同一 verdict 13 次。

- **代码锚点**：
  - `scripts/tide-drive.mjs:155-171` `latestReviewVerdictOf` 仅读最新 verdict 行
  - `scripts/tide-drive.mjs:339-356` 池过滤器丢弃最新 verdict 为 block 的 judge 卡（12-12 23:58 修复——停止重派但无计数器、无升级）
  - `scripts/tide-drive.mjs:172-226` `planRound` 的 rework 模式在 blocked 卡或 `reviewVerdict === "block" && judgementPending` 触发、强制重跑 implement 卡——所有 implement 卡 done 时此循环或空转、从不升级
  - `lib/wave-ledger.js:656` `recordReview` 每回合追加一行（round 自增），streak 直接可数

- **缺位证明**：`git grep -n "task.escalated"` on origin/main (444987dd503bd3bfa945b7b2234c8c3397cca550) → 零命中；现场 ledger 的 `task.*` 事件种类不含 `task.escalated`（kinds: merge_admission/transition/gate/created/claimed/settled/convergence/session/wave_forced_closed/gate_settled/gate_unknown/reconciled/cancelled/cancel_requested/wave_reopened/requeue/forced_redo/role_product_missing/rework/orphan_reclaimed/budget_leak_closed/needs_dangling/claim_orphan_cleaned）。**无升级机制存在。**

## What Changes

1. **纯函数 `verdictStreak`**（`scripts/tide-drive.mjs` 导出）：给定按 id 排序的 review 行 `[{taskId, verdict, at}]`，返回该 taskId 上尾部连续相同非-pass verdict 的 `{ verdict, streak, firstAt, lastAt }`。`pass` 打断 streak；交替 verdict 亦打断。

2. **树变化闸门**：仅当 `firstAt` 到现在之间 **无提交** 触及 `openspec/changes/<change>/` 时才升级。调用方（`main()`）用 `git log -1 --format=%ct -- openspec/changes/<change>` 计算 `treeChangedSince`，传入 `planRound`；`planRound` 保持纯函数。

3. **`planRound` 新增 `"escalate"` 模式**：当 `c.streak.count >= 2` 且 `!c.streak.treeChangedSince` 且判官工作待决时 → 发射 `{mode:"escalate"}`，该模式 (a) **绝不派判官车道** (b) **绝不重跑 implement 卡**；启动器写 **单条** `task.escalated` 事件，载荷 `{reason:"verdict-idempotent", taskId, verdict, streak}`，打印人类可读行（change、task、verdict、streak 计数）。同一 (change, task, streak) 的现存 `task.escalated` 不得每回合重写（幂等——检查最新事件）。

4. **阈值 N=2**（依 memo）；树**确实**在首次 block 后变更时，rework 路径（`verdictBlocked`）不变——新树得新 verdict。

5. **升级为事件而非状态变更**：卡保留 ledger 状态；人工（或后续机制 change）拥有后续处置。不发明新 task 状态。

## Impact

- 消除判官空转：同 verdict 连续 ≤2 回合，随后进入 escalate 事件，不再消耗判官配额。
- 现有 rework 语义不变：树变了仍走 rework；只有「树未变 + 连续同 verdict」才升级。
- 无 ledger schema 变更：旧行读取正常；streak 数据缺失时模式惰性（fail-open 到现有行为）。
- 可观测性：`tide events <taskId>` 可见 escalate 事件；人工介入入口清晰。

## 判据

- **AC-1.1**（实现验收）：`node --test scripts/test-tide-verdict-idempotency.mjs` 通过 —— 同 change 同 task 同 verdict 连续 N=2 → escalate（`task.escalated` 落账、不再派判官也不重跑实施）
- **AC-2.1**（评审验收）：`notes/review.md` 含「判据」
- **AC-3.1**（严格验收）：`npx openspec validate add-judge-verdict-idempotency --strict` 通过
