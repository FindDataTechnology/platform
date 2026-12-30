# acp-memory-loop Specification

## Purpose
TBD - created by archiving change close-acp-memory-loop. Update Purpose after archive.

## Requirements

### Requirement: 记忆工具挂载与会话采集相互独立

ACP 部署在配置了 fd-memory URL 与令牌时 SHALL 挂载记忆 MCP，不依赖采集开关；采集 SHALL 只在显式开启时发生。两个能力任一单独开启都不影响另一个。

#### Scenario: 只挂载不采集

- **GIVEN** runner 配了 `AGENT_RUNNER_MEMORY_URL`/`TOKEN` 且 `AGENT_RUNNER_MEMORY_ENABLED` 未置 1
- **WHEN** 冷启动一个 ACP 部署
- **THEN** 会话的 MCP 行包含 `fd-memory`，且该部署不产生 capture 事件

### Requirement: 开场召回在首轮真实可见

ACP 会话首轮 SHALL 包含由 fd-memory 提供的记忆摘要（digest 优先，降级为近期条目列表，再降级为空）；摘要失败 MUST NOT 影响回合，且 MUST 记录降级级别。

#### Scenario: 冷启动首轮带岗位记忆

- **GIVEN** 目标命名空间存在至少一条 note
- **WHEN** 首轮 prompt 发出
- **THEN** 注入文本含 `## 岗位记忆` 与至少一个真实条目标题，日志记录 `memoryPreface.source`

#### Scenario: 召回失败不破回合

- **GIVEN** fd-memory 不可达
- **WHEN** 首轮 prompt 发出
- **THEN** 注入文本为空串，回合正常完成，日志有一条降级 warn

### Requirement: 投递失败必须持久化并可回收

采集投递失败 SHALL 落本地有界 spool，恢复后先重投 spool 再投内存队列；spool 溢出 MUST 计数暴露。

#### Scenario: 服务恢复后事件不丢

- **GIVEN** 投递连续失败 3 批
- **WHEN** 服务恢复并 `drain`
- **THEN** 失败批次全部投出，spool 归零，`droppedBatches` 不增加

### Requirement: 纪律文本与真实挂载一致

ACP 注入的纪律文本 SHALL NOT 声称"系统会自动带上记忆"；SHALL 要求 agent 在开场调用 `memory_recent`/`memory_handoff_list`，且只列出真实挂载的工具。

#### Scenario: doubao 会话不假设自动召回

- **WHEN** doubao harness 的 persona 落位（degrade 模式）
- **THEN** persona 文本含 `memory_recent` 开场指令，且不含"自动带上"表述
