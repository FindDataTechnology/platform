# tide-task-allocation Specification

## Purpose
潮汐波次的任务分配层：把一条 change 或文件不相交的切片变成一张可领取的 Run Card，由调度计算资格、worker 原子领取受限租约、ACP 按任务起 session，并在任务粒度上提供 WIP、心跳、过期回收与证据交接。它复用既有任务信封与租约语义，只补 tide 层的分配策略与可观测面。

## Requirements

### Requirement: 波次任务以 Run Card 为唯一信封

潮汐的每个可执行单元 MUST 是一张 `task-contract` 定义的 Run Card，至少携带 `wave`、`cluster`、`change`、`repo`、`base_sha`、`file_whitelist`、`acceptance`、`branch` 与 `allowed_harnesses`。系统 MUST NOT 为 tide 另定第二套任务字段或第二条任务记录；Run Card MUST NOT 内嵌执行者地址、会话句柄或 worktree 绝对路径。

#### Scenario: change 变成任务卡

- **WHEN** 调度把一条在途 change 纳入波次
- **THEN** 生成一张 Run Card，字段完整，且与既有 task-flow 卡片可双向往返而不产生第二条任务记录

#### Scenario: 缺验收即拒绝

- **WHEN** 一张任务卡缺少 `acceptance` 或 `base_sha`
- **THEN** 任务 MUST 被拒绝入队，错误点名缺项，不得以默认值静默补齐后执行

#### Scenario: 卡片可跨 worker 交接

- **WHEN** 一张任务卡从一个 worker 转到另一个 worker
- **THEN** 卡片内容与标识不变，执行历史不丢失，不生成新任务标识

### Requirement: 调度定资格，worker 只能领取 offered 集合

波次的 eligible set、优先级与 WIP MUST 由调度方计算并写入台账；worker MUST NOT 自行挑选未 offered 的任务。默认分配模式 MUST 为 `offer-claim`（调度 offer，worker 领取）；`assign`（调度指定具体 worker）MUST 只在波次显式声明时启用，并 MUST 记录启用理由。

#### Scenario: 未 offer 的任务不可领

- **WHEN** worker 尝试领取一个不在本波次 offered 集合中的任务
- **THEN** 领取 MUST 被拒绝，返回结构化原因，且不产生 claim 行

#### Scenario: 默认 offer-claim

- **WHEN** 波次未声明分配模式
- **THEN** 按 `offer-claim` 运行：调度只写 offered 集合与优先级，不绑定具体 worker

#### Scenario: assign 是显式例外

- **WHEN** 波次声明 `assign` 并指定某个 worker
- **THEN** 其他 worker 对该任务的领取 MUST 被拒绝，台账记录指定理由与被指定者

### Requirement: 同一任务同一时刻至多一个 active 租约

任务领取 MUST 复用 `work-claim-lease` 的工作台租约与 `agent-turn-claim` 的 attempt claim 语义。同一 task 在任一时刻 MUST NOT 有超过一个 `active` claim；该约束 MUST 由存储层唯一性保证，MUST NOT 只靠应用层先查后写。重复领取 MUST 返回结构化 `busy`，携带当前持有者与领取时刻；同一执行者对同一 attempt 的重复领取 MUST 幂等，不新建第二行。

#### Scenario: 并发领取只有一个成功

- **WHEN** 两个 worker 同时领取同一 task
- **THEN** 只有一个获得租约，另一个收到 `busy`，台账只有一行 active claim

#### Scenario: 幂等重领

- **WHEN** 同一 worker 因超时重试再次领取自己已持有的同一 attempt
- **THEN** 返回既有租约，不产生第二行 claim，不重置租约起始时刻

#### Scenario: 负例——先查后写不算互斥

- **WHEN** 实现只做「查询 active 再插入」而没有存储层唯一约束
- **THEN** 判定为不满足本要求，并发负向测试必须判红

### Requirement: 心跳、过期与重试必须可读

