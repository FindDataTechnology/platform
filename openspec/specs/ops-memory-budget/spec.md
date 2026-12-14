# ops-memory-budget Specification

## Purpose
TBD - created by archiving change tide-node-memory-budget. Update Purpose after archive.

## Requirements

### Requirement: 节点内存预算机检

系统 SHALL 提供一个可重复运行的内存预算判据：对每个节点求全部非终态 pod 的 `limits.memory` 总和与其 `capacity.memory` 的比值，>110% 判红并点名节点；并 SHALL 统计节点 24h 内核日志中的 OOM kill 事件数，≥1 判红并附最后一条 OOM 记录。

#### Scenario: 超额节点被判红（真实数据）

- **WHEN** 对 2026-12-13 17:45-18:01 的 cheap-7 运行判据（limits 合计 281% 物理内存、journal 有 global_oom）
- **THEN** 判红，点名该节点，并附最后一条 `invoked oom-killer` 行

#### Scenario: 压回预算后判绿

- **WHEN** limits 总和压到 ≤100% 物理内存后再次运行判据
- **THEN** 判绿；100%-110% 区间为黄（记录不阻断）

#### Scenario: 负例——超额 pod 被如实拒绝

- **WHEN** 尝试起一个使节点 limits 总和超过 110% 的 pod
- **THEN** 被如实拒绝或预检判红，不进入 OOM 循环
