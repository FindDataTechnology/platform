## MODIFIED Requirements

### Requirement: 晋升前过 persona A/B 评测门

候选 SHALL 在晋升前完成 persona A/B 对照评测：同场景任务 prompt、同模型同温、隔离 scratch root、臂名对 judge 匿名（全部沿 `memory-eval` harness 纪律），臂=现 persona 对照臂 vs 修订 persona 臂。门判据 SHALL 为：修订臂 judge 盲评不劣于对照臂且差异可解释。评测报告（臂 transcript 与 judge 判词）SHALL 随候选存档可查。

评测 SHALL 在候选落库后**自动排队**执行，MUST NOT 要求人逐条触发；自动评测 SHALL 复用既有的
每人日预算门与同任务去重闸，超限时候选如实保持「未评测（排队中/超预算）」。人 SHALL 仍可显式
重跑一次。评测不可用或未跑时候选 SHALL 保持候选态并如实标注「未评测」，MUST NOT 视为通过；
自动评测的缺席 MUST NOT 被渲染成「通过」或「待接受」。

#### Scenario: 候选过门取得证据

- **WHEN** 一个候选完成 A/B 对照且修订臂盲评占优
- **THEN** 候选转「过门」态，评测报告随候选可查

#### Scenario: 平局或劣化不晋升

- **WHEN** 修订臂盲评劣于对照臂或 judge 不可用
- **THEN** 候选保持候选态并标注评测结论，不进入待确认晋升队列
#### Scenario: 候选落库后自动取证

- **WHEN** 一个携证据的人格修订候选落库且当日评测预算未耗尽
- **THEN** 该候选无需人点击即进入评测队列，完成后状态为「过门」或「未过门」并带评测报告

#### Scenario: 自动评测缺席不等于通过

- **WHEN** 一个候选因评测车道不可用而始终未跑成
- **THEN** 其晋升入口不可用，接受动作被拒绝并说明证据缺失

#### Scenario: 人可重跑一次

- **WHEN** 主人对一个已评测候选显式重跑评测
- **THEN** 系统重新执行 A/B 对照并以新报告覆盖展示
