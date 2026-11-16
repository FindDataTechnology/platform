## ADDED Requirements

### Requirement: 预算到期前的软停与补交报数

舰队回合 SHALL 在有效预算的一个比例处软停，把剩余预算让给收尾车道，而不是烧满整段预算后空手失败。

- 软停点 SHALL 为 `有效预算 × 软停比率`，比率默认 **0.8**，可由岗位 `cadence.softStopRatio` 覆盖（界内 [0.5, 0.95]，越界/非法取默认）。
- 软停 SHALL 原生取消该回合（`session/cancel`，与压缩风暴早停同一通道），并以「预算软停」口径收口：该回合记 failed，detail SHALL 含 `budgetSoftStop: true`、`elapsedMs`、`steps`。
- 收尾询问（salvage）的判据 SHALL 为「舰队回合 ∧ 未交报告（`reported !== true`）∧ 未被中断」，SHALL NOT 再以「上下文压力」为前置条件——软停型与压力型 SHALL 走同一车道。
- 软停 SHALL 只作用于舰队回合：人类会话与无 fleetId 的普通定时任务 SHALL 保留完整预算。
- 软停 SHALL 在串行链与 worker 池两条车道同等生效；任一车道缺少软停 SHALL 视为不满足本要求。
- `FLEET_BUDGET_SOFT_STOP=0` SHALL 关闭软停；关闭后行为 SHALL 与变更前逐字节一致。
- 有效预算的解析口径 SHALL 不变（`executionPolicy.timeoutMinutes` > `cadence.turnTimeoutMs` > 10 分钟，clamp [2,30] 分钟）；软停比率 SHALL NOT 引入新的预算来源。

#### Scenario: 多步回合在软停点让出槽位并补交报数

- **WHEN** 某舰队回合使用 10 分钟默认预算，已跑 10 步工具调用且仍无收口迹象，到达 480 秒
- **THEN** 系统原生取消该回合，detail 含 `budgetSoftStop: true` 与 `steps: 10`
- **AND** 随后向同一子会话追加一次收尾询问（只允许 `report_status`，独立预算）
- **AND** 该轮结论仍为 failed，`detail.wrapUp` 记录是否补到内容

#### Scenario: 已交报告的回合不补收尾

- **WHEN** 软停发生时该回合已经调用过 `report_status`
- **THEN** 不追加收尾询问

#### Scenario: 人类会话与普通任务不软停

- **WHEN** 一轮是用户与平台的对话，或不携带 fleetId 的普通定时任务
- **THEN** 不设软停点，回合按完整预算执行

#### Scenario: 软停可声明可关闭

- **WHEN** 岗位声明 `cadence.softStopRatio = 0.6`，或部署设置 `FLEET_BUDGET_SOFT_STOP=0`
- **THEN** 前者软停点变为预算的 60%；后者完全不软停，行为与变更前一致

#### Scenario: 越界比率取默认

- **WHEN** 岗位声明 `cadence.softStopRatio = 0.1`（低于下界 0.5）
- **THEN** 软停比率取默认 0.8
