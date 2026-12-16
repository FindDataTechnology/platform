# tide-idle-round-churn-escalation — 秒退轮次也要进换人阶梯

## Why（2026-12-16 18:3x-19:0x 实测）

`handoff-lifecycle-closure` / `memory-recall-bench` 的 lane 反复出现「10 轮 50 秒
跑完、每轮只回开场白 end_turn」的 churn（同一 worktree 手动 `facet chat` 7 秒
正常回话——环境无病，是 worker 对长 prompt 的惰性行为）。换了 claude 也一样，
因为：

1. 秒退轮在台账只落 `segment_worker.card` + `task.gate`，**不落 `task.convergence`**；
2. 换人阶梯 `shouldEscalateHarness(convergenceReasonsOf(events))` 只读 convergence
   与 settle evidenceRef.rounds——对秒退 churn 完全瞎（`ladderExhausted` 恒 false）；
3. 于是每轮 reclaim 重派、烧 10 轮、wave 关、guard cancel，无限循环。

## What Changes

1. `segment_worker.card` 连发（同一 taskId、间隔 <30s、无 gate pass、无新文件）
   达 3 次 → run 内判 idle-churn：落 `task.idle_round_churn` 事件，该卡本轮
   **停止重派**（进 ledgerContendedSkip 同款跳过集），不烧满 10 轮。
2. 该事件计入 `convergenceReasonsOf` 的读面（reason=`idle_round_churn`）：下次
   run 的换人阶梯能看到它——base 已 claude 则 `ladderExhausted` → 具名
   blocked(dispatch_exhausted)，交人；未到 claude 则按阶梯换人。
3. **负例**：正常长回合（>30s 间隔的 card 事件）不触发；gate 有 pass 的不触发。

## Out of Scope

- 不改 prompt 文案（模型惰性是上游）；本 change 只让机制「看得见、停得下、交得出」。
