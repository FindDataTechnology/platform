# Spec Delta

## ADDED Requirements

### Requirement: 试跑结束必须离开运行态

蓝图试跑在产出报告之后（判绿、判红或中途抛错任一结局）SHALL 把试跑舰队收束到非运行态并移除该舰队的定时作业。收尾 SHALL 复用既有归档（dissolve）语义：保留历史行与成员，MUST NOT 物理删除舰队；MUST NOT 删除其他舰队的作业。

#### Scenario: 判绿后收尾

- **WHEN** 试跑完成且判据全绿
- **THEN** 试跑舰队状态不再是 active，且其定时作业已被移除

#### Scenario: 判红后同样收尾

- **WHEN** 试跑完成但判据不绿
- **THEN** 舰队同样被收束到非运行态；一个不通过的编制不得继续在跑

#### Scenario: 中途抛错也收尾

- **WHEN** 试跑在收证或判定阶段抛错
- **THEN** 已建出的试跑舰队仍被收束到非运行态，既有/别家舰队不受影响

### Requirement: 收尾失败必须可见且不翻转结论

收尾步骤失败时，试跑报告 SHALL 携带可读的收尾状态与原因（如 `cleanup: {state: "failed", reason}`），MUST NOT 静默。收尾失败 MUST NOT 改变试跑判据结论；读面 SHALL 能看见该舰队仍在运行。

#### Scenario: 收尾失败

- **WHEN** 归档或移除该舰队定时作业失败
- **THEN** 报告标记失败并附原因，判据结论保持不变，舰队仍可被残留读面列出

#### Scenario: 收尾成功

- **WHEN** 收尾顺利
- **THEN** 报告标记已收尾，舰队处于非运行态且无试跑定时作业

### Requirement: 显式保留与历史残留可列

缺省行为 MUST 是收尾；调用方 MAY 显式要求保留现场供人工查看，此时报告 SHALL 标注 retained。系统 SHALL 提供读面列出仍处于运行态且带试跑标记的舰队，并区分显式保留与未收尾残留。

#### Scenario: 默认收尾

- **WHEN** 调用方未声明保留意图
- **THEN** 试跑结束后舰队被收尾

#### Scenario: 显式保留

- **WHEN** 调用方声明保留
- **THEN** 舰队保持运行态，报告标注 retained 并说明这是显式选择

#### Scenario: 残留列表有无一致

- **WHEN** 查询 `GET /api/fleets?trialResidue=1`
- **THEN** 列出 `state=active` 且名字以「·试跑」结尾的舰队；无残留时返回空数组而不是报错
