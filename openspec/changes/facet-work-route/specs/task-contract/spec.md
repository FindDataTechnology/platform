# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: 本能力是既有 task-flow 的便携外层，不建第二套任务模型`
- TO: `### Requirement: 信封与判定以 work 路由为权威，宿主实现不构成权威`

## MODIFIED Requirements

### Requirement: 信封与判定以 work 路由为权威，宿主实现不构成权威

本能力 SHALL 提供 `facet-work-route` 的唯一卡片格式与可搬运信封；信封与完成判定的语义权威在 work 路由，宿主实现（含 `paas:task-flow`）只是该语义的一个实现，MUST NOT 反向定义或改写它。一张 Run Card MUST 能与任一同语义实现双向往返：流程归属、站点、判据、裁定与既有执行历史 MUST 保持不变，且 MUST NOT 产生第二条并行任务记录。

#### Scenario: 与既有卡片往返

- **WHEN** 一张已有流程归属与执行历史的宿主卡片被导出为 Run Card、再导入
- **THEN** 流程、站点、判据、裁定与执行历史与导出前一致
- **AND** 不产生第二条任务记录

#### Scenario: 不另造通过定义

- **WHEN** Run Card 的完成结论与某宿主实现的签收裁定对同一份证据求值
- **THEN** 两者结论一致；若不一致，以 work 路由的判据语义为准并报红

#### Scenario: 负例——宿主改写判据即违约

- **WHEN** 某宿主在自身侧新增或改写判据 kind 后仍宣称与 Run Card 兼容
- **THEN** 判定为反向定义任务语义，须收敛回 work 路由

### Requirement: 任务状态可查询且与调用地址同键

任务 MUST 有调用者可持续查询的状态，且状态取值 MUST 映射自 work 路由的封闭状态集，MUST NOT 另定一套并行状态词。状态地址 MUST 与既有 A2A 任务句柄使用同一个键，使断线后可回来问、可叫停、可续看。

#### Scenario: 断线后查询

- **WHEN** 调用者提交后断开，稍后用任务标识重新查询
- **THEN** 返回当前状态与证据引用，身份就是提交时的键

#### Scenario: 取消

- **WHEN** 调用者对执行中的任务发出取消
- **THEN** 任务进入取消态，已发生成本与证据仍可查，不重复计费

#### Scenario: 状态映射不另造词

- **WHEN** 读面呈现一个任务的调用者状态
- **THEN** 每个取值都能对应到 work 路由封闭状态集中的一个状态，不出现闭集外的新词
