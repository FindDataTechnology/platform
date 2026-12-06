# Spec Delta — harness-adapter

## ADDED Requirements

### Requirement: Runner-appended private-face rows are gated by public-facing

由 runner 在组合阶段追加（而非来自 manifest）的每一私有面行（memory、input-request、以及后续新增的同类行），在 `public_facing` 为真的部署上 SHALL NOT 挂载。该门控 SHALL 与 dsh 宿主使用同一判据（`descriptor.public_facing !== true`），MUST NOT 只在 dsh 一侧实现。排除 SHALL 通过「不追加该行」实现，MUST NOT 依赖「挂载后由工具拒绝列表拦截」。

#### Scenario: 访客面不挂 memory

- **WHEN** 以一个 public-facing 的部署描述符 spawn 一个 ACP agent
- **THEN** 其 MCP 行不含 fd-memory（memory）挂载
- **AND** 该 agent 无法访问平台主人的私有记忆

#### Scenario: 非访客面照挂 memory

- **WHEN** 部署描述符未标记 public-facing（或为假）
- **THEN** ACP agent 正常挂载 fd-memory（memory）

#### Scenario: 访客面不挂 input-request

- **WHEN** 以一个 public-facing 的部署描述符 spawn 一个 ACP agent（且配置了 input-request 端点）
- **THEN** 其 MCP 行不含 input-request 挂载

#### Scenario: 两宿主同判

- **WHEN** 同一部署描述符分别经 dsh 与 ACP 两路径 spawn
- **THEN** 两者对 memory 的挂载结论一致