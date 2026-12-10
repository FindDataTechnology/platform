# Spec Delta

## Purpose

Provides a multi-host, tenant-scoped ACP session layer that persists session state across machine boundaries, binds session lifecycle to work-claim-lease semantics, and prevents stale-owner writes — enabling tide implementers to execute on any host while preserving their ACP conversation history.

## ADDED Requirements

### Requirement: 会话记录按租户与任务地址寻址，而非机器与工作目录

Flotilla 会话记录的主键 SHALL 为 `(tenant_id, cell_id, task_address)`，其中 `task_address` 为 `work-claim-lease` 定义的四段式回合地址（driver、承载者、run、turn）。同一租户的同一任务地址在任意主机上解析到同一会话记录，`cwd` 与 `agentCommand` 仅作为记录内的元数据保存，不作为查找键。

#### Scenario: 同一任务在不同主机上解析到同一记录
- **WHEN** 某 tide 实施岗任务在 host-A 启动，后因租约过期被 host-B 接管
- **THEN** host-B 以相同 `(tenant_id, cell_id, task_address)` 读取会话记录，得到 host-A 写入的 `acp_session_id` 与事件日志指针

#### Scenario: 不同租户的同名任务互不干扰
- **WHEN** tenant-A 与 tenant-B 同名 task_address 同时存在
- **THEN** 两者会话记录在存储层完全隔离，互不可见

### Requirement: 会话生命周期绑定 work-claim-lease，租约过期即会话中断

Flotilla 会话状态 SHALL 随租约心跳/过期/接管同步变更：租约活跃 → 会话 `active`；租约过期未续约 → 会话 `interrupted`（保留记录供接管）；租约被接管 → 会话在新主机上 `resumed`；租约显式完成/取消 → 会话 `closed`。

#### Scenario: 租约过期自动置会话为 interrupted
- **WHEN** 某租约到期且未续约，work-claim-lease 产生过期事件
- **THEN** 对应会话记录状态立即变为 `interrupted`，`acp_session_id` 与事件日志保留

#### Scenario: 租约接管触发跨主机 resume
- **WHEN** host-B 接管 host-A 的租约，work-claim-lease 产生接管事件
- **THEN** host-B 读取会话记录，启动新 acpx queue owner，发起 `session/resume`（或 `session/load`），回放已存偏好

#### Scenario: Agent 不支持 resume 时明确失败
- **WHEN** 接管方发起 `session/resume`，agent 返回错误表明会话不存在或不支持 resume
- **THEN** Flotilla 抛出 `SessionResumeRequiredError`，MUST NOT 静默回退到新建会话

### Requirement: Stale-owner fencing 防双写

每次会话记录写入 SHALL 携带租约版本号（`work-claim-lease` 单调递增版本）。存储层拒绝版本号 ≤ 当前记录版本号的写入，并返回结构化冲突错误。

#### Scenario: 旧主机的迟到心跳被拒
- **WHEN** host-A 租约已过期并被 host-B 接管（版本号 5），host-A 发来版本号 4 的心跳写入
- **THEN** 写入被拒，返回版本冲突，host-A 会话记录不被覆盖

#### Scenario: 正常续约版本递增通过
- **WHEN** 当前持有者以版本号 6 续约
- **THEN** 写入通过，记录版本更新为 6

### Requirement: 导出/导入支持显式跨环境 handoff

Flotilla SHALL 提供 `export` 与 `import` 操作，将会话记录（含 `acp_session_id`、事件日志、偏好状态）序列化为可移植档案，导入时在新环境重建记录。导入后的记录在新主机上可直接 resume。

#### Scenario: 导出档案在新环境导入后可 resume
- **WHEN** 某会话在 host-A 导出，档案传到 host-B 导入
- **THEN** host-B 读取记录，启动 queue owner，`session/resume` 成功，对话历史完整保留

### Requirement: acpx 版本必须 pin 并在 manifest 中声明

Flotilla 运行时 SHALL 依赖特定版本的 acpx npm 包（如 `0.23.0`），版本号记录在 `flotilla-manifest.json` 与 `.openspec.yaml` 中。任意 acpx 升级需运行 acpx conformance suite 与本项目 contracts suite 双过后方可更新版本号。

#### Scenario: 版本变更需双套测试通过
- **WHEN** 计划将 acpx 从 `0.23.0` 升级到下一个 minor
- **THEN** 必须跑完 `pnpm --filter acpx run conformance:run` 与本项目 `contracts.mjs`，双绿后才可更新 manifest