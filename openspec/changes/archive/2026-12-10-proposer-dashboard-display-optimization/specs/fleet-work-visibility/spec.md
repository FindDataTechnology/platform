# Spec Delta

## REMOVED Requirements

### Requirement: 一级入口可见（不是被找到的页面）

**Reason**: agent 工作可见性改为通过「pack 声明 `wave` 块 → 宿主 console 渲染」这条通用机制到达，不再是一个独立一级路由 `/workbench`，也不是市场列表页上的跨舰队硬编码小节。独立页面的「一级入口」语义不再成立。

**Migration**: 原 `/workbench` 的可见性阅读并入 pack console 的 `wave` 块（见下方 ADDED「通过 pack 的 wave 块呈现波次」）。测试环境直接切换，无旧用户依赖。

## ADDED Requirements

### Requirement: 通过 pack 的 wave 块呈现波次

agent 工作可见性 MUST 通过「pack 声明 `wave` 块 → 宿主 console 渲染」这条通用机制到达，MUST NOT 是脱离 pack 声明、钉死单一形状、跨舰队取数的独立页面或市场页硬编码小节。任一声明 `wave` 块的舰队的 console MUST 呈现其当前 open 波次。

#### Scenario: 声明了 wave 块的舰队看得到自己的波次

- **WHEN** 某舰队所属 pack 声明 `console.blocks` 含 `wave`，且该舰队有 open 波次
- **THEN** 该舰队的 console MUST 呈现该波次的波次卡、簇泳道、升级、打回、岗位与完成读数

#### Scenario: 未声明 wave 的舰队不出现波次读数

- **WHEN** 舰队所属 pack 未声明 `wave` 块
- **THEN** 其 console MUST NOT 出现任何波次读数，MUST NOT 回退成跨舰队的全局 wave 聚合

#### Scenario: 无 open 波次时诚实空态

- **WHEN** 声明了 `wave` 块的舰队当前没有 open 波次
- **THEN** wave 块 MUST 显示「无波次在跑」，MUST NOT 渲染空表格或假零值

### Requirement: 陈旧可见

wave 块 MUST 显示波次的最后活动时间；当超过阈值（可配，默认以 2 小时无回合活动为界）无任何回合/认领活动时，MUST 将其标记为「陈旧」，MUST NOT 把僵死的持有者继续显示为「运行中」而没有任何陈旧提示。

#### Scenario: 长时间无活动标陈旧

- **WHEN** 某波次的最后一个回合活动距今超过阈值仍处于 open
- **THEN** 波次卡 MUST 显示「陈旧」标记与最后活动时间，且持有者的「运行中」状态 MUST 带同等的陈旧提示

#### Scenario: 活跃波次不误标

- **WHEN** 某 open 波次在阈值内有回合活动
- **THEN** 波次卡 MUST NOT 显示陈旧标记
