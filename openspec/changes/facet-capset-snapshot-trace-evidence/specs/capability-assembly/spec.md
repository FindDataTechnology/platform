# capability-assembly Specification

## ADDED Requirements

### Requirement: 工作卡携带的能力集快照在声明时校验并固化

work 内核 SHALL 在 `validateRunCard` 中校验 `card.capabilitySet`（字段存在时）：
`verifyCapabilitySetSnapshot` MUST 同时通过 `capability-set/1` schema 与内容 digest 校验；
不合法快照 MUST 以 `INVALID_CARD` 拒绝声明（信息含 `digest does not match` 或 schema 错误）
且 MUST NOT 落任务记录。合法快照 SHALL 随卡原样固化，`facet work declare` 后任务进入
`pending`，`facet work show` 读回同一 digest 与 selected ids。

#### Scenario: 合法快照随工作卡声明并经 work show 读回

- **WHEN** 用 `facet work declare` 声明 `capabilitySet` 为 `facet capability resolve` 产出的 `capability-set/1` 快照的 run card，再经 `facet work show` 读取同一任务
- **THEN** 声明成功且任务状态为 `pending`，`task.card.capabilitySet.digest` 与 resolve 输出一致，selected 能力 id 与 resolve 输出一致

#### Scenario: selected 被篡改或 schema 错误的快照在声明入口拒绝且不落任务

- **WHEN** 用 `facet work declare` 声明 `capabilitySet.selected` 被修改或 `capabilitySet.schema` 非 `capability-set/1` 的 run card
- **THEN** 命令非零退出并返回 `INVALID_CARD`（摘要不符信息含 `digest does not match`，schema 错误信息含 `schema`），store 中任务数为 0（不落任务记录）

### Requirement: 结算 evidence 与 ledger 仅对带快照卡写入 capabilitySet 引用

work 内核 SHALL 在结算写入 `evidence` 与 `ledger` 行时，若卡携带合法 `capabilitySet` 快照
MUST 写入 `capabilitySet{digest,goal,role,selected[]}`（selected 为选中能力 id 数组）；
若卡无快照则两处记录 MUST 不含 `capabilitySet` 字段。

#### Scenario: 结算 evidence 与 ledger 仅对带快照卡写入 capabilitySet 引用

- **WHEN** 一张带合法 `capabilitySet` 快照的卡与一张不带快照的卡由同一确定性 executor 在同一 tick 中结算
- **THEN** 两张卡均进入 `committed`；带快照卡的 `evidence` 与 `ledger` 记录各含 `capabilitySet{digest,goal,role,selected[]}`（digest/goal/role 与快照一致，selected 为能力 id 数组）；无快照卡的 `evidence` 与 `ledger` 记录均不含 `capabilitySet` 字段
