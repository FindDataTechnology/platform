story: none
story_exempt_reason: "一次性事故修复：恢复既有判据 us-tide-aging-no-starvation 的排位契约——操作者显式 priority 是明示意图，重派/重建时被静默清零违反该故事。"
---

# Proposal: preserve-card-priority-on-recreate — 卡重建时不清零操作者 priority

## Why（2026-12-17 01:4x 实测）

1. `lib/wave-ledger.js:1581` 的 `createTask({ priority = 0 })` 默认 0；
   `tide-run-backlog` 在重建卡（requeue 后重派、`--force-redo`、回收后重注册）时
   **不带原 priority**，于是操作者用 `tide prioritize` 设过的明示意图被静默清掉。
2. 实证：`fix-config-auth-refresh` / `register-memory-knowledge-mcp` 两卡我设过
   priority=200；一轮 requeue 重派后 DB 里变回 0，drive 里立刻
   `ranked beyond top 18`——**两卡从队首掉到看不见**，无人察觉。
3. 危害：操作者的加急意图是一次性的、易失的；任何重排都会让它蒸发。这与
   `us-tide-aging-no-starvation`（"每个在途 change 都有确定的排队位置"）冲突。

## What Changes

1. **`createTask` 增 `preservePriorityFrom` 语义**：调用方（tide-run-backlog 的
   重建路径、requeue、force-redo）传入原 taskId 时，若新卡未显式给 priority，
   从旧行继承 `MAX(priority)`（同 change 的现有卡取最大，与 rankDispatchable
   的聚合口径一致）。
2. **审计事件**：继承发生时落 `task.priority_inherited {from, value}`，
   清零永远不是静默的。
3. **不做**：不改 `tide prioritize` 的语义（显式设置仍是唯一写入口）；
   不改 aging 逻辑。

## 判据（带负例）

1. 单测：建卡 priority=200 → requeue → 重建后的卡 priority 仍 200（事件含
   `task.priority_inherited`）。负例：显式传 priority=0 的新建不受影响
   （新 change 的卡从 0 开始是对的）。
2. 真数据：对 fix-config-auth-refresh 重跑一次 requeue 流程，priority 保持 0→
   若原来 200 则保持 200。
3. 负例：没有历史卡的全新 change，createTask 行为与现状逐字节等价。
