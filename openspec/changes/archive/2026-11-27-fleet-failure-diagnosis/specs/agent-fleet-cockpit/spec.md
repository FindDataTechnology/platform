# Spec Delta

## MODIFIED Requirements

### Requirement: 健康聚合一览

驾驶舱 SHALL 呈现舰队健康聚合：在岗/暂停/失联/待补岗/需关注计数、拍板未决数与最老未决时长、最近一轮舰队级执行概况。聚合 SHALL 纯派生自既有读面，不新增存储。连败降档（需关注，见 agent-fleet-core）的岗位 SHALL 计入需关注桶而非在岗——「正常」永不含连败岗位。skipped（本轮未执行）SHALL NOT 影响任何计数桶的方向（它既不是成功也不是失败；其导致的失联经失联桶如实呈现）。聚合 SHALL 含**模型额度压力**维度：窗口（默认 24 小时）内因额度耗尽失败的回合按舰队聚合为「涉及岗位数 / 失败回合数 / 最早发生时刻」；无此类失败时该维度 SHALL 为空而非零值。额度耗尽 SHALL 在回合失败归因中占独立类别（`budget`），SHALL NOT 与上游故障（`model_upstream`）混为一类——两者处置不同：前者是补额度或收窄模型链，后者是查上游。存在该维度时驾驶舱 SHALL 以醒目提示呈现上述三个数字与起点。

舰队健康聚合 SHALL 另含**失败分组**维度：窗口内失败回合按 `budget` / `timeout` / `model_upstream` / 其它 四组计数，四组之和 SHALL 等于该窗口失败总数。该维度为空（窗口内零失败）时 SHALL 不渲染，MUST NOT 呈现全零占位。分组为 `budget` 时 SHALL 一并给出「未声明备选模型的岗位数」（见 `fleet-failure-diagnosis`），使「补额度」与「配备选」两个处置各自可点。

#### Scenario: 健康一览

- **WHEN** 舰队 5 岗中 3 在岗、1 失联、1 待补岗且积压 2 件未决
- **THEN** 健康区呈现 3/1/1 岗位分布与「未决 2 件·最老 6 小时」

#### Scenario: 需关注桶不含假正常

- **WHEN** 舰队某岗位在容忍窗内持续触发但已连续 3 回合失败
- **THEN** 健康聚合将该岗计入需关注 1 而非在岗，驾驶舱顶部可一眼识别

#### Scenario: 额度耗尽独立成类

- **WHEN** 某回合因所有候选模型均超出日/月额度而失败，错误文本为 `budget_exhausted: all candidate models over daily/monthly budget (…)`
- **THEN** 该回合事件的 errorKind 为 `budget`，岗位卡的连败归因显示 `last: budget`，而不是 `model_upstream`

#### Scenario: 多岗额度失败聚合成一处

- **WHEN** 24 小时内 3 个岗位共 41 个回合因额度耗尽失败
- **THEN** 健康聚合的额度压力维度呈现「3 个岗位 / 41 个回合 / 最早时刻」，驾驶舱以醒目提示呈现

#### Scenario: 无额度失败不渲染

- **WHEN** 窗口内没有任何因额度耗尽失败的回合
- **THEN** 额度压力维度为空，驾驶舱不渲染该提示（不呈现零值占位）

#### Scenario: 失败分组之和等于总数

- **WHEN** 窗口内有 100 个失败回合，其中 45 个 `budget`、32 个 `timeout`、19 个 `model_upstream`
- **THEN** 健康区呈现四组计数且之和为 100，「其它」为 4

#### Scenario: 失败分组为空时不渲染

- **WHEN** 窗口内没有失败回合
- **THEN** 失败分组维度为空且不渲染任何全零占位
