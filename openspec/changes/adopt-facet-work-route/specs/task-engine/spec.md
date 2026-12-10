# Spec Delta

## MODIFIED Requirements

### Requirement: Task lifecycle is explicit

Each execution of a task SHALL hold one **execution** state: `queued`, `running`, or an outcome of `done`, `failed`, or `interrupted`. These are execution states only; the task's **task state** MUST be the work-route closed set (`pending / leased / working / produced / committed / predicate_failed / abandoned / not_executed`) and every read or write of task state MUST map execution state onto it (`queued→pending`、`running→working`、`done→committed`、`failed→predicate_failed`、`interrupted→abandoned`)。The engine MUST NOT persist a second task state beside the work-route record. A failed execution SHALL record the error's gist. The engine SHALL NOT retry a failed or interrupted execution automatically.

#### Scenario: Completion is recorded

- **WHEN** a task's turn finishes successfully
- **THEN** the execution SHALL end in `done` with its duration recorded
- **AND** the task state reads `committed`

#### Scenario: Failure carries the error gist

- **WHEN** a task's turn ends in an LLM or runtime error
- **THEN** the execution SHALL end in `failed` with a human-readable error gist persisted on the task
- **AND** the task state reads `predicate_failed`

#### Scenario: 执行态不外泄成第二套任务状态

- **WHEN** 任一读面返回任务状态
- **THEN** 取值来自 work 路由闭集，不出现 `queued` 等执行态词汇冒充任务状态

## ADDED Requirements

### Requirement: 任务身份与状态归 work 路由，宿主只存执行绑定

任务的身份、状态、节奏与结算引用 SHALL 由 work 路由持有；本引擎 MAY 以同一任务地址保存执行绑定（preset、会话、集群字段、承载位），MUST NOT 另存第二份任务记录或可与内核冲突的状态字段。

#### Scenario: 建任务得到内核地址

- **WHEN** 任一创建面（WS、REST、代理工具）建一条任务
- **THEN** 返回的标识就是 work 路由的任务地址，读面按该地址取任务状态

#### Scenario: 绑定会话不产生第二条记录

- **WHEN** 引擎为任务绑定专属会话与 preset
- **THEN** 只新增执行绑定，任务记录总数不变

#### Scenario: 负例——宿主另存任务状态即违约

- **WHEN** 引擎在 work 路由之外持久化一份任务状态
- **THEN** 判定为第二套任务模型，须改为映射
