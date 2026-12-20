# tide-pool-control

## ADDED Requirements

### Requirement: 池控制面必须有派发读者

`tide pool pause` / `tide pool drain` 写入的 `pool_paused_changes` / `pool_drained_changes`
SHALL 被派发路径读取：被 pause/drain 的 change 不得进入 `tide drive` 的任何轮
（pool/rework/steward/ignition），且 skip 行 SHALL 具名理由（`pool_paused` / `pool_drained`）。
`tide-slot-worker` 领卡前 SHALL 二次核对（防陈旧计划）。

#### Scenario: pause 后被跳过（正例）

- **WHEN** `tide pool pause <changeId>` 后跑 `tide drive --dry-run`
- **THEN** 该 change 不出现在 planned，skip 行 reason=`pool_paused`

#### Scenario: resume 后恢复（回归）

- **WHEN** `tide pool resume <changeId>` 后再跑 dry-run
- **THEN** 该 change 按原规则参与计划（与 pause 前逐值一致）

#### Scenario: drain 连 rework 也不给

- **WHEN** change 被 drain 且它有 blocked 判词卡（平时 rework 轮会收）
- **THEN** rework 轮的计划里也不出现它，skip reason=`pool_drained`