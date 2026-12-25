# Spec Delta

## ADDED Requirements

### Requirement: 实施岗以外部 coding harness 执行

实施岗 MUST 声明 `harness: "flotilla"`（或 `flotilla:<acpx-profile>`，如 `flotilla:claude-code`），该 harness 在 `lib/harness-catalog.json` 中以 `adapter: "flotilla"` 登记，并 verified。代码执行由 flotilla session layer 承担：flotilla 引用 pin 版本的 acpx runtime，以 `(tenant_id, cell_id, task_address)` 为键管理 ACP 会话记录，会话生命周期绑定 `work-claim-lease` 租约。平台内 MUST NOT 自建 spawn 构建器或执行器协议；原有 `harness-catalog.json` 的 execute 段退役/迁移，改由 acpx agent registry（33 内置 profile）+ flotilla 扩展表（doubao 等非内置 profile）覆盖。

#### Scenario: harness 未在册即拒绝发布

- **WHEN** 实施岗声明的 harness 名不在 `lib/harness-catalog.json` 中（如未声明 `flotilla`），或该 harness 未 verified
- **THEN** pack 发布 MUST 被拒，错误点名 harness 名与状态

#### Scenario: 执行确为真进程

- **WHEN** 实施岗完成一个回合
- **THEN** 回合记录 MUST 带 flotilla 会话标识（flotilla session id + acpx record id + ACP session id），仅有平台内模拟不得计为完成

#### Scenario: acpx 版本 pin 在 manifest 中可审计

- **WHEN** 检查某波次的实施岗执行环境
- **THEN** 能从 `flotilla-manifest.json` 读到该波次使用的 acpx 版本（如 `0.23.0`），且版本与 `.openspec.yaml` 一致

#### Scenario: 非内置 profile 通过扩展表注册

- **WHEN** 实施岗声明 `harness: "flotilla:doubao"`（doubao 不在 acpx 内置 33 profile 中）
- **THEN** flotilla 扩展表提供 doubao 的 argv 与 `ACPX_AUTH_*` 凭据注入配置，执行走 acpx `--agent 'doubao acp serve'` 路径