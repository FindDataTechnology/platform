# tide-ledger-reconcile Specification

## Purpose
定义 tide 台账与仓库现实的对账契约：已归档的 change 回写为 done，change 落点不明的显式列出（superseded / orphaned），worktree 不存在的任务可被识别，且提供报告态与写入态两种运行模式、可挂 conductor loop 每轮巡检。

## Requirements

### Requirement: 已归档 change 回写 done

`tide reconcile --apply` SHALL 对每条 `ready` 且携带 `changeId` 的任务，在维护范围（本仓 `openspec/changes/archive/`、维护根清单声明的各 openspec 根）查找同名 change 的归档目录。命中时 SHALL 把该任务状态转 `done`，并写 `task_events` 一条 `task.reconciled`，detail 含 `{reason: "change_archived", archivePath, checkedAt}`。

**跨根同名优先级**：同一 changeId 在本仓 active 且在外根存在旧归档时（实测案例：`harness-skill-router` 在 paas-tide active、在 paas-deferred-mcp 有 12-05 旧归档），判定 SHALL 以**本仓 active 为准**（分类 `active`，MUST NOT 转 done）——外根归档是历史，本仓 active 是在途。MUST NOT 因跨根同名归档误判完成。

#### Scenario: 归档任务转 done

- **WHEN** `bl-tide-human-surface` 为 ready，且 `openspec/changes/archive/2026-12-10-tide-human-surface/` 存在
- **THEN** `--apply` 后该任务状态为 `done`，`task_events` 出现 `task.reconciled {reason:"change_archived", archivePath, checkedAt}`

#### Scenario: 本仓 active 优先于跨根归档

- **WHEN** changeId 同时出现在本仓 active changes 与另一 openspec 根的 archive（旧归档）
- **THEN** 任务分类为 `active`，MUST NOT 转 done；报告中可注明「外根存在同名历史归档」供参考

#### Scenario: 幂等

- **WHEN** 同一 `--apply` 连续运行两次
- **THEN** 第二次不改状态、不重复写事件；输出「0 changed」

#### Scenario: 默认报告态不写

- **WHEN** 不带 `--apply` 运行
- **THEN** 只输出分类计数与逐条明细，台账零变更

### Requirement: change 落点不明显式列出

对找不到任何归档目录、也找不到 active change 目录的任务，`tide reconcile` SHALL 分类为 `superseded`（change 目录已不存在——被合并进他 change、被删除或弃用），并逐条列出 `taskId + changeId`，MUST NOT 静默跳过或自动转态。

#### Scenario: 目录消失进 superseded 分类

- **WHEN** 某 ready 任务的 changeId 在本仓 archive、active、工作区根 openspec 中均不存在
- **THEN** 报告 `superseded` 分类含该条，明细行给 `taskId`、`changeId`、最后已知 repo 路径

#### Scenario: superseded 不自动写

- **WHEN** 任务被判 superseded
- **THEN** `--apply` 也不改其状态（人工裁决后才动），只出现在报告中

### Requirement: worktree 存在性检查

`tide reconcile` SHALL 检查每条 ready 任务记录的 repo/worktree 路径是否仍存在；路径不存在且该 change 无归档 → 分类为 `orphaned` 并列出。路径存在但 change 下落不明 → 归 `superseded`（见上一条）。

#### Scenario: worktree 已删且未归档进 orphaned

- **WHEN** 某 ready 任务的 runCwd `/Users/x/paas-tide-consume11-wt` 不存在，其 changeId 无归档
- **THEN** 报告 `orphaned` 分类含该条，SKIP 任何转态

#### Scenario: worktree 在且 change 已归档仍转 done

- **WHEN** worktree 存在但 change 已归档
- **THEN** 按第一条转 `done`（归档事实优先于 worktree 存在性）

### Requirement: 分类计数进可观测面

`tide reconcile` 的报表 SHALL 输出五类计数：`archived`（待回写）、`active`（change 仍在推进，不动）、`elsewhere`（change 在维护根的其他 openspec 根 active）、`superseded`、`orphaned`。`tide status --json` 的 `queueHealth` SHALL 新增 `orphanedReady` 计数（loop 每轮 report-only 计算），MUST NOT 改动既有键语义。

#### Scenario: status 暴露孤儿计数

- **WHEN** 台账有 1 条 orphaned ready 任务
- **THEN** `tide status --json` 的 `queueHealth.orphanedReady` 为 1

### Requirement: loop 内 report-only 巡检

conductor loop SHALL 在每轮末尾运行一次 report-only reconcile（不写台账），把分类计数写进 `queueHealth`；写入态（`--apply`）MUST NOT 由 loop 自动触发，仅人工或显式命令执行。

#### Scenario: loop 只报不写

- **WHEN** conductor loop 跑一轮
- **THEN** 输出含 reconcile 分类计数；台账零变更（无 `task.reconciled` 事件）

### Requirement: 维护范围从清单取，不硬编码

reconcile 的扫描根 SHALL 从维护范围清单（`fd-infra-deploy/tools/maintenance-roots.txt` 或其对 tide 的等价声明）推导各 openspec 根，MUST NOT 在代码里硬编码单一路径；清单不可读时 SHALL 降级为「仅本仓 + 工作区根」并如实标注。

#### Scenario: 多 openspec 根被覆盖

- **WHEN** 维护清单声明了工作区根 `~/finddata` 与卫星目录
- **THEN** reconcile 在这些根下均查找 `openspec/changes/archive/` 与 active 目录

#### Scenario: 清单缺失降级可读

- **WHEN** 维护清单不可读
- **THEN** 输出注明「扫描范围降级为本仓 + 工作区根」，不抛错
