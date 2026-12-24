# facet-work-fleet Specification

## Purpose
TBD - created by archiving change facet-work-multi-node. Update Purpose after archive.

## Requirements

### Requirement: 共享 work 账本（PG）可多节点并发读写

`createWorkStore` MUST 支持 postgres 后端，表结构与本地 sqlite 同构（tasks / leases / records）。租约裁决 MUST 是账本上的单语句原子操作，MUST NOT 依赖任何节点本地文件；租约到期与回收 MUST 取 DB `now()`，MUST NOT 取执行节点本地时钟。未配置共享账本时，默认本地 sqlite 后端行为 MUST 与今天一致。

#### Scenario: 两节点并发领同一任务

- **WHEN** 节点 A 与节点 B 的 `facet work up` 同一拍对同一到期任务发起领取
- **THEN** 只有一方拿到 task lease 并执行（另一方 BUSY 或空），ledger 只有一条 run

#### Scenario: 本地时钟偏移不改变裁决

- **WHEN** 某节点系统时间比 PG 快或慢 5 分钟
- **THEN** 领取、租约到期与回收结果不变（全部以 DB `now()` 为准）

### Requirement: 节点是 work 账本的一等实体

每次领取 MUST 记录 `node_id`（`holder`）；节点 MUST 周期心跳并声明能力（capabilities / harness 列表）。连续 3 个心跳周期未上报的节点 MUST 标 `stale`，且 MUST NOT 再被派任务。

#### Scenario: 能力不足不派

- **WHEN** 一条任务的 `requires.capabilities` 含 `windows`，而节点 A 的 capabilities 不含 `windows`
- **THEN** 该任务不落到 A，落到声明了 `windows` 的节点

#### Scenario: 节点掉线后任务被接管

- **WHEN** 节点 A 持有任务租约（TTL 已设）后进程停止、心跳中断，租约过期
- **THEN** 节点 B 的下一拍接管该任务（lease generation 递增），A 恢复后晚到的写入被判 stale 拒绝；任务不永久粘在 working，也不静默改判成功

### Requirement: 与 pack 无关的同一条领取路径

任何 pack 的 work（Tide 卡、值守 duty、定时任务）MUST 经同一套 `facet work declare` → 领取 → 执行 → 结算路径；领取代码 MUST NOT 出现按 pack 名或 tide 名写的分支。

#### Scenario: 非 Tide 的 work 也可多节点领取

- **WHEN** 一条值守 duty work（`requires.capabilities=["steward-duty"]`）与一条 Tide 卡同时存在共享账本里
- **THEN** 具备对应能力的节点经同一领取逻辑各自取到任务，路径中没有 pack 专属分支
