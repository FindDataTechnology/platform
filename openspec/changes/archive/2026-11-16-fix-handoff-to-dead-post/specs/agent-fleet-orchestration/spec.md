## ADDED Requirements

### Requirement: 每条把岗位变成回合的入口都先解析目标

除派发之外，凡是能凭一个岗位造出回合的入口——接棒边（`igniteFleetEdges`）、事件唤醒（`deliverFleetEventWake`）、拍板送达（决策 `execute-now`）、委托（`POST /api/delegation` 的 persona 分支）——SHALL 在创建回合前解析目标岗位的可运行性；目标不是「活着」时 SHALL NOT 创建回合，并 SHALL 留下可读的原因。

- 判定 SHALL 复用派发面已上产的同一份判据（`resolveFleetTarget` + `dispatchTargetRunnable`）；任一入口 SHALL NOT 新增第二套存活判据。
- 接棒与事件唤醒 SHALL 记一条失败回合行（`member_turn_events`，`error_kind=runtime_not_ready`），文案点名岗位与原因——与既有「链深越界」「工具岗缺 args」两处拒绝同形：回合没有派发，但账本上必须能看见为什么没有。
- 拍板送达 SHALL 以 409 拒绝，委托 SHALL 以 400 拒绝（与其既有「未知市场 agent」同档）；两者文案 SHALL 点名岗位与停用原因。
- 工具岗与集群岗 SHALL 沿用派发面的豁免：工具的能力面在运行期如实判定，集群岗在既有的「无手动车道」守卫处已被拒。
- 本判据 SHALL 是纯函数且单独可测；四个方向都要钉住：死目标不造回合、活目标照常、拒绝留痕、豁免类型不被误拒。

#### Scenario: 接棒跳指向已死的岗位时不造回合

- **WHEN** 上游回合结束，声明的边指向一个 `target_kind=persona` 而 `target_id` 不在 roster 里的岗位
- **THEN** 平台不为该跳创建任务
- **AND** `member_turn_events` 新增一条该岗位的失败行，错误文案点名岗位与「目标不存在」

#### Scenario: 事件唤醒指向已死的岗位时不造回合

- **WHEN** 一个 chat bot 的入站消息命中的岗位，其 persona 已不在 roster
- **THEN** 平台不创建唤醒任务
- **AND** 记一条失败行说明目标不存在

#### Scenario: 拍板送达指向已死的岗位时被拒

- **WHEN** 主人对一个目标已不存在的岗位执行 `execute-now`
- **THEN** 请求以 409 拒绝，文案点名岗位与停用原因
- **AND** 平台不创建任何回合

#### Scenario: 委托给不存在的 persona 时被拒

- **WHEN** 调用方请求委托给一个 roster 里没有的 persona
- **THEN** 请求以 400 拒绝，文案点名该 persona
- **AND** 平台不创建任何回合

#### Scenario: 活着的岗位在各入口照常

- **WHEN** 四个入口的目标都在 roster，或目标类型是 tool
- **THEN** 与今天行为一致：任务被创建、账本照常记，不多出拒绝

#### Scenario: 判据只有一份

- **WHEN** 派发面与四条入口解析同一个目标
- **THEN** 五处给出相同答案（同一 `resolveFleetTarget` / `dispatchTargetRunnable`）
