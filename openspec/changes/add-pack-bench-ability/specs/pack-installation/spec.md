# Spec Delta

## ADDED Requirements

### Requirement: 安装与建队落地 bench 声明

安装 SHALL 在完成既有技能/MCP/agent/bot 物化后处理 `bench` 一节：`mode=use` 校验来源可达并报告 `bound` 或 `missing`；`mode=fork` 在客户存储绑定存在时导入信封并报告 `forked`，绑定缺失时报告 `awaiting-store-binding`；`mode=share` 把 pack 内联的信封导入声明的存储并报告 `forked`（已存在则 `bound`），绑定缺失时报告 `awaiting-store-binding`。任何情况 MUST NOT 因 bench 条目的失败而回滚已成功的其它能力物化，也 MUST NOT 把 bench 报告为成功当它缺席。

建队 SHALL 以与安装报告相同的闭集状态暴露该 pack 的 bench 状态；把舰队与存储中的具体域关联，依赖知验台侧的消费者登记端点，本版本 MUST NOT 以猜测的方式完成该关联。

#### Scenario: bench 失败不连累其它能力

- **WHEN** 一份 pack 的技能与 MCP 可正常安装，而 `bench` 的客户绑定缺失
- **THEN** 技能与 MCP 正常物化，bench 条目报告 `awaiting-store-binding`

#### Scenario: 建队不猜测域关联

- **WHEN** 一份 `store=customer` 的 pack 被建队且部署无客户绑定
- **THEN** 舰队被创建，bench 状态报告缺席，平台存储零写入，不产生对任意域的猜测关联

### Requirement: 安装报告保持既有形状

`bench` 报告条目 SHALL 与既有 `skills`/`mcpServers`/`agents`/`bots` 条目同形（含 `status` 与可读 `reason`），并 SHALL 在无 `bench` 声明时完全缺席，使既有读面不受影响。

#### Scenario: 无声明时报告不变

- **WHEN** 安装一份不含 `bench` 的 pack
- **THEN** 安装报告逐字段与变更前一致，不出现空的 bench 段