active claim MUST 以有界间隔心跳续期；租约上限与心跳间隔 MUST 是声明常量，且租约上限大于心跳间隔的若干倍。过期 MUST 产生可见事件并结算本次尝试为 `interrupted` 或 `lease_expired`，MUST NOT 结算为 `failed`；过期任务 MUST 回到 `ready` 并 `attempt + 1`，可被重新领取。迟到心跳 MUST NOT 复活已过期或已被接管的租约。

#### Scenario: worker 死亡后任务回到 ready

- **WHEN** 一个 worker 停止心跳并超过租约上限
- **THEN** 产生过期事件，任务回到 `ready`，attempt 增加，原 claim 不会被静默改写为成功

#### Scenario: 迟到心跳不复活

- **WHEN** 原持有者在过期后重新发送心跳
- **THEN** 心跳 MUST 被拒绝，租约保持过期或新持有者状态

#### Scenario: 重试计数可见

- **WHEN** 同一任务经历两次过期后再次被领取
- **THEN** 读面显示 attempt=3 与两次过期事件，不把重试折叠成首次执行

### Requirement: 一个任务一个 ACP session，persona 在 worktree 物化

实施任务 MUST 由一个 ACP session 承担，session MUST 在租约对应的 worktree 中以该任务的工作目录启动；persona 与工具面 MUST 在 session 启动前物化到该 worktree，MUST NOT 依赖 ACP 的 per-session persona。session 异常退出 MUST 走租约过期路径，MUST NOT 被记成代码失败。执行者 MUST NOT 在同一时刻持有两个互斥工作台租约。

#### Scenario: session 与任务一一对应

- **WHEN** 一个实施任务被领取
- **THEN** 只启动一个对应 session，其工作目录就是租约工作台，任务卡与 persona 可在该目录读到

#### Scenario: session 崩溃不等于失败

- **WHEN** ACP session 被杀死或进程消失
- **THEN** 本次尝试结算为 `interrupted`/`lease_expired`，任务回 `ready`，不计入代码失败率

#### Scenario: 工作台独占

- **WHEN** 同一 worker 已持有工作台 A 的租约又尝试领取需要工作台 A 的另一任务
- **THEN** 第二次领取收到 `busy`，不得并行写同一工作台

### Requirement: 任务级 WIP 与读面三态可辨

波次 WIP 上限 MUST 以任务数计（容量 × 2），超出上限的任务 MUST 留在队列，不得被提前 offer 或执行。读面 MUST 区分 `offered / leased / running / settled / expired`，以及 `never-dispatched`；状态词 MUST 复用 `agent-turn-claim` 的封闭终态词表，MUST NOT 另造并行状态词。任一态判不出时 MUST 显式呈现「判不出」与原因，MUST NOT 折叠进任一正常态。

#### Scenario: 超 WIP 只排队

- **WHEN** 一个波次有 20 个 ready 任务而 WIP 上限为 6
- **THEN** 最多 6 个进入可领取集合，其余保持 queued，读面给出排队原因

#### Scenario: 读面不把三种情形混同

- **WHEN** 查询一个任务
- **THEN** 能区分「在跑」「已过期」「从未派发」，各自带证据，不出现同形读数

### Requirement: 完成由证据包判定，审核与实施分离

任务完成 MUST 由 `task-contract` 的证据包求值判定；确定性判据 MUST 先跑（CI、探针、文件白名单、strict 校验），`unknown` MUST NOT 折算为 `pass`。审核/验证 MUST 由独立于实施 session 的尝试承担，MUST NOT 由实施者自证；审核任务 MUST 引用实施任务的证据与分支，不重新执行实施。

#### Scenario: 仅本机测试不算完成

- **WHEN** 实施者只提交本机单文件测试结果
- **THEN** 任务保持未完成，证据包显示 CI/真端点判据为 `unknown` 或缺失

#### Scenario: 审核独立领取

- **WHEN** 实施任务提交证据后进入审核
- **THEN** 审核由一个独立 attempt 领取，读实施证据与分支，不占用实施者的工作台租约

#### Scenario: 确定性门先红

- **WHEN** CI 红或文件白名单越界
- **THEN** 任务在进入 LLM 审核前即被判失败，不消耗审核回合
