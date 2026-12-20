# tide-inspect-reclaim-fastpath delta

## ADDED Requirements

### Requirement: orphan-runner 与预算泄漏回收先于 admit 扫描

`tide inspect --apply` SHALL 在 merge 卡的 admit 串行扫描之前完成 orphan-runner reclaim
（running 超 grace 且该 change 无活 runner → 卡回 `ready`、写 `task.orphan_reclaimed`）与
budget-leak 回收（该卡已终态或该 change 无 runner → 关对应 `session_budget` 行）。
admit 扫描 MAY 延后到后续回合执行，MUST NOT 阻塞上述回收步骤。另 SHALL 提供只跑回收的入口
（如 `tide inspect --reclaim-only --apply`），使重启后的第一拍能在一个调用内把槽位与预算还回来。

#### Scenario: 重启后僵死 running 卡被优先回收

- **WHEN** 12 张卡 `status='running'`、其 change 无活 runner、`session_budget` 行未关（`closed_at IS NULL`）
- **THEN** `tide inspect --apply` 在零次 `tide admit` 调用下完成回收：各卡回 `ready`、写
  `task.orphan_reclaimed`，对应 `session_budget` 行写入 `closed_at`，live 计数归位

#### Scenario: runner 活着的 running 卡不动

- **WHEN** running 卡的 change 仍有活 runner
- **THEN** 该卡保持 `running`，不写 `task.orphan_reclaimed`，session_budget 行不关

#### Scenario: 回收可只跑不扫 admit

- **WHEN** 运行只跑回收入口（`tide inspect --reclaim-only --apply` 或等价）
- **THEN** 零次 `tide admit` 子进程调用，仅执行 reclaim 与 budget-leak 回收并退出 0