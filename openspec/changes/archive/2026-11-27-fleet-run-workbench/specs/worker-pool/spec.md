# Spec Delta

## MODIFIED Requirements

### Requirement: Workers live inside the cell

Worker runtimes SHALL share the cell's composed profile (home, patches, credentials) and execute
with session ids scoped to their tasks; all worker state stays inside the cell's data directory and
is never observable from another cell. A worker crash restarts with backoff (the bridge's own
lifecycle) without affecting the primary runtime or other workers. A worker SHALL NOT bring its own
copy of the cell's MCP satellite processes: it SHALL attach to the cell's shared MCP host, so adding
a slot adds one dsh runtime and no satellites. With `TASK_WORKER_MAX=0` the composed shape SHALL stay
byte-for-byte unchanged.

A worker's child `cwd` SHALL be the working directory of the run it executes. When the deployment
declares no run workbench (`workbench = off`, the default), the child's `cwd` SHALL be the
deployment's single workspace exactly as before, and the composed shape SHALL stay byte-for-byte
unchanged.

#### Scenario: Worker crash is contained
- **WHEN** a worker's runtime exits unexpectedly mid-task
- **THEN** its task records a failed or interrupted execution and the primary runtime and other workers are unaffected

#### Scenario: 加一个槽不再加一套卫星

- **WHEN** 部署把 `TASK_WORKER_MAX` 从 0 调到 1 并触发一个 persona 任务
- **THEN** 该 cell 只新增一个 dsh runtime，卫星进程数保持不变
- **AND** 该槽的工具面与主 bridge 一致

#### Scenario: 槽内回合隔离不受影响

- **WHEN** 主 bridge 与 worker 槽同时有回合在跑
- **THEN** 两个回合各自的上下文仍互不可见（进程级隔离未变）

#### Scenario: 单 dsh 部署不受影响

- **WHEN** 部署为 `TASK_WORKER_MAX=0`
- **THEN** 组合出的 MCP 条目与运行时形态与变更前逐字节相同

#### Scenario: 每个槽跑在自己的工作台上

- **WHEN** 某部署声明了运行工作台，两个 worker 槽同时执行两个运行
- **THEN** 两个 child 的工作目录是两个不同的工作台
- **AND** 各自的运行台账指向自己的工作台地址

#### Scenario: 未声明工作台时逐字节不变

- **WHEN** 部署未声明运行工作台（默认 `off`）
- **THEN** 每个 worker child 的 `cwd` 与变更前相同，均为部署的单一工作区

## ADDED Requirements

### Requirement: 槽位归还时工作台一并交还

worker 槽位在运行结束时归还；该运行的工作台 SHALL 随槽位归还有序进入回收流程（保留期后删除），MUST NOT 随下一次运行被复用。

工作台回收失败 MUST NOT 阻塞或破坏槽位的归还：槽位可用性优先，残留工作台由 sweeper 收敛。

#### Scenario: 槽位可复用而残留不阻塞

- **WHEN** 一次 worker 运行结束，但其工作台删除失败
- **THEN** 槽位立即归还并可被下一次运行使用
- **AND** 残留工作台由 sweeper 在一个回收周期内收敛，不阻塞派生
