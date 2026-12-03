# Spec Delta

## MODIFIED Requirements

### Requirement: 成员岗位可通过报数工具上报结构化状态

系统 SHALL 向舰队成员的回合提供 `report_status` 工具：入参为按槽 key 对齐的指标值、受管资源清单、阻塞项与人读摘要；一次调用 SHALL 落一条 append-only 报数记录并更新该岗位的 latest 视图，记录 SHALL 携带来源会话标识、**产生它的执行实例标识**与时间戳。执行实例标识 SHALL 取自既有归因缝（来源回合的 run 身份），MUST NOT 另行推断或铸造；归因不可得（如 a2a 派生来源无 run）时留空，MUST NOT 编造。非舰队成员调用 SHALL 以结构化错误拒绝；报数频次与单条体积 SHALL 有上限，超限以结构化错误拒绝且不落库。

#### Scenario: 岗位按槽上报

- **WHEN** 「电商部」岗位（声明槽 sales_week）的回合调用 report_status 提交 {metrics:{sales_week:{value:"$309",delta:"+12%"}}, resources:[…], blockers:[], summary:"…"}
- **THEN** 报数落库，该岗位 latest 视图的 sales_week 槽更新为本次值，来源会话与产生它的执行实例均可追溯

#### Scenario: 非成员拒绝

- **WHEN** 未加入任何舰队的 persona 回合调用 report_status
- **THEN** 工具返回结构化错误说明仅舰队成员可用，无记录落库

#### Scenario: 超频拒绝

- **WHEN** 同一岗位在频控窗口内超过上限次数调用 report_status
- **THEN** 超限调用以结构化错误拒绝且不落库，latest 视图不受影响

#### Scenario: 无执行实例来源不编造

- **WHEN** 一条报数由不携带 run 身份的来源产生（如 a2a 派生摘要）
- **THEN** 该报数的执行实例标识留空，读面呈现「无执行关联」，不指向任何猜测的执行实例