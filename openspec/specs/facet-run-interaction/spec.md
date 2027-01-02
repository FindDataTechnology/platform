# facet-run-interaction Specification

## Purpose
定义 FACET 作为运行域 AG-UI 客户端的在线交互契约：如何把运行域的多成员事件流汇成舰队级只读视图、如何把「等待主人裁决」的 interrupt 落成可答复的决策并经 resume 续跑、以及运行域不可达时如何诚实降级而不伪造运行态。

## Requirements

### Requirement: FACET 以 AG-UI 客户端订阅舰队级运行流

FACET 舰队详情 SHALL 经运行域订阅 AG-UI 事件流，并把多个成员的 run 事件（`RUN_STARTED`、`TEXT_MESSAGE_CONTENT`、`TOOL_CALL_START/END`、`RUN_FINISHED`、`RUN_ERROR`）汇成一条舰队级视图（fan-in）。live 流 SHALL 作为瞬时块呈现，MUST NOT 持久化进组织数据；持久事实（决策、KPI、汇报）仍来自快照块。

#### Scenario: 多成员 run 汇成舰队视图

- **WHEN** 一支在线舰队的三名成员各自产生 run 事件
- **THEN** 舰队详情按成员分别显示 start/delta/tool/done 帧，且这些帧在重新打开页面后不再存在（未持久化）

#### Scenario: live 流与快照块并存

- **WHEN** 运行域同时有进行中的 run 与已落库的决策/KPI
- **THEN** 详情页既有 live 流块（瞬时）也有决策/KPI 快照块（持久），两者不互相覆盖

### Requirement: interrupt 落成持久决策并可经 resume 续跑

运行域 SHALL 把「等待主人裁决」表达为 AG-UI `RUN_FINISHED` 的 `outcome.type==="interrupt"`。FACET SHALL 把该审批载荷落成一条持久决策项；主人答复后，FACET SHALL 经 AG-UI resume 把答复送回运行域续跑，MUST NOT 用自造的写回端点代替 resume。

#### Scenario: 审批中断落成可答复决策

- **WHEN** 运行域某成员的 run 以 `outcome.type==="interrupt"` 结束
- **THEN** FACET 对应舰队出现一条持久决策项，重新打开页面仍在，且展示可答复入口

#### Scenario: 答复经 resume 生效

- **WHEN** 主人对一条 interrupt 决策作出答复
- **THEN** FACET 经 AG-UI resume 把答复送回运行域，运行域续跑该 run，FACET 据运行域真值刷新而非本地乐观置态

### Requirement: 写面只限答复决策与启停

FACET 经标准协议对运行域的写动作 SHALL 仅限两种：答复决策、启停（active/paused）。除此之外（含 `execute-now`、任意回合派发、组织编制跨域同步）FACET MUST NOT 写运行域。每个写动作 SHALL 携带幂等键，同一键重放 MUST 返回首次结果而不是二次转移。

#### Scenario: 白名单外的动作被拒

- **WHEN** FACET 尝试向运行域发起派发回合或 execute-now
- **THEN** 该动作被拒绝，运行域不产生回合，FACET 如实报错

#### Scenario: 幂等键重放不双写

- **WHEN** 同一个答复动作因超时重试被发送两次、幂等键相同
- **THEN** 运行域只发生一次状态转移，两次调用返回同一个结果

### Requirement: 答复可携带结构化锚点批注

决策答复 SHALL 可选地携带结构化锚点批注（选中原文片段 + 逐条评论），随答复一次回喂 agent 的下一回合；不携带批注的答复 SHALL 仍按既有二值/选项裁决生效。

#### Scenario: 锚点批注随答复回喂

- **WHEN** 主人对一条决策选中两处原文、各写一条评论后答复
- **THEN** 该 run 的下一回合获得这两条锚定评论，且决策按所选裁决生效

#### Scenario: 无批注答复仍有效

- **WHEN** 主人直接批准一条决策、不写任何批注
- **THEN** 决策正常裁决，行为与不含锚点功能的既有答复一致

### Requirement: 运行域不可达时诚实降级

`live 流` 依赖运行域在线。运行域不可达/未配置时，FACET SHALL 把 live 流块标为 `absent` 并给出原因（不可达 / 未配置 / 无对应舰队），回落只读快照；无 pack 的手动队 SHALL 显示「未接入运行域」，答复/启停入口 MUST NOT 出现。FACET MUST NOT 把读不到呈现为「运行中」或伪造 0。组织面与快照在运行域全停时 SHALL 仍可读。

#### Scenario: 运行域不可达回快照

- **WHEN** 运行域连接失败或超时
- **THEN** live 流块显示「运行态暂不可得」并附原因，决策/KPI 回落到最近快照，答复/启停入口禁用并说明

#### Scenario: 未接入运行域不显示运行中

- **WHEN** 一个无 pack 的 FACET 手部队被打开
- **THEN** 显示「未接入运行域」，不显示任何运行中状态，也没有答复/启停入口

#### Scenario: 运行域全停仍可读组织面

- **WHEN** 所有运行域进程停止
- **THEN** FACET 舰队的组织详情（岗位、节奏、槽位键、编排边）仍正常返回
