# substrate-kernel Specification

## Purpose
TBD - created by archiving change facet-work-route. Update Purpose after archive.

## Requirements

### Requirement: 调度由内核持有，宿主只提供执行器

工作路由的时钟与推进权 SHALL 归内核；宿主 SHALL 只提供执行器（harness 适配器或 tool 执行器）与执行证据，MUST NOT 以内置调度器作为内核可用的前提。宿主嵌入内核时 MUST NOT 另起第二个调度时钟驱动同一调度空间。

#### Scenario: 无宿主自行推进

- **WHEN** 一台机器只装内核、未装任何宿主，且存在到期任务
- **THEN** 由内核的本地运行时推进并执行（有 tool 执行器时）或如实记为未执行（无执行器时）

#### Scenario: 宿主嵌入不另起时钟

- **WHEN** 壹座或萬星嵌入内核并驱动工作路由
- **THEN** 它把 tick 交给内核引擎，同一调度空间只有内核这一个时钟

#### Scenario: 负例——内核必须依赖宿主 cron 才触发即违约

- **WHEN** 内核的排期只有在某个宿主的 cron 服务运行时才成立
- **THEN** 判定调度仍寄宿在宿主，须移回工作路由

### Requirement: 任务与排期状态归用户根并跨 harness 存活

工作路由的任务、排期与结算引用 SHALL 归属**用户根**，MUST NOT 绑定进某个 pack 或某个 harness 的私有存储；更换 harness 后同一用户根上的任务与排期 SHALL 仍可读、可继续推进。

#### Scenario: 换 harness 排期仍在

- **WHEN** 同一用户先在 harness A 上声明一条排期，再在 harness B 上通过内核读取
- **THEN** 排期与任务历史可读出，不因宿主更换而丢失

#### Scenario: 卸载宿主不丢用户根状态

- **WHEN** 卸载某个宿主产品而保留用户根
- **THEN** 任务与排期仍在内核读面可见，之后可继续推进

#### Scenario: 负例——任务状态只存宿主私有 store 即违约

- **WHEN** 任务状态只存在于某宿主的私有数据库，内核或其他 harness 不可达
- **THEN** 判定违反可移植性，须迁到用户根
