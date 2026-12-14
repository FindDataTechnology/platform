# ops-workload-evacuation Specification

## Purpose
TBD - created by archiving change tide-fleet-workload-evacuation. Update Purpose after archive.

## Requirements

### Requirement: 内存大户与小节点的布局约束

内存大户（浏览器族、livekit 类）SHALL 部署在与其内存规模相称的节点；小内存节点（8G 类）MUST NOT 承载 limits >4G 的单一 workload。迁移 SHALL 留下前后对照表（每节点 Σ limits / capacity）与迁移前后同窗 OOM 事件对照。

#### Scenario: 小节点不再承载大户

- **WHEN** 迁移完成并列出 cheap-7 上的 workload limits
- **THEN** 不存在 limits >4G 的单一 workload，且对照表前后各一份可见

#### Scenario: 迁移真减少 OOM（区分度判据）

- **WHEN** 对比迁移前 2h 与迁移后 2h 的 journal OOM 事件数
- **THEN** 后 = 0 且前 > 0 判绿；两窗均为 0 判「无区分度」不记绿
