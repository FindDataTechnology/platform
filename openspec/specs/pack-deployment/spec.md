# pack-deployment Specification

## Purpose
TBD - created by archiving change pack-deploy-into-wanxing. Update Purpose after archive.

## Requirements

### Requirement: 两层边界——萬星 owns runtime，facet owns business capability

萬星 SHALL 只承担 runtime 层职责（agent 运行、驻留调度、集群、会话生命周期、
计量计费、门面鉴权）；facet SHALL 承担业务与通用能力层职责（pack 声明/校验/版本/
策展、MCP 目录与分发、领域逻辑）。MUST NOT 出现「业务能力实现住在萬星」或
「runtime 能力要求 facet 理解宿主细节」的跨层泄漏。

#### Scenario: pack 声明 runtime 需求而非宿主细节
- **WHEN** 一个 pack 要部署到萬星
- **THEN** 它声明 runtime 需求（harness/model/资源），facet 校验完备后交萬星执行；
  pack MUST NOT 声明萬星的集群/节点/槽位细节

#### Scenario: 萬星只跑已校验的部署单元
- **WHEN** 萬星收到一个运行请求
- **THEN** 其来源必须是 facet 已校验的部署单元（带校验戳）；未校验的请求被拒并具名

### Requirement: 业务层的 pack 资产归 facet

pack 的版本、部署记录与策展 SHALL 存在 facet 侧；萬星只持有「运行单元」与
「计量记录」，MUST NOT 持有 pack 的策展与版本真相。

#### Scenario: 部署记录归属可分辨
- **WHEN** 查一个 pack 的历史部署
- **THEN** 版本与策展事实来自 facet，运行状态与用量来自萬星，两边不各自为真相
