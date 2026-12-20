# tide-ledger-reconcile delta

## MODIFIED Requirements

### Requirement: 已归档 change 回写 done

`tide reconcile --apply` SHALL 对每条 `ready` 且携带 `changeId` 的任务，在维护范围（本仓
`openspec/changes/archive/`、维护根清单声明的各 openspec 根，**以及维护根下一层卫星仓自己的
`<repo>/openspec/`**）查找同名 change 的归档目录。命中时 SHALL 把该任务状态转 `done`，并写
`task_events` 一条 `task.reconciled`，detail 含 `{reason: "change_archived", archivePath, checkedAt}`。

**卫星仓根**：卫星仓（如 `~/finddata/fd-memory`）的 openspec 根在仓深度下一层，其归档目录
MUST 进入判定面——否则该仓的 change 归档后永远报 `archived: 0`，卡停在 ready。

**跨根同名优先级**：同一 changeId 在本仓 active 且在外根存在旧归档时（实测案例：`harness-skill-router`
在 paas-tide active、在 paas-deferred-mcp 有 12-05 旧归档），判定 SHALL 以**本仓 active 为准**
（分类 `active`，MUST NOT 转 done）——外根归档是历史，本仓 active 是在途。MUST NOT 因跨根同名归档误判完成。

#### Scenario: 归档任务转 done

- **WHEN** `bl-tide-human-surface` 为 ready，且 `openspec/changes/archive/2026-12-10-tide-human-surface/` 存在
- **THEN** `--apply` 后该任务状态为 `done`，`task_events` 出现 `task.reconciled {reason:"change_archived", archivePath, checkedAt}`

#### Scenario: 卫星仓归档也认

- **WHEN** 某 ready 任务的 changeId 只在其归属卫星仓（如 `~/finddata/fd-memory`）的
  `openspec/changes/archive/YYYY-MM-DD-<changeId>` 下存在，本仓既无 active 也无 archive
- **THEN** 分类 `archived`，`--apply` 后该任务转 `done` 并写 `task.reconciled`（不是 superseded，也不是 orphaned）

#### Scenario: 本仓 active 优先于跨根归档

- **WHEN** changeId 同时出现在本仓 active changes 与另一 openspec 根的 archive（旧归档）
- **THEN** 任务分类为 `active`，MUST NOT 转 done；报告中可注明「外根存在同名历史归档」供参考

#### Scenario: 幂等

- **WHEN** 同一 `--apply` 连续运行两次
- **THEN** 第二次不改状态、不重复写事件；输出「0 changed」

#### Scenario: 默认报告态不写

- **WHEN** 不带 `--apply` 运行
- **THEN** 只输出分类计数与逐条明细，台账零变更
