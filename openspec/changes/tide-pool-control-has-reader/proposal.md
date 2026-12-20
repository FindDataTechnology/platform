# Proposal: tide-pool-control-has-reader — 池控制面必须有读者

> 2026-12-21 06:5x 实测：`tide pool pause|resume|drain` 是**只有写者没有读者**的死控制面。

## Why（实测）

`scripts/tide.mjs` 的 `poolMain` 写三张表：
- `pool_paused_changes`（pause：该 change 的卡不再进队列）
- `pool_drained_changes`（drain：从队列移除）
- `pool_pinned_tasks` / `pool_promoted_tasks` / `pool_task_priority`（pin/promote/reprioritize）

**`scripts/tide-drive.mjs`（唯一派发路径）与 `scripts/tide-slot-worker.mjs`（唯一领卡路径）
都不读其中任何一张**（grep 全仓只有 tide.mjs 自己与迁移 SQL 引用）。后果：

1. 操作员 `tide pool pause <change>` 之后泵照派不误——命令**谎报成功**；
2. `tide pool drain` 同理，卡照旧进 pull-plan；
3. 这是「closed-loop-must-have-probe-and-reader」约束的直接反例：控制面有写无读。

PG 里现存 2 行 paused / 4 行 drained（含 ch-a/ch-b/ch-c 测试残留）从未生效过。

## What

1. `tide-drive.mjs` 组装 `changes` 后过滤：`pool_paused_changes` / `pool_drained_changes`
   里的 change 不进入任何轮（pool/rework/steward/ignition 全绕不开——与 approval 门同位置）。
   skip 理由具名：`pool_paused` / `pool_drained`。
2. `tide-slot-worker.mjs` 领卡前再核一次（防 drive 计划陈旧）：claim 前查表，命中则跳过该条。
3. `tide pool list` 显示 paused/drained 标记（读面自证）。
4. 测试：pause 后 dry-run 计划不含该 change 且 skip 行具名；resume 后恢复；
   drain 语义（移出队列）与 pause（暂停）区分。

## Non-goals

- 不重设计池控制面（pin/promote/priority 已另有路径，本 change 只补 pause/drain 的读者）。
- 不清理现存测试残留行（另一笔小工）。

## Acceptance

- `tide pool pause tide-eval-baseline && node scripts/tide-drive.mjs --dry-run` 的计划里
  该 change 出现在 skip 且 reason=`pool_paused`；resume 后回到 planned。
- 单测覆盖 paused/drained 两种过滤 + slot worker 的二次核。